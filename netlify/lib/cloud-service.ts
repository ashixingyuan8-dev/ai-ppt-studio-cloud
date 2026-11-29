import type { DeckOutline, DeckSlide, Project, ValidationIssue } from '../../shared/types.js';
import { config } from '../../server/config.js';
import { generateDeck } from '../../server/ai.js';
import type { GenerationContext } from '../../server/prompts.js';
import { validateSlides } from '../../server/layout.js';
import { ApiError } from '../../server/http.js';
import {
  failStaleOutlines,
  getBrandKit,
  getProject,
  listInterruptedProjects,
  recordUsage,
  updateProject,
} from './cloud-db.js';

export async function buildGenerationContext(project: Project, userId: string): Promise<GenerationContext> {
  const brand = await getBrandKit(userId);
  return {
    prompt: project.prompt,
    config: project.config,
    theme: project.theme,
    assets: project.assets,
    brandFooter: brand?.footer || undefined,
    outline: project.outline,
  };
}

export function sourceTextForProject(project: Project): string {
  return project.assets
    .map((asset) => `${asset.name}\n${asset.excerpt}`)
    .join('\n\n')
    .slice(0, 300_000);
}

export function validateProjectSlides(project: Project, slides: DeckSlide[]): ValidationIssue[] {
  return validateSlides(slides, sourceTextForProject(project), {
    hasSources: project.assets.length > 0,
    assets: project.assets,
  });
}

export async function getOwnedProject(projectId: string, userId: string): Promise<Project> {
  const project = await getProject(projectId, userId);
  if (!project) throw new ApiError(404, 'project_not_found', '项目不存在，或你没有访问权限。');
  return project;
}

export function requireOutline(project: Project): DeckOutline {
  if (!project.outline || project.outline.slides.length === 0) {
    throw new ApiError(409, 'outline_missing', '请先生成并确认大纲，再生成完整演示。');
  }
  return project.outline;
}

export async function runDeckGeneration(projectId: string, userId: string): Promise<void> {
  const project = await getOwnedProject(projectId, userId);
  const outline = requireOutline(project);
  await updateProject(projectId, userId, {
    status: 'generating',
    error: null,
    progress: { stage: 'starting', completed: 0, total: outline.slides.length, message: '正在准备生成' },
  });

  try {
    const context = await buildGenerationContext(project, userId);
    const result = await generateDeck(context, outline, async (slides, completed, total, message) => {
      await updateProject(projectId, userId, {
        slides,
        progress: { stage: 'writing', completed, total, message },
      });
    });

    const latest = await getOwnedProject(projectId, userId);
    const warnings = validateProjectSlides({ ...latest, slides: result.slides }, result.slides);
    for (const message of result.warnings) {
      warnings.push({
        id: `quality_${Math.random().toString(36).slice(2, 10)}`,
        severity: 'info',
        code: 'density',
        message,
      });
    }

    await updateProject(projectId, userId, {
      slides: result.slides,
      warnings,
      status: 'ready',
      error: null,
      progress: null,
      exportedAt: null,
    });
    await recordUsage({
      userId,
      kind: 'slides',
      units: result.slides.length,
      projectId,
    });
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : '生成过程中发生未知错误。';
    await updateProject(projectId, userId, {
      status: 'error',
      error: message,
      progress: null,
    });
    throw error;
  }
}

export function aiStatus(): { configured: boolean; model: string } {
  return { configured: config.aiConfigured, model: config.deepseekModel };
}

/**
 * Runs once when the Render process starts. If a free instance was restarted
 * while generating, resume the persisted job instead of leaving the editor
 * stuck on "generating" forever.
 */
export async function recoverInterruptedJobs(): Promise<{ resumed: number; failedOutlines: number }> {
  const interrupted = await listInterruptedProjects(5);
  let resumed = 0;
  for (const project of interrupted) {
    if (project.status === 'generating') {
      resumed += 1;
      void runDeckGeneration(project.id, project.user_id).catch((error) => {
        console.error('[recover-generation]', project.id, error);
      });
    }
  }
  const failedOutlines = await failStaleOutlines();
  return { resumed, failedOutlines };
}
