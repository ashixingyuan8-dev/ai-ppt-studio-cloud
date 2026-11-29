import type { DeckOutline, DeckSlide, Project, ValidationIssue } from '../shared/types.js';
import {
  getBrandKit,
  getProject,
  recordUsage,
  updateProject,
} from './db.js';
import { generateDeck } from './ai.js';
import type { GenerationContext } from './prompts.js';
import { validateSlides } from './layout.js';
import { ApiError } from './http.js';
import { config } from './config.js';

const activeGenerations = new Set<string>();

export function buildGenerationContext(project: Project, userId: string): GenerationContext {
  const brand = getBrandKit(userId);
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

export function getOwnedProject(projectId: string, userId: string): Project {
  const project = getProject(projectId, userId);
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
  if (activeGenerations.has(projectId)) {
    throw new ApiError(409, 'generation_in_progress', '这个项目正在生成中，请稍候。');
  }
  const project = getOwnedProject(projectId, userId);
  const outline = requireOutline(project);
  activeGenerations.add(projectId);

  updateProject(projectId, userId, {
    status: 'generating',
    error: null,
    progress: { stage: 'starting', completed: 0, total: outline.slides.length, message: '正在准备生成' },
  });

  try {
    const context = buildGenerationContext(project, userId);
    const result = await generateDeck(context, outline, (slides, completed, total, message) => {
      updateProject(projectId, userId, {
        slides,
        progress: { stage: 'writing', completed, total, message },
      });
    });

    const latest = getOwnedProject(projectId, userId);
    const warnings = validateProjectSlides({ ...latest, slides: result.slides }, result.slides);
    for (const message of result.warnings) {
      warnings.push({
        id: `quality_${Math.random().toString(36).slice(2, 10)}`,
        severity: 'info',
        code: 'density',
        message,
      });
    }

    updateProject(projectId, userId, {
      slides: result.slides,
      warnings,
      status: 'ready',
      error: null,
      progress: null,
      exportedAt: null,
    });
    recordUsage({ userId, kind: 'slides', units: result.slides.length, projectId });
  } catch (error) {
    const message =
      error instanceof ApiError
        ? error.message
        : error instanceof Error
          ? error.message
          : '生成过程中发生未知错误。';
    updateProject(projectId, userId, {
      status: 'error',
      error: message,
      progress: null,
    });
    throw error;
  } finally {
    activeGenerations.delete(projectId);
  }
}

export function canGenerate(userUsage: { dailyUsed: number; dailyLimit: number; monthlySlidesUsed: number; monthlySlideLimit: number }, slides: number): void {
  if (userUsage.dailyUsed >= userUsage.dailyLimit) {
    throw new ApiError(
      429,
      'daily_quota_exceeded',
      `今日 AI 调用额度已用完（${userUsage.dailyUsed}/${userUsage.dailyLimit}）。额度将在次日重置。`,
    );
  }
  if (userUsage.monthlySlidesUsed + slides > userUsage.monthlySlideLimit) {
    throw new ApiError(
      429,
      'monthly_quota_exceeded',
      `本月可生成页数不足（已用 ${userUsage.monthlySlidesUsed}/${userUsage.monthlySlideLimit} 页）。`,
    );
  }
}

export function quotaMessage(slides: number): string {
  return `本次将生成 ${slides} 页，计入每日 AI 调用与每月页数额度。`;
}

export function getAiStatus(): { configured: boolean; model: string } {
  return { configured: config.aiConfigured, model: config.deepseekModel };
}

export function isGenerationActive(projectId: string): boolean {
  return activeGenerations.has(projectId);
}
