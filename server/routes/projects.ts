import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import type { DeckConfig, DeckOutline, DeckSlide, Language, OutlineSlide, Scene } from '../../shared/types.js';
import { SCENES, THEMES, getTheme } from '../../shared/themes.js';
import {
  attachAssetsToProject,
  deleteProject,
  getAssetRow,
  getProject,
  getProjectRow,
  insertProject,
  listProjects,
  listTemplates,
  recordUsage,
  updateProject,
} from '../db.js';
import { requireAuth, usageForUser } from '../auth.js';
import { ApiError, asNumber, asString, rateLimit, routeParam, sameOriginOnly } from '../http.js';
import { generateOutline, regenerateSlide } from '../ai.js';
import {
  buildGenerationContext,
  canGenerate,
  getOwnedProject,
  isGenerationActive,
  requireOutline,
  runDeckGeneration,
  validateProjectSlides,
} from '../service.js';
import { normalizeGeneratedSlide, normalizeOutline } from '../slides.js';
import { sanitizeTheme } from '../theme.js';
import { exportProjectPptx } from '../export.js';

export const projectsRouter = Router();
projectsRouter.use(requireAuth);

const LANGUAGES = new Set<Language>(['zh', 'en', 'bilingual']);
const SCENE_IDS = new Set<string>(SCENES.map((scene) => scene.id));

