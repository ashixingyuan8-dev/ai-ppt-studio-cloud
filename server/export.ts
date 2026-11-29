import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import type { Project } from '../shared/types.js';
import { getAssetRow, getBrandKit, recordExport, updateProject } from './db.js';
import { buildPptx } from './pptx.js';
import { getOwnedProject, validateProjectSlides } from './service.js';
import { ApiError } from './http.js';

function safeFilePart(value: string): string {
  return (
    value
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'presentation'
  );
}

export async function exportProjectPptx(
  projectId: string,
  userId: string,
  userEmail: string,
): Promise<{ filePath: string; fileName: string; bytes: number; slideCount: number }> {
  const project = getOwnedProject(projectId, userId);
  if (project.status === 'generating' || project.status === 'outlining') {
    throw new ApiError(409, 'project_busy', '项目仍在生成中，请等待完成后再导出。');
  }
  if (project.slides.length === 0) {
    throw new ApiError(409, 'no_slides', '这个项目还没有可导出的页面。请先生成或添加页面。');
  }

  const warnings = validateProjectSlides(project, project.slides);
  updateProject(projectId, userId, { warnings });

  const assetPaths = new Map<string, string>();
  for (const asset of project.assets) {
    if (asset.kind !== 'image') continue;
    const row = getAssetRow(asset.id);
    if (row && fs.existsSync(row.path)) assetPaths.set(asset.id, row.path);
  }

  const brand = getBrandKit(userId);
  let logoPath: string | undefined;
  if (brand?.logoAssetId) {
    const logoRow = getAssetRow(brand.logoAssetId);
    if (logoRow && logoRow.user_id === userId && fs.existsSync(logoRow.path)) {
      logoPath = logoRow.path;
    }
  }
  const exportsDir = path.join(config.dataDir, 'exports');
  await fs.promises.mkdir(exportsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `${safeFilePart(project.title)}-${stamp.slice(0, 19)}.pptx`;
  const filePath = path.join(exportsDir, `${project.id}-${stamp}.pptx`);

  const result = await buildPptx(
    {
      projectTitle: project.title,
      config: project.config,
      themeId: project.themeId,
      theme: project.theme,
      slides: project.slides,
      assets: project.assets,
      assetPaths,
      brandFooter: brand?.footer,
      logoPath,
      author: brand?.name || 'AI PPT Studio',
      company: brand?.name || 'AI PPT Studio',
    },
    filePath,
  );

  recordExport({ userId, projectId, path: filePath, bytes: result.bytes });
  updateProject(projectId, userId, { exportedAt: new Date().toISOString() });

  // Keep the five most recent exports per project, removing older temporary files.
  const old = (await fs.promises.readdir(exportsDir))
    .filter((name) => name.startsWith(`${project.id}-`))
    .sort()
    .reverse()
    .slice(5);
  for (const name of old) {
    await fs.promises.rm(path.join(exportsDir, name), { force: true });
  }

  return { filePath, fileName, bytes: result.bytes, slideCount: result.slideCount };
}

export function exportWarnings(project: Project): number {
  return project.warnings.filter((warning) => warning.severity !== 'info').length;
}

export function exportUserEmail(_userId: string, email: string): string {
  return email;
}
