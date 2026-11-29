import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Project, ProjectAsset } from '../../shared/types.js';
import { buildPptx } from '../../server/pptx.js';
import { ApiError } from '../../server/http.js';
import { extensionForKind } from './cloud-parser.js';
import {
  getAssetRow,
  getBrandKit,
  recordExport,
  updateProject,
} from './cloud-db.js';
import { getExport, getAsset, putExport } from './cloud-storage.js';
import { getOwnedProject, validateProjectSlides } from './cloud-service.js';

function safeFilePart(value: string): string {
  return (
    value
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
      .replace(/\s+/g, '-')
      .slice(0, 60) || 'presentation'
  );
}

function assetExtension(asset: ProjectAsset): string {
  return path.extname(asset.name) || extensionForKind(asset.kind);
}

async function writeBlobToTemp(
  dir: string,
  key: string,
  fileName: string,
): Promise<string | undefined> {
  const data = await getAsset(key);
  if (!data) return undefined;
  const target = path.join(dir, fileName);
  await fs.writeFile(target, Buffer.from(data));
  return target;
}

export async function buildCloudExport(
  projectId: string,
  userId: string,
): Promise<{ fileName: string; base64: string; bytes: number; slideCount: number }> {
  const project = await getOwnedProject(projectId, userId);
  if (project.status === 'generating' || project.status === 'outlining') {
    throw new ApiError(409, 'project_busy', '项目仍在生成中，请等待完成后再导出。');
  }
  if (project.slides.length === 0) {
    throw new ApiError(409, 'no_slides', '这个项目还没有可导出的页面。请先生成或添加页面。');
  }

  const warnings = validateProjectSlides(project, project.slides);
  await updateProject(projectId, userId, { warnings });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-ppt-export-'));
  const assetPaths = new Map<string, string>();
  try {
    for (const asset of project.assets) {
      if (asset.kind !== 'image') continue;
      const row = await getAssetRow(asset.id);
      if (!row) continue;
      const filePath = await writeBlobToTemp(tempDir, row.blob_key, `${row.id}${assetExtension(asset)}`);
      if (filePath) assetPaths.set(asset.id, filePath);
    }

    const brand = await getBrandKit(userId);
    let logoPath: string | undefined;
    if (brand?.logoAssetId) {
      const logoRow = await getAssetRow(brand.logoAssetId);
      if (logoRow) {
        logoPath = await writeBlobToTemp(
          tempDir,
          logoRow.blob_key,
          `${logoRow.id}${path.extname(logoRow.name) || '.img'}`,
        );
      }
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `${safeFilePart(project.title)}-${stamp.slice(0, 19)}.pptx`;
    const outputPath = path.join(tempDir, `${randomUUID()}.pptx`);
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
      outputPath,
    );
    const buffer = await fs.readFile(outputPath);
    const blobKey = `exports/${userId}/${project.id}/${Date.now()}.pptx`;
    await putExport(blobKey, new Uint8Array(buffer), {
      fileName,
      projectId: project.id,
      bytes: String(buffer.length),
    });
    await recordExport({ userId, projectId, blobKey, bytes: buffer.length });
    await updateProject(projectId, userId, { exportedAt: new Date().toISOString() });

    return {
      fileName,
      base64: buffer.toString('base64'),
      bytes: result.bytes,
      slideCount: result.slideCount,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function downloadStoredExport(key: string): Promise<ArrayBuffer | null> {
  return getExport(key);
}

// Keep TypeScript aware that Project is part of this module's public contract.
export type _Project = Project;