function clamp(value: number | null, min: number, max: number, fallback: number): number {
  if (value === null || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function parseConfig(raw: unknown, themeId: string): DeckConfig {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const language = typeof input.language === 'string' && LANGUAGES.has(input.language as Language)
    ? (input.language as Language)
    : 'zh';
  const scene = typeof input.scene === 'string' && SCENE_IDS.has(input.scene) ? (input.scene as Scene) : 'general';
  return {
    slideCount: clamp(asNumber(input.slideCount), 4, 20, 8),
    language,
    scene,
    audience: asString(input.audience, 100) || '管理层',
    styleId: themeId,
    tone: asString(input.tone, 120) || '沉稳、克制、结论先行',
    includeNotes: input.includeNotes !== false,
  };
}

function titleFromPrompt(prompt: string): string {
  const first = prompt.replace(/\s+/g, ' ').trim().slice(0, 56);
  return first || '未命名演示';
}

function verifyAssetIds(userId: string, ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const result: string[] = [];
  for (const raw of ids.slice(0, 12)) {
    if (typeof raw !== 'string') continue;
    const asset = getAssetRow(raw);
    if (asset && asset.user_id === userId) result.push(raw);
  }
  return result;
}

projectsRouter.get('/', (req, res) => {
  res.json({ projects: listProjects(req.user!.id) });
});

projectsRouter.post('/', sameOriginOnly, rateLimit({ key: 'create-project', windowMs: 60_000, max: 20 }), (req, res) => {
  const prompt = asString(req.body?.prompt, 12000);
  if (prompt.length < 6) {
    throw new ApiError(400, 'prompt_required', '请用至少一句话描述这次演示的目标、听众和核心内容。');
  }
  const requestedTheme = sanitizeTheme(req.body?.theme, asString(req.body?.themeId, 64) || 'ink-ivory');
  let theme = requestedTheme;
  if (req.body?.templateId) {
    const template = listTemplates(req.user!.id).find((item) => item.id === asString(req.body.templateId, 120));
    if (template) theme = sanitizeTheme(template.theme, template.theme.id);
  }
  const config = parseConfig(req.body?.config, theme.id);
  config.language = LANGUAGES.has(asString(req.body?.config?.language, 20) as Language)
    ? (asString(req.body?.config?.language, 20) as Language)
    : config.language;
  const title = asString(req.body?.title, 120) || titleFromPrompt(prompt);
  const id = `prj_${randomUUID()}`;
  const project = insertProject({
    id,
    userId: req.user!.id,
    title,
    prompt,
    config: { ...config, styleId: theme.id },
    themeId: theme.id,
    theme,
  });
  attachAssetsToProject(req.user!.id, id, verifyAssetIds(req.user!.id, req.body?.assetIds));
  res.status(201).json({ project: getProject(id, req.user!.id) });
});

projectsRouter.get('/:id', (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  res.json({ project });
});

projectsRouter.get('/:id/status', (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  res.json({
    id: project.id,
    status: project.status,
    progress: project.progress,
    error: project.error,
    slides: project.slides.length,
    updatedAt: project.updatedAt,
  });
});

projectsRouter.patch('/:id', sameOriginOnly, (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  const patch: Parameters<typeof updateProject>[2] = {};
  if (req.body?.title !== undefined) {
    const title = asString(req.body.title, 120);
    if (!title) throw new ApiError(400, 'invalid_title', '标题不能为空。');
    patch.title = title;
  }
  if (req.body?.prompt !== undefined) patch.prompt = asString(req.body.prompt, 12000);
  if (req.body?.config !== undefined) {
    const nextConfig = parseConfig({ ...project.config, ...req.body.config }, project.theme.id);
    if (req.body?.theme !== undefined) {
      const theme = sanitizeTheme(req.body.theme, project.theme.id);
      patch.theme = theme;
      patch.themeId = theme.id;
      nextConfig.styleId = theme.id;
    }
    patch.config = nextConfig;
  } else if (req.body?.theme !== undefined) {
    const theme = sanitizeTheme(req.body.theme, project.theme.id);
    patch.theme = theme;
    patch.themeId = theme.id;
    patch.config = { ...project.config, styleId: theme.id };
  }
  if (req.body?.outline !== undefined) {
    // Outline edits have their own endpoint; reject accidental bulk overwrite.
    throw new ApiError(400, 'use_outline_endpoint', '请使用大纲接口保存大纲修改。');
  }
  if (Object.keys(patch).length === 0) {
    res.json({ project });
    return;
  }
  patch.exportedAt = null;
  const updated = updateProject(project.id, req.user!.id, patch);
  res.json({ project: updated });
});

projectsRouter.delete('/:id', sameOriginOnly, (req, res) => {
  const id: string = routeParam(req, 'id');
  const deleted = deleteProject(id, req.user!.id);
  if (!deleted) throw new ApiError(404, 'project_not_found', '项目不存在，或你没有访问权限。');
  res.json({ ok: true });
});

projectsRouter.post('/:id/outline', sameOriginOnly, rateLimit({ key: 'outline', windowMs: 10 * 60_000, max: 20 }), async (req, res) => {
  if (!config.aiConfigured) {
    throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API，暂时无法生成大纲。');
  }
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  if (project.status === 'generating' || project.status === 'outlining') {
    throw new ApiError(409, 'project_busy', '项目正在生成中，请稍候。');
  }
  const usage = usageForUser(req.user!.id);
  canGenerate(usage, 1);
  const promptOverride = asString(req.body?.prompt, 12000);
  if (promptOverride) {
    updateProject(project.id, req.user!.id, { prompt: promptOverride, status: 'outlining', error: null });
  } else {
    updateProject(project.id, req.user!.id, { status: 'outlining', error: null });
  }
  try {
    const latest = getOwnedProject(project.id, req.user!.id);
    const context = buildGenerationContext(latest, req.user!.id);
    const outline = await generateOutline(context);
    const autoTitle = titleFromPrompt(project.prompt);
    const title =
      latest.title === autoTitle || latest.title === '未命名演示' || latest.title.startsWith('未命名')
        ? outline.title
        : latest.title;
    const updated = updateProject(project.id, req.user!.id, {
      outline,
      title,
      status: 'outline_ready',
      error: null,
      progress: null,
    });
    recordUsage({ userId: req.user!.id, kind: 'outline', units: 1, projectId: project.id });
    res.json({ project: updated, outline });
  } catch (error) {
    updateProject(project.id, req.user!.id, { status: 'draft', error: error instanceof Error ? error.message : '大纲生成失败' });
    throw error;
  }
});

projectsRouter.patch('/:id/outline', sameOriginOnly, (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  const source = req.body?.outline ?? req.body;
  const outline = normalizeOutline(source, project.config);
  if (outline.slides.length < 3) {
    throw new ApiError(400, 'outline_too_short', '至少需要 3 页大纲。');
  }
  if (outline.slides.length > 24) {
    throw new ApiError(400, 'outline_too_long', '大纲最多支持 24 页。');
  }
  const nextConfig = { ...project.config, slideCount: outline.slides.length, styleId: project.theme.id };
  const updated = updateProject(project.id, req.user!.id, {
    outline,
    config: nextConfig,
    status: 'outline_ready',
    error: null,
    exportedAt: null,
  });
  res.json({ project: updated, outline });
});

projectsRouter.post('/:id/generate', sameOriginOnly, rateLimit({ key: 'generate', windowMs: 10 * 60_000, max: 12 }), async (req, res) => {
  if (!config.aiConfigured) {
    throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API，暂时无法生成页面。');
  }
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  if (isGenerationActive(project.id) || project.status === 'generating') {
    throw new ApiError(409, 'generation_in_progress', '这个项目正在生成中，请稍候。');
  }
  const outline = requireOutline(project);
  const usage = usageForUser(req.user!.id);
  canGenerate(usage, outline.slides.length);
  res.status(202).json({ ok: true, message: '生成任务已开始', slides: outline.slides.length });
  void runDeckGeneration(project.id, req.user!.id).catch((error) => {
    console.error('[generate]', error instanceof Error ? error.message : error);
  });
});

projectsRouter.put('/:id/slides', sameOriginOnly, (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  const rawSlides = Array.isArray(req.body?.slides) ? req.body.slides : null;
  if (!rawSlides || rawSlides.length < 1 || rawSlides.length > 30) {
    throw new ApiError(400, 'invalid_slides', '页面数量需要在 1–30 页之间。');
  }
  const usedIds = new Set<string>();
  const slides: DeckSlide[] = rawSlides.map((raw: unknown, index: number) => {
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const existing = project.slides.find((slide) => slide.id === record.id);
    const outlineSlide = project.outline?.slides[index];
    const fallback: OutlineSlide = outlineSlide ?? {
      title: existing?.title || `第 ${index + 1} 页`,
      purpose: existing?.notes || '',
      layoutHint: existing?.layout || 'bullets',
      keyPoints: existing?.body || [],
      sourceRefs: existing?.sourceRefs || [],
    };
    let forcedId = existing?.id;
    if (!forcedId && typeof record.id === 'string' && /^sld_[A-Za-z0-9-]+$/.test(record.id)) {
      forcedId = record.id;
    }
    if (forcedId && usedIds.has(forcedId)) forcedId = undefined;
    const normalized = normalizeGeneratedSlide(record, fallback, project.assets, forcedId);
    let id = normalized.id;
    if (usedIds.has(id)) id = `sld_${randomUUID()}`;
    usedIds.add(id);
    return { ...normalized, id };
  });
  const warnings = validateProjectSlides(project, slides);
  const updated = updateProject(project.id, req.user!.id, {
    slides,
    warnings,
    config: { ...project.config, slideCount: slides.length },
    status: project.status === 'draft' ? 'ready' : project.status,
    error: null,
    exportedAt: null,
  });
  res.json({ project: updated, warnings });
});

projectsRouter.post('/:id/regenerate', sameOriginOnly, rateLimit({ key: 'regen', windowMs: 10 * 60_000, max: 30 }), async (req, res) => {
  if (!config.aiConfigured) {
    throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API，暂时无法重新生成。');
  }
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  if (project.status === 'generating' || project.status === 'outlining') {
    throw new ApiError(409, 'project_busy', '项目正在生成中，请稍候。');
  }
  const slideId = asString(req.body?.slideId, 120);
  const slide = project.slides.find((item) => item.id === slideId);
  if (!slide) throw new ApiError(404, 'slide_not_found', '这一页不存在。');
  const usage = usageForUser(req.user!.id);
  canGenerate(usage, 1);
  const context = buildGenerationContext(project, req.user!.id);
  const next = await regenerateSlide({
    context,
    outline: project.outline,
    slide,
    instruction: asString(req.body?.instruction, 600),
  });
  const slides = project.slides.map((item) => (item.id === slideId ? next : item));
  const warnings = validateProjectSlides(project, slides);
  const updated = updateProject(project.id, req.user!.id, {
    slides,
    warnings,
    status: 'ready',
    error: null,
    exportedAt: null,
  });
  recordUsage({ userId: req.user!.id, kind: 'regen', units: 1, projectId: project.id });
  res.json({ project: updated, slide: next, warnings });
});

projectsRouter.post('/:id/validate', sameOriginOnly, (req, res) => {
  const project = getOwnedProject(routeParam(req, 'id'), req.user!.id);
  const warnings = validateProjectSlides(project, project.slides);
  updateProject(project.id, req.user!.id, { warnings });
  res.json({ warnings });
});

projectsRouter.post('/:id/export', sameOriginOnly, rateLimit({ key: 'export', windowMs: 10 * 60_000, max: 20 }), async (req, res) => {
  const id: string = routeParam(req, 'id');
  const result = await exportProjectPptx(id, req.user!.id, req.user!.email);
  res.setHeader('Cache-Control', 'no-store');
  res.download(result.filePath, result.fileName, (error) => {
    if (error) console.error('[export] download failed:', error.message);
  });
});
