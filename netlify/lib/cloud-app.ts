import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import type { DeckConfig, DeckOutline, DeckSlide, Language, OutlineSlide, Scene, ThemeTokens } from '../../shared/types.js';
import { SCENES, THEMES, getTheme } from '../../shared/themes.js';
import { config } from '../../server/config.js';
import {
  ApiError,
  asNumber,
  asString,
  errorHandler,
  notFound,
  rateLimit,
  routeParam,
  sameOriginOnly,
} from '../../server/http.js';
import { regenerateSlide } from '../../server/ai.js';
import { normalizeGeneratedSlide, normalizeOutline } from '../../server/slides.js';
import { sanitizeTheme } from '../../server/theme.js';
import {
  attachAssetsToProject,
  countUsers,
  createTemplate,
  createUser,
  createGenerationJob,
  deleteAsset,
  deleteProject,
  deleteTemplate,
  findUserByEmail,
  getAssetRow,
  getActiveJob,
  getBrandKit,
  getProject,
  insertAsset,
  insertProject,
  listAssetsForProject,
  listProjects,
  listTemplates,
  listUserAssets,
  recordUsage,
  saveBrandKit,
  updateProject,
  updateUserPassword,
  updateUserProfile,
} from './cloud-db.js';
import {
  attachUser,
  canGenerate,
  createSession,
  destroySession,
  hashPassword,
  isSecureRequest,
  normalizeEmail,
  requireAuth,
  usageForUser,
  validEmail,
  validatePassword,
  verifyPassword,
} from './cloud-auth.js';
import {
  buildGenerationContext,
  getOwnedProject,
  requireOutline,
  runDeckGeneration,
  runOutlineJob,
  validateProjectSlides,
  aiStatus,
} from './cloud-service.js';
import { getWaitUntil } from './cloud-context.js';
import { parseReference, extensionForKind } from './cloud-parser.js';
import { assetKey, deleteAssetBlob, getAsset, putAsset } from './cloud-storage.js';
import { buildCloudExport } from './cloud-export.js';

const LANGUAGES = new Set<Language>(['zh', 'en', 'bilingual']);
const SCENE_IDS = new Set<string>(SCENES.map((scene) => scene.id));

