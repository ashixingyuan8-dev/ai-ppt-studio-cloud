import type { DeckOutline, DeckSlide, Project, ValidationIssue } from '../../shared/types.js';
import { config } from '../../server/config.js';
import { generateDeck, generateOutline } from '../../server/ai.js';
import type { GenerationContext } from '../../server/prompts.js';
import { validateSlides } from '../../server/layout.js';
import { ApiError } from '../../server/http.js';
import {
  createGenerationJob,
  failStaleOutlines,
  getBrandKit,
  getJob,
  getProject,
  listInterruptedJobs,
  listInterruptedProjects,
  recordUsage,
  updateGenerationJob,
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

function titleFromPrompt(prompt: string): string {
  const first = prompt.replace(/\s+/g, ' ').trim().slice(0, 56);
  return first || '未命名演示';
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError
    ? error.message
    : error instanceof Error
      ? error.message
      : fallback;
}

/**
 * Outline generation is a durable background job. The HTTP route only enqueues
 * it and returns 202, so a slow DeepSeek response can exceed the 25s edge
 * proxy limit without cancelling the work. The unique active-job index makes
 * repeated clicks/retries idempotent; usage is recorded once on success.
 */
export async function runOutlineJob(jobId: string): Promise<void> {
  const job = await getJob(jobId);
  if (!job || job.kind !== 'outline') return;
  const project = await getProject(job.projectId, job.userId);
  if (!project) {
    await updateGenerationJob(jobId, {
      status: 'error',
      error: '项目已删除，任务取消。',
      progress: null,
    });
    return;
  }

  const progress = {
    stage: 'outline_calling',
    completed: 0,
    total: 1,
    message: 'AI 正在生成大纲，通常需要 10–40 秒',
  };
  await updateGenerationJob(jobId, { status: 'running', progress });
  await updateProject(project.id, job.userId, {
    status: 'outlining',
    error: null,
    progress,
  });

  try {
    const latest = await getProject(project.id, job.userId);
    if (!latest) throw new ApiError(404, 'project_not_found', '项目不存在。');
    const context = await buildGenerationContext(latest, job.userId);
    const outline = await generateOutline(context);
    const autoTitle = titleFromPrompt(latest.prompt);
    const title =
      latest.title === autoTitle || latest.title === '未命名演示' || latest.title.startsWith('未命名')
        ? outline.title
        : latest.title;
    await updateProject(project.id, job.userId, {
      outline,
      title,
      status: 'outline_ready',
      error: null,
      progress: null,
    });
    await recordUsage({
      userId: job.userId,
      kind: 'outline',
      units: 1,
      projectId: project.id,
      jobId,
    });
    await updateGenerationJob(jobId, {
      status: 'done',
      progress: null,
      error: null,
      usageRecorded: true,
    });
  } catch (error) {
    const message = errorMessage(error, '大纲生成失败，请重试。');
    await updateProject(project.id, job.userId, {
      status: 'error',
      error: message,
      progress: null,
    });
    await updateGenerationJob(jobId, {
      status: 'error',
      progress: null,
      error: message,
    });
  }
}

export async function runDeckGeneration(
  projectId: string,
  userId: string,
  jobId?: string,
): Promise<void> {
  const project = await getOwnedProject(projectId, userId);
  const outline = requireOutline(project);
  const job = jobId
    ? await getJob(jobId)
    : (await createGenerationJob({ projectId, userId, kind: 'slides' })).job;
  if (!job) throw new ApiError(409, 'job_missing', '生成任务不存在，请重试。');
  const progress = {
    stage: 'starting',
    completed: 0,
    total: outline.slides.length,
    message: '正在准备生成',
  };
  await updateGenerationJob(job.id, { status: 'running', progress });
  await updateProject(projectId, userId, {
    status: 'generating',
    error: null,
    progress,
  });

  try {
    const context = await buildGenerationContext(project, userId);
    const result = await generateDeck(context, outline, async (slides, completed, total, message) => {
      const next = { stage: 'writing', completed, total, message };
      await updateProject(projectId, userId, { slides, progress: next });
      await updateGenerationJob(job.id, { progress: next });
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
      jobId: job.id,
    });
    await updateGenerationJob(job.id, {
      status: 'done',
      progress: null,
      error: null,
      usageRecorded: true,
    });
  } catch (error) {
    const message = errorMessage(error, '生成过程中发生未知错误。');
    await updateProject(projectId, userId, {
      status: 'error',
      error: message,
      progress: null,
    });
    await updateGenerationJob(job.id, { status: 'error', progress: null, error: message });
    throw error;
  }
}

export function aiStatus(): { configured: boolean; model: string } {
  return { configured: config.aiConfigured, model: config.deepseekModel };
}

/**
 * Runs once when the Render process starts. Every interrupted job/project is
 * handled: up to 3 slide generations resume automatically, the rest get a
 * concrete retry message; every interrupted outline is cleared/retryable.
 */
export async function recoverInterruptedJobs(): Promise<{
  resumed: number;
  failedOutlines: number;
  failedJobs: number;
}> {
  const jobs = await listInterruptedJobs();
  const projects = await listInterruptedProjects(1000);
  let resumed = 0;
  let failedJobs = 0;

  for (const job of jobs) {
    const project = await getProject(job.projectId, job.userId);
    if (!project) {
      await updateGenerationJob(job.id, { status: 'error', error: '项目已删除，任务取消。', progress: null });
      failedJobs += 1;
      continue;
    }
    if (job.kind === 'outline') {
      await updateProject(project.id, job.userId, {
        status: 'error',
        error: '服务重启，大纲生成中断，请点击重试。',
        progress: null,
      });
      await updateGenerationJob(job.id, {
        status: 'error',
        error: '服务重启，大纲生成中断，请点击重试。',
        progress: null,
      });
      failedJobs += 1;
      continue;
    }
    if (project.outline && resumed < 3) {
      resumed += 1;
      void runDeckGeneration(project.id, job.userId, job.id).catch((error) => {
        console.error('[recover-generation]', project.id, error);
      });
      continue;
    }
    await updateProject(project.id, job.userId, {
      status: 'error',
      error: '服务重启，生成任务中断，请点击重试。',
      progress: null,
    });
    await updateGenerationJob(job.id, {
      status: 'error',
      error: '服务重启，生成任务中断，请点击重试。',
      progress: null,
    });
    failedJobs += 1;
  }

  const covered = new Set(jobs.map((job) => job.projectId));
  for (const project of projects) {
    if (covered.has(project.id)) continue;
    const full = await getProject(project.id, project.user_id);
    if (!full) continue;
    if (full.status === 'generating' && full.outline && resumed < 3) {
      const { job } = await createGenerationJob({
        projectId: full.id,
        userId: project.user_id,
        kind: 'slides',
      });
      resumed += 1;
      void runDeckGeneration(full.id, project.user_id, job.id).catch((error) => {
        console.error('[recover-generation]', full.id, error);
      });
    } else {
      await updateProject(full.id, project.user_id, {
        status: 'error',
        error:
          full.status === 'outlining'
            ? '服务重启，大纲生成中断，请点击重试。'
            : '服务重启，生成任务中断，请点击重试。',
        progress: null,
      });
      failedJobs += 1;
    }
  }

  const failedOutlines = await failStaleOutlines();
  return { resumed, failedOutlines, failedJobs };
}
