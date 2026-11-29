import { Router } from 'express';
import { config } from '../config.js';
import { getDb } from '../db.js';
import { getAiStatus } from '../service.js';
import { requireAuth, usageForUser } from '../auth.js';
import { THEMES } from '../../shared/themes.js';

export const systemRouter = Router();

systemRouter.get('/health', (_req, res) => {
  let database = 'ok';
  try {
    getDb().prepare('SELECT 1').get();
  } catch {
    database = 'error';
  }
  res.json({
    ok: database === 'ok',
    service: 'ai-ppt-studio',
    version: config.version,
    database,
    ai: getAiStatus(),
    time: new Date().toISOString(),
  });
});

systemRouter.get('/meta', requireAuth, (req, res) => {
  res.json({
    themes: THEMES,
    usage: usageForUser(req.user!.id),
    limits: {
      maxUploadBytes: config.maxUploadBytes,
      dailyAiLimit: config.dailyAiLimit,
      monthlySlideLimit: config.monthlySlideLimit,
      maxSlides: 20,
    },
    ai: getAiStatus(),
    version: config.version,
  });
});