function clamp(value: number | null, min: number, max: number, fallback: number): number {
  if (value === null || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function parseConfig(raw: unknown, themeId: string): DeckConfig {
  const input = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const language =
    typeof input.language === 'string' && LANGUAGES.has(input.language as Language)
      ? (input.language as Language)
      : 'zh';
  const scene =
    typeof input.scene === 'string' && SCENE_IDS.has(input.scene) ? (input.scene as Scene) : 'general';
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

async function verifyAssetIds(userId: string, ids: unknown): Promise<string[]> {
  if (!Array.isArray(ids)) return [];
  const result: string[] = [];
  for (const raw of ids.slice(0, 12)) {
    if (typeof raw !== 'string') continue;
    const asset = await getAssetRow(raw);
    if (asset && asset.user_id === userId) result.push(raw);
  }
  return result;
}

async function triggerBackground(projectId: string, userId: string, jobId?: string): Promise<void> {
  const work = runDeckGeneration(projectId, userId, jobId).catch(() => undefined);
  const waitUntil = getWaitUntil();
  // Netlify v2: keep the task alive with waitUntil.
  // Render/local: the Node process owns the task, so return 202 without
  // blocking the HTTP request. Progress is persisted to the database.
  if (waitUntil) {
    waitUntil(work);
    return;
  }
  void work;
}

export function createCloudApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(express.json({ limit: '8mb' }));
  app.use(cookieParser());
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(attachUser);
  app.use('/api', rateLimit({ key: 'api', windowMs: 60_000, max: 600 }));

  app.get('/api/health', async (_req, res) => {
    let database = 'ok';
    try {
      await countUsers();
    } catch {
      database = 'error';
    }
    res.json({
      ok: database === 'ok',
      service: 'ai-ppt-studio',
      version: config.version,
      database,
      ai: aiStatus(),
      time: new Date().toISOString(),
    });
  });

  app.get('/api/meta', requireAuth, async (req, res) => {
    res.json({
      themes: THEMES,
      usage: await usageForUser(req.user!.id),
      limits: {
        maxUploadBytes: config.maxUploadBytes,
        dailyAiLimit: config.dailyAiLimit,
        monthlySlideLimit: config.monthlySlideLimit,
        maxSlides: 20,
      },
      ai: aiStatus(),
      version: config.version,
    });
  });

  // ---- auth ----------------------------------------------------------------
  app.get('/api/auth/status', async (req, res) => {
    const setupRequired = (await countUsers()) === 0;
    if (!req.user) {
      res.json({
        authenticated: false,
        setupRequired,
        registrationOpen: setupRequired || config.allowRegistration,
        aiConfigured: config.aiConfigured,
      });
      return;
    }
    res.json({
      authenticated: true,
      setupRequired,
      registrationOpen: setupRequired || config.allowRegistration,
      user: req.user,
      usage: await usageForUser(req.user.id),
      aiConfigured: config.aiConfigured,
    });
  });

  app.post(
    '/api/auth/register',
    sameOriginOnly,
    rateLimit({ key: 'register', windowMs: 60 * 60 * 1000, max: 8 }),
    async (req, res) => {
      const setupRequired = (await countUsers()) === 0;
      if (!setupRequired) {
        if (!config.allowRegistration) {
          throw new ApiError(403, 'registration_closed', '公开注册已关闭。请联系管理员创建账户。');
        }
        if (config.signupCode && asString(req.body?.code, 120) !== config.signupCode) {
          throw new ApiError(403, 'invalid_invite', '邀请码不正确。');
        }
      }
      const name = asString(req.body?.name, 80);
      const email = normalizeEmail(asString(req.body?.email, 254));
      const password = asString(req.body?.password, 200);
      if (name.length < 1) throw new ApiError(400, 'invalid_name', '请输入你的姓名。');
      if (!validEmail(email)) throw new ApiError(400, 'invalid_email', '请输入有效的邮箱地址。');
      if (await findUserByEmail(email)) throw new ApiError(409, 'email_exists', '这个邮箱已经注册。');
      const passwordError = validatePassword(password);
      if (passwordError) throw new ApiError(400, 'weak_password', passwordError);
      const user = await createUser({
        email,
        name,
        passwordHash: hashPassword(password),
        role: setupRequired ? 'owner' : 'member',
      });
      await createSession(user.id, res, isSecureRequest(req));
      res.status(201).json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          createdAt: user.created_at,
        },
        usage: await usageForUser(user.id),
      });
    },
  );

  app.post(
    '/api/auth/login',
    sameOriginOnly,
    rateLimit({ key: 'login', windowMs: 15 * 60 * 1000, max: 20 }),
    async (req, res) => {
      const email = normalizeEmail(asString(req.body?.email, 254));
      const password = asString(req.body?.password, 200);
      if (!email || !password) throw new ApiError(400, 'invalid_credentials', '请输入邮箱和密码。');
      const user = await findUserByEmail(email);
      if (!user || !verifyPassword(password, user.password_hash)) {
        throw new ApiError(401, 'invalid_credentials', '邮箱或密码不正确。');
      }
      await createSession(user.id, res, isSecureRequest(req));
      res.json({
        user: {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          createdAt: user.created_at,
        },
        usage: await usageForUser(user.id),
      });
    },
  );

  app.post('/api/auth/logout', sameOriginOnly, async (req, res) => {
    await destroySession(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/usage', requireAuth, async (req, res) => {
    res.json(await usageForUser(req.user!.id));
  });

  app.patch('/api/auth/profile', requireAuth, sameOriginOnly, async (req, res) => {
    const name = asString(req.body?.name, 80);
    if (!name) throw new ApiError(400, 'invalid_name', '姓名不能为空。');
    await updateUserProfile(req.user!.id, name);
    res.json({ ok: true, name });
  });

  app.post('/api/auth/password', requireAuth, sameOriginOnly, async (req, res) => {
    const current = asString(req.body?.currentPassword, 200);
    const next = asString(req.body?.newPassword, 200);
    const user = await findUserByEmail(req.user!.email);
    if (!user || !verifyPassword(current, user.password_hash)) {
      throw new ApiError(400, 'invalid_password', '当前密码不正确。');
    }
    const error = validatePassword(next);
    if (error) throw new ApiError(400, 'weak_password', error);
    await updateUserPassword(user.id, hashPassword(next));
    res.json({ ok: true });
  });

  // ---- projects ------------------------------------------------------------
  app.get('/api/projects', requireAuth, async (req, res) => {
    res.json({ projects: await listProjects(req.user!.id) });
  });

  app.post(
    '/api/projects',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'create-project', windowMs: 60_000, max: 20 }),
    async (req, res) => {
      const prompt = asString(req.body?.prompt, 12000);
      if (prompt.length < 6) throw new ApiError(400, 'prompt_required', '请用至少一句话描述这次演示。');
      const requestedTheme = sanitizeTheme(req.body?.theme, asString(req.body?.themeId, 64) || 'ink-ivory');
      let theme: ThemeTokens = requestedTheme;
      if (req.body?.templateId) {
        const template = (await listTemplates(req.user!.id)).find(
          (item) => item.id === asString(req.body.templateId, 120),
        );
        if (template) theme = sanitizeTheme(template.theme, template.theme.id);
      }
      const parsedConfig = parseConfig(req.body?.config, theme.id);
      const cfgLanguage = asString(req.body?.config?.language, 20) as Language;
      if (LANGUAGES.has(cfgLanguage)) parsedConfig.language = cfgLanguage;
      const requestedTitle = asString(req.body?.title, 120);
      const title = requestedTitle || titleFromPrompt(prompt);
      const project = await insertProject({
        id: `prj_${randomUUID()}`,
        userId: req.user!.id,
        title,
        prompt,
        config: { ...parsedConfig, styleId: theme.id },
        themeId: theme.id,
        theme,
      });
      await attachAssetsToProject(
        req.user!.id,
        project.id,
        await verifyAssetIds(req.user!.id, req.body?.assetIds),
      );
      res.status(201).json({ project: await getProject(project.id, req.user!.id) });
    },
  );

  app.get('/api/projects/:id', requireAuth, async (req, res) => {
    res.json({ project: await getOwnedProject(routeParam(req, 'id'), req.user!.id) });
  });

  app.get('/api/projects/:id/status', requireAuth, async (req, res) => {
    const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
    res.json({
      id: project.id,
      status: project.status,
      progress: project.progress,
      error: project.error,
      slides: project.slides.length,
      updatedAt: project.updatedAt,
    });
  });

  app.patch('/api/projects/:id', requireAuth, sameOriginOnly, async (req, res) => {
    const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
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
      throw new ApiError(400, 'use_outline_endpoint', '请使用大纲接口保存大纲修改。');
    }
    if (Object.keys(patch).length === 0 && req.body?.assetIds === undefined) {
      res.json({ project });
      return;
    }
    patch.exportedAt = null;
    await updateProject(project.id, req.user!.id, patch);
    if (req.body?.assetIds !== undefined) {
      await attachAssetsToProject(
        req.user!.id,
        project.id,
        await verifyAssetIds(req.user!.id, req.body.assetIds),
      );
    }
    res.json({ project: await getOwnedProject(project.id, req.user!.id) });
  });

  app.delete('/api/projects/:id', requireAuth, sameOriginOnly, async (req, res) => {
    const ok = await deleteProject(routeParam(req, 'id'), req.user!.id);
    if (!ok) throw new ApiError(404, 'project_not_found', '项目不存在，或你没有访问权限。');
    res.json({ ok: true });
  });

  app.post(
    '/api/projects/:id/outline',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'outline', windowMs: 10 * 60_000, max: 20 }),
    async (req, res) => {
      if (!config.aiConfigured) throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API。');
      const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
      const active = await getActiveJob(project.id, 'outline');
      if (active) {
        res.status(202).json({
          project: await getOwnedProject(project.id, req.user!.id),
          job: active,
          alreadyRunning: true,
          message: '大纲任务已在后台执行，无需重复提交。',
        });
        return;
      }
      if (project.status === 'generating') {
        throw new ApiError(409, 'project_busy', '项目正在生成中，请稍候。');
      }
      const usage = await usageForUser(req.user!.id);
      canGenerate(usage, 1);
      const promptOverride = asString(req.body?.prompt, 12000);
      const progress = {
        stage: 'outline_queued',
        completed: 0,
        total: 1,
        message: '大纲任务已排队，正在后台生成',
      };
      await updateProject(project.id, req.user!.id, {
        prompt: promptOverride || project.prompt,
        status: 'outlining',
        error: null,
        progress,
      });
      try {
        const { job, created } = await createGenerationJob({
          projectId: project.id,
          userId: req.user!.id,
          kind: 'outline',
        });
        void runOutlineJob(job.id).catch((error) => {
          console.error('[outline-job]', project.id, error);
        });
        res.status(202).json({
          project: await getOwnedProject(project.id, req.user!.id),
          job,
          alreadyRunning: !created,
          message: '大纲任务已开始，页面会显示真实进度。',
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '大纲任务启动失败';
        await updateProject(project.id, req.user!.id, {
          status: 'error',
          error: message,
          progress: null,
        });
        throw error;
      }
    },
  );

  app.patch('/api/projects/:id/outline', requireAuth, sameOriginOnly, async (req, res) => {
    const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
    const outline = normalizeOutline(req.body?.outline ?? req.body, project.config);
    if (outline.slides.length < 3) throw new ApiError(400, 'outline_too_short', '至少需要 3 页大纲。');
    if (outline.slides.length > 24) throw new ApiError(400, 'outline_too_long', '大纲最多支持 24 页。');
    const updated = await updateProject(project.id, req.user!.id, {
      outline,
      config: { ...project.config, slideCount: outline.slides.length, styleId: project.theme.id },
      status: 'outline_ready',
      error: null,
      exportedAt: null,
    });
    res.json({ project: updated, outline });
  });

  app.post(
    '/api/projects/:id/generate',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'generate', windowMs: 10 * 60_000, max: 12 }),
    async (req, res) => {
      if (!config.aiConfigured) throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API。');
      const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
      const active = await getActiveJob(project.id, 'slides');
      if (active) {
        res.status(202).json({
          ok: true,
          alreadyRunning: true,
          job: active,
          message: '生成任务已在后台执行，无需重复提交。',
        });
        return;
      }
      const outline = requireOutline(project);
      const usage = await usageForUser(req.user!.id);
      canGenerate(usage, outline.slides.length);
      const progress = {
        stage: 'starting',
        completed: 0,
        total: outline.slides.length,
        message: '正在准备生成',
      };
      await updateProject(project.id, req.user!.id, {
        status: 'generating',
        error: null,
        progress,
      });
      try {
        const { job, created } = await createGenerationJob({
          projectId: project.id,
          userId: req.user!.id,
          kind: 'slides',
        });
        await triggerBackground(project.id, req.user!.id, job.id);
        res.status(202).json({
          ok: true,
          alreadyRunning: !created,
          job,
          message: created ? '生成任务已开始' : '生成任务已在后台执行',
          slides: outline.slides.length,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : '后台任务启动失败';
        await updateProject(project.id, req.user!.id, {
          status: 'error',
          error: message,
          progress: null,
        });
        throw error;
      }
    },
  );

  app.put('/api/projects/:id/slides', requireAuth, sameOriginOnly, async (req, res) => {
    const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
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
      if (!forcedId && typeof record.id === 'string' && /^sld_[A-Za-z0-9-]+$/.test(record.id)) forcedId = record.id;
      if (forcedId && usedIds.has(forcedId)) forcedId = undefined;
      const normalized = normalizeGeneratedSlide(record, fallback, project.assets, forcedId);
      let id = normalized.id;
      if (usedIds.has(id)) id = `sld_${randomUUID()}`;
      usedIds.add(id);
      return { ...normalized, id };
    });
    const warnings = validateProjectSlides(project, slides);
    const updated = await updateProject(project.id, req.user!.id, {
      slides,
      warnings,
      config: { ...project.config, slideCount: slides.length },
      status: project.status === 'draft' ? 'ready' : project.status,
      error: null,
      exportedAt: null,
    });
    res.json({ project: updated, warnings });
  });

  app.post(
    '/api/projects/:id/regenerate',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'regen', windowMs: 10 * 60_000, max: 30 }),
    async (req, res) => {
      if (!config.aiConfigured) throw new ApiError(503, 'ai_not_configured', '服务端尚未配置 DeepSeek API。');
      const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
      if (project.status === 'generating' || project.status === 'outlining') {
        throw new ApiError(409, 'project_busy', '项目正在生成中，请稍候。');
      }
      const slideId = asString(req.body?.slideId, 120);
      const slide = project.slides.find((item) => item.id === slideId);
      if (!slide) throw new ApiError(404, 'slide_not_found', '这一页不存在。');
      const usage = await usageForUser(req.user!.id);
      canGenerate(usage, 1);
      const context = await buildGenerationContext(project, req.user!.id);
      const next = await regenerateSlide({
        context,
        outline: project.outline,
        slide,
        instruction: asString(req.body?.instruction, 600),
      });
      const slides = project.slides.map((item) => (item.id === slideId ? next : item));
      const warnings = validateProjectSlides(project, slides);
      const updated = await updateProject(project.id, req.user!.id, {
        slides,
        warnings,
        status: 'ready',
        error: null,
        exportedAt: null,
      });
      await recordUsage({ userId: req.user!.id, kind: 'regen', units: 1, projectId: project.id });
      res.json({ project: updated, slide: next, warnings });
    },
  );

  app.post('/api/projects/:id/validate', requireAuth, sameOriginOnly, async (req, res) => {
    const project = await getOwnedProject(routeParam(req, 'id'), req.user!.id);
    const warnings = validateProjectSlides(project, project.slides);
    await updateProject(project.id, req.user!.id, { warnings });
    res.json({ warnings });
  });

  app.post(
    '/api/projects/:id/export',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'export', windowMs: 10 * 60_000, max: 20 }),
    async (req, res) => {
      const result = await buildCloudExport(routeParam(req, 'id'), req.user!.id);
      res.json({ ok: true, ...result });
    },
  );

  // ---- assets --------------------------------------------------------------
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.maxUploadBytes, files: 1 },
  });

  app.get('/api/assets', requireAuth, async (req, res) => {
    const projectId = asString(req.query.projectId, 120);
    if (projectId) {
      const project = await getProject(projectId, req.user!.id);
      if (!project) throw new ApiError(404, 'project_not_found', '项目不存在。');
      res.json({ assets: await listAssetsForProject(projectId) });
      return;
    }
    res.json({ assets: await listUserAssets(req.user!.id) });
  });

  app.post(
    '/api/assets',
    requireAuth,
    sameOriginOnly,
    rateLimit({ key: 'upload', windowMs: 10 * 60_000, max: 40 }),
    upload.single('file'),
    async (req, res) => {
      if (!req.file) throw new ApiError(400, 'file_required', '请选择要上传的文件。');
      const projectId = asString(req.body?.projectId, 120) || null;
      if (projectId && !(await getProject(projectId, req.user!.id))) {
        throw new ApiError(404, 'project_not_found', '项目不存在。');
      }
      const assetId = `ast_${randomUUID()}`;
      const parsed = await parseReference(req.file);
      const key = assetKey(req.user!.id, assetId, parsed.extension || extensionForKind(parsed.kind));
      let stored = false;
      try {
        await putAsset(key, new Uint8Array(parsed.buffer), {
          name: parsed.name,
          mime: parsed.mime,
          userId: req.user!.id,
        });
        stored = true;
        const asset = await insertAsset({
          id: assetId,
          userId: req.user!.id,
          projectId,
          name: parsed.name,
          kind: parsed.kind,
          mime: parsed.mime,
          size: parsed.size,
          blobKey: key,
          width: parsed.width,
          height: parsed.height,
          pageCount: parsed.pageCount,
          excerpt: parsed.excerpt,
          charCount: parsed.charCount,
          ocrUsed: parsed.ocrUsed,
        });
        res.status(201).json({ asset });
      } catch (error) {
        if (stored) await deleteAssetBlob(key).catch(() => undefined);
        throw error;
      }
    },
  );

  app.get('/api/assets/:id/file', requireAuth, async (req, res) => {
    const row = await getAssetRow(routeParam(req, 'id'));
    if (!row || row.user_id !== req.user!.id) throw new ApiError(404, 'asset_not_found', '素材不存在。');
    const data = await getAsset(row.blob_key);
    if (!data) throw new ApiError(404, 'asset_file_missing', '素材文件已丢失。');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.type(row.mime || 'application/octet-stream');
    res.send(Buffer.from(data));
  });

  app.delete('/api/assets/:id', requireAuth, sameOriginOnly, async (req, res) => {
    const row = await getAssetRow(routeParam(req, 'id'));
    if (!row || row.user_id !== req.user!.id) throw new ApiError(404, 'asset_not_found', '素材不存在。');
    await deleteAssetBlob(row.blob_key).catch(() => undefined);
    await deleteAsset(row.id, req.user!.id);
    res.json({ ok: true });
  });

  // ---- templates / brand --------------------------------------------------
  app.get('/api/templates', requireAuth, async (req, res) => {
    res.json({
      templates: [
        ...THEMES.map((theme) => ({
          id: theme.id,
          name: theme.name,
          description: theme.description,
          theme,
          builtin: true,
          createdAt: '2026-01-01T00:00:00.000Z',
        })),
        ...(await listTemplates(req.user!.id)),
      ],
      themes: THEMES,
    });
  });

  app.post('/api/templates', requireAuth, sameOriginOnly, async (req, res) => {
    const name = asString(req.body?.name, 80);
    if (!name) throw new ApiError(400, 'invalid_name', '请输入模板名称。');
    const theme = sanitizeTheme(req.body?.theme, 'ink-ivory');
    theme.name = name;
    res.status(201).json({
      template: await createTemplate({
        userId: req.user!.id,
        name,
        description: asString(req.body?.description, 240) || '企业自定义模板',
        theme,
      }),
    });
  });

  app.delete('/api/templates/:id', requireAuth, sameOriginOnly, async (req, res) => {
    if (!(await deleteTemplate(routeParam(req, 'id'), req.user!.id))) {
      throw new ApiError(404, 'template_not_found', '模板不存在，或是内置模板。');
    }
    res.json({ ok: true });
  });

  app.get('/api/brand', requireAuth, async (req, res) => {
    res.json({ brand: await getBrandKit(req.user!.id), themes: THEMES });
  });

  app.put('/api/brand', requireAuth, sameOriginOnly, async (req, res) => {
    const name = asString(req.body?.name, 80) || '我的品牌';
    const footer = asString(req.body?.footer, 160);
    const theme = sanitizeTheme(req.body?.theme, 'ink-ivory');
    theme.name = name;
    const logoAssetId = asString(req.body?.logoAssetId, 120) || null;
    if (logoAssetId) {
      const logo = await getAssetRow(logoAssetId);
      if (!logo || logo.user_id !== req.user!.id) throw new ApiError(400, 'invalid_logo', 'Logo 素材不存在。');
    }
    res.json({
      brand: await saveBrandKit({ userId: req.user!.id, name, logoAssetId, theme, footer }),
    });
  });

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}
