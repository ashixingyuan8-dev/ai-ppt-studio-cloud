import { Router } from 'express';
import { THEMES } from '../../shared/themes.js';
import { requireAuth } from '../auth.js';
import { ApiError, asString, routeParam, sameOriginOnly } from '../http.js';
import {
  createTemplate,
  deleteTemplate,
  getAssetRow,
  getBrandKit,
  listTemplates,
  saveBrandKit,
} from '../db.js';
import { sanitizeTheme } from '../theme.js';

export const libraryRouter = Router();
libraryRouter.use(requireAuth);

libraryRouter.get('/templates', (req, res) => {
  const custom = listTemplates(req.user!.id);
  const builtin = THEMES.map((theme) => ({
    id: theme.id,
    name: theme.name,
    description: theme.description,
    theme,
    builtin: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  }));
  res.json({ templates: [...builtin, ...custom], themes: THEMES });
});

libraryRouter.post('/templates', sameOriginOnly, (req, res) => {
  const name = asString(req.body?.name, 80);
  if (!name) throw new ApiError(400, 'invalid_name', '请输入模板名称。');
  const theme = sanitizeTheme(req.body?.theme, 'ink-ivory');
  theme.name = name;
  const template = createTemplate({
    userId: req.user!.id,
    name,
    description: asString(req.body?.description, 240) || '企业自定义模板',
    theme,
  });
  res.status(201).json({ template });
});

libraryRouter.delete('/templates/:id', sameOriginOnly, (req, res) => {
  if (!deleteTemplate(routeParam(req, 'id'), req.user!.id)) {
    throw new ApiError(404, 'template_not_found', '模板不存在，或是内置模板。');
  }
  res.json({ ok: true });
});

libraryRouter.get('/brand', (req, res) => {
  res.json({ brand: getBrandKit(req.user!.id), themes: THEMES });
});

libraryRouter.put('/brand', sameOriginOnly, (req, res) => {
  const name = asString(req.body?.name, 80) || '我的品牌';
  const footer = asString(req.body?.footer, 160);
  const theme = sanitizeTheme(req.body?.theme, 'ink-ivory');
  theme.name = name;
  const logoAssetId = asString(req.body?.logoAssetId, 120) || null;
  if (logoAssetId) {
    const asset = getAssetRow(logoAssetId);
    if (!asset || asset.user_id !== req.user!.id) {
      throw new ApiError(400, 'invalid_logo', 'Logo 素材不存在。');
    }
  }
  const brand = saveBrandKit({
    userId: req.user!.id,
    name,
    logoAssetId,
    theme,
    footer,
  });
  res.json({ brand });
});
