import { Router } from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { requireAuth } from '../auth.js';
import { ApiError, asString, rateLimit, routeParam, sameOriginOnly } from '../http.js';
import {
  deleteAsset,
  getAssetRow,
  getProjectRow,
  insertAsset,
  listAssetsForProject,
  listUserAssets,
} from '../db.js';
import { parseReference, storeParsedReference, newAssetId } from '../parser.js';

export const assetsRouter = Router();
assetsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

assetsRouter.get('/', (req, res) => {
  const projectId = asString(req.query.projectId, 120);
  if (projectId) {
    const project = getProjectRow(projectId, req.user!.id);
    if (!project) throw new ApiError(404, 'project_not_found', '项目不存在。');
    res.json({ assets: listAssetsForProject(projectId) });
    return;
  }
  res.json({ assets: listUserAssets(req.user!.id) });
});
assetsRouter.post(
  '/',
  sameOriginOnly,
  rateLimit({ key: 'upload', windowMs: 10 * 60_000, max: 40 }),
  upload.single('file'),
  async (req, res) => {
    if (!req.file) throw new ApiError(400, 'file_required', '请选择要上传的文件。');
    const projectId = asString(req.body?.projectId, 120) || null;
    if (projectId) {
      const project = getProjectRow(projectId, req.user!.id);
      if (!project) throw new ApiError(404, 'project_not_found', '项目不存在。');
    }
    const assetId = newAssetId();
    let stored: { filePath: string; thumbPath: string | null } | null = null;
    try {
      const parsed = await parseReference(req.file);
      stored = await storeParsedReference(parsed, req.user!.id, assetId);
      const asset = insertAsset({
        id: assetId,
        userId: req.user!.id,
        projectId,
        name: parsed.name,
        kind: parsed.kind,
        mime: parsed.mime,
        size: parsed.size,
        path: stored.filePath,
        thumbPath: stored.thumbPath,
        width: parsed.width,
        height: parsed.height,
        pageCount: parsed.pageCount,
        excerpt: parsed.excerpt,
        charCount: parsed.charCount,
        ocrUsed: parsed.ocrUsed,
      });
      res.status(201).json({ asset });
    } catch (error) {
      if (stored) {
        fs.rmSync(stored.filePath, { force: true });
        if (stored.thumbPath) fs.rmSync(stored.thumbPath, { force: true });
      }
      throw error;
    }
  },
);

assetsRouter.get('/:id/file', (req, res) => {
  const row = getAssetRow(routeParam(req, 'id'));
  if (!row || row.user_id !== req.user!.id) throw new ApiError(404, 'asset_not_found', '素材不存在。');
  const wantThumb = req.query.thumb === '1';
  const filePath = wantThumb && row.thumb_path ? row.thumb_path : row.path;
  if (!filePath || !fs.existsSync(filePath)) throw new ApiError(404, 'asset_file_missing', '素材文件已丢失。');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(path.resolve(filePath));
});

assetsRouter.delete('/:id', sameOriginOnly, (req, res) => {
  const ok = deleteAsset(routeParam(req, 'id'), req.user!.id);
  if (!ok) throw new ApiError(404, 'asset_not_found', '素材不存在。');
  res.json({ ok: true });
});
