import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type {
  BrandKit,
  DeckConfig,
  DeckOutline,
  DeckSlide,
  Project,
  ProjectAsset,
  ProjectStatus,
  ProjectSummary,
  TemplateRecord,
  ThemeTokens,
  User,
  ValidationIssue,
} from '../shared/types.js';
import { config } from './config.js';
import { getTheme } from '../shared/themes.js';

let database: DatabaseSync | null = null;

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix?: string): string {
  return `${prefix ? `${prefix}_` : ''}${randomUUID()}`;
}

export function getDb(): DatabaseSync {
  if (!database) {
    database = new DatabaseSync(config.dbPath);
    database.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
    migrate(database);
  }
  return database;
}

export function closeDb(): void {
  if (database) {
    database.close();
    database = null;
  }
}

function migrate(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      config_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      theme_id TEXT NOT NULL,
      theme_json TEXT,
      outline_json TEXT,
      slides_json TEXT NOT NULL DEFAULT '[]',
      warnings_json TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      progress_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      exported_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_projects_user_updated ON projects(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      path TEXT NOT NULL,
      thumb_path TEXT,
      width INTEGER,
      height INTEGER,
      page_count INTEGER,
      excerpt TEXT NOT NULL DEFAULT '',
      char_count INTEGER NOT NULL DEFAULT 0,
      ocr_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id);

    CREATE TABLE IF NOT EXISTS project_assets (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (project_id, asset_id)
    );
    CREATE INDEX IF NOT EXISTS idx_project_assets_asset ON project_assets(asset_id);

    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      theme_json TEXT NOT NULL,
      builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_templates_user ON templates(user_id);

    CREATE TABLE IF NOT EXISTS brand_kits (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      logo_asset_id TEXT,
      theme_json TEXT NOT NULL,
      footer TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      units INTEGER NOT NULL DEFAULT 1,
      project_id TEXT,
      meta_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_usage_user_created ON usage_events(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS exports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      path TEXT NOT NULL,
      bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_exports_project ON exports(project_id, created_at DESC);
  `);

  const projectColumns = db.prepare(`PRAGMA table_info(projects)`).all() as { name: string }[];
  if (!projectColumns.some((column) => column.name === 'theme_json')) {
    db.exec(`ALTER TABLE projects ADD COLUMN theme_json TEXT;`);
  }

  // Backfill the many-to-many project/asset relation from the original
  // single-project column, then keep the column for backwards compatibility.
  db.exec(`
    INSERT OR IGNORE INTO project_assets (project_id, asset_id, created_at)
    SELECT project_id, id, created_at FROM assets WHERE project_id IS NOT NULL;
  `);

  // A crash or intentional stop should not leave a project permanently "generating".
  const stuck = db
    .prepare(`SELECT id FROM projects WHERE status = 'generating' OR status = 'outlining'`)
    .all() as { id: string }[];
  if (stuck.length > 0) {
    const update = db.prepare(
      `UPDATE projects SET status = 'error', error = ?, progress_json = NULL, updated_at = ? WHERE id = ?`,
    );
    for (const row of stuck) {
      update.run('服务在生成过程中重启，请重新生成。已完成的大纲与页面仍会保留。', nowIso(), row.id);
    }
  }
}

function json<T>(value: string | null | undefined, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: 'owner' | 'member';
  created_at: string;
}

interface ProjectRow {
  id: string;
  user_id: string;
  title: string;
  prompt: string;
  config_json: string;
  status: ProjectStatus;
  theme_id: string;
  theme_json: string | null;
  outline_json: string | null;
  slides_json: string;
  warnings_json: string;
  error: string | null;
  progress_json: string | null;
  created_at: string;
  updated_at: string;
  exported_at: string | null;
}

interface AssetRow {
  id: string;
  user_id: string;
  project_id: string | null;
  name: string;
  kind: ProjectAsset['kind'];
  mime: string;
  size: number;
  path: string;
  thumb_path: string | null;
  width: number | null;
  height: number | null;
  page_count: number | null;
  excerpt: string;
  char_count: number;
  ocr_used: number;
  created_at: string;
}

export function publicUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export function findUserByEmail(email: string): UserRow | undefined {
  return getDb().prepare('SELECT * FROM users WHERE email = ?').get(email.toLowerCase()) as
    | UserRow
    | undefined;
}

export function findUserById(id: string): UserRow | undefined {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function countUsers(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number };
  return Number(row.n);
}

export function createUser(input: {
  email: string;
  name: string;
  passwordHash: string;
  role: 'owner' | 'member';
}): UserRow {
  const id = newId('usr');
  const createdAt = nowIso();
  getDb()
    .prepare(
      `INSERT INTO users (id, email, name, password_hash, role, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(id, input.email.toLowerCase(), input.name, input.passwordHash, input.role, createdAt);
  return findUserById(id)!;
}

export function updateUserPassword(userId: string, passwordHash: string): void {
  getDb().prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
}

export function updateUserProfile(userId: string, name: string): void {
  getDb().prepare('UPDATE users SET name = ? WHERE id = ?').run(name, userId);
}

function assetFromRow(row: AssetRow): ProjectAsset {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    size: row.size,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    pageCount: row.page_count ?? undefined,
    excerpt: row.excerpt,
    charCount: row.char_count,
    ocrUsed: row.ocr_used === 1,
    createdAt: row.created_at,
  };
}

export function getAssetRow(id: string): AssetRow | undefined {
  return getDb().prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRow | undefined;
}

export function listAssetsForProject(projectId: string): ProjectAsset[] {
  const rows = getDb()
    .prepare(
      `SELECT a.* FROM assets a
       JOIN project_assets pa ON pa.asset_id = a.id
       WHERE pa.project_id = ? ORDER BY pa.created_at ASC`,
    )
    .all(projectId) as unknown as AssetRow[];
  return rows.map(assetFromRow);
}

export function listUserAssets(userId: string, limit = 200): ProjectAsset[] {
  const rows = getDb()
    .prepare('SELECT * FROM assets WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
    .all(userId, limit) as unknown as AssetRow[];
  return rows.map(assetFromRow);
}

export function withAssets(row: ProjectRow, assets?: ProjectAsset[]): Project {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    config: json<DeckConfig>(row.config_json, {
      slideCount: 8,
      language: 'zh',
      scene: 'general',
      audience: '管理层',
      styleId: 'ink-ivory',
      tone: '沉稳、克制、结论先行',
      includeNotes: true,
    }),
    status: row.status,
    themeId: row.theme_id,
    theme: json<ThemeTokens | null>(row.theme_json, null) ?? getTheme(row.theme_id),
    outline: json<DeckOutline | null>(row.outline_json, null),
    slides: json<DeckSlide[]>(row.slides_json, []),
    assets: assets ?? listAssetsForProject(row.id),
    warnings: json<ValidationIssue[]>(row.warnings_json, []),
    error: row.error,
    progress: json<Project['progress']>(row.progress_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    exportedAt: row.exported_at,
    thumbnail: null,
  };
}

export function getProjectRow(id: string, userId: string): ProjectRow | undefined {
  return getDb().prepare('SELECT * FROM projects WHERE id = ? AND user_id = ?').get(id, userId) as
    | ProjectRow
    | undefined;
}

export function getProject(id: string, userId: string): Project | undefined {
  const row = getProjectRow(id, userId);
  return row ? withAssets(row) : undefined;
}

export function listProjects(userId: string): ProjectSummary[] {
  const rows = getDb()
    .prepare('SELECT * FROM projects WHERE user_id = ? ORDER BY updated_at DESC LIMIT 200')
    .all(userId) as unknown as ProjectRow[];
  return rows.map((row) => {
    const slides = json<DeckSlide[]>(row.slides_json, []);
    const config = json<DeckConfig>(row.config_json, {} as DeckConfig);
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      themeId: row.theme_id,
      theme: json<ThemeTokens | null>(row.theme_json, null) ?? getTheme(row.theme_id),
      slideCount: slides.length,
      language: config.language || 'zh',
      scene: config.scene || 'general',
      updatedAt: row.updated_at,
      createdAt: row.created_at,
      exportedAt: row.exported_at,
      thumbnail: null,
    };
  });
}

export function insertProject(input: {
  id: string;
  userId: string;
  title: string;
  prompt: string;
  config: DeckConfig;
  themeId: string;
  theme?: ThemeTokens;
}): Project {
  const time = nowIso();
  getDb()
    .prepare(
      `INSERT INTO projects
       (id, user_id, title, prompt, config_json, status, theme_id, theme_json, outline_json,
        slides_json, warnings_json, error, progress_json, created_at, updated_at, exported_at)
       VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, NULL, '[]', '[]', NULL, NULL, ?, ?, NULL)`,
    )
    .run(
      input.id,
      input.userId,
      input.title,
      input.prompt,
      JSON.stringify(input.config),
      input.themeId,
      JSON.stringify(input.theme ?? getTheme(input.themeId)),
      time,
      time,
    );
  return getProject(input.id, input.userId)!;
}

export function updateProject(
  id: string,
  userId: string,
  patch: {
    title?: string;
    prompt?: string;
    config?: DeckConfig;
    status?: ProjectStatus;
    themeId?: string;
    theme?: ThemeTokens;
    outline?: DeckOutline | null;
    slides?: DeckSlide[];
    warnings?: ValidationIssue[];
    error?: string | null;
    progress?: Project['progress'];
    exportedAt?: string | null;
  },
): Project | undefined {
  const current = getProjectRow(id, userId);
  if (!current) return undefined;
  const fields: string[] = [];
  const values: SQLInputValue[] = [];
  const set = (column: string, value: SQLInputValue) => {
    fields.push(`${column} = ?`);
    values.push(value);
  };
  if (patch.title !== undefined) set('title', patch.title);
  if (patch.prompt !== undefined) set('prompt', patch.prompt);
  if (patch.config !== undefined) set('config_json', JSON.stringify(patch.config));
  if (patch.status !== undefined) set('status', patch.status);
  if (patch.themeId !== undefined) set('theme_id', patch.themeId);
  if (patch.theme !== undefined) set('theme_json', JSON.stringify(patch.theme));
  if (patch.outline !== undefined) set('outline_json', patch.outline ? JSON.stringify(patch.outline) : null);
  if (patch.slides !== undefined) set('slides_json', JSON.stringify(patch.slides));
  if (patch.warnings !== undefined) set('warnings_json', JSON.stringify(patch.warnings));
  if (patch.error !== undefined) set('error', patch.error);
  if (patch.progress !== undefined) set('progress_json', patch.progress ? JSON.stringify(patch.progress) : null);
  if (patch.exportedAt !== undefined) set('exported_at', patch.exportedAt);
  set('updated_at', nowIso());
  values.push(id, userId);
  getDb()
    .prepare(`UPDATE projects SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`)
    .run(...values);
  return getProject(id, userId);
}

export function deleteProject(id: string, userId: string): boolean {
  const result = getDb()
    .prepare('DELETE FROM projects WHERE id = ? AND user_id = ?')
    .run(id, userId);
  return Number(result.changes) > 0;
}

export function attachAssetsToProject(userId: string, projectId: string, assetIds: string[]): void {
  if (assetIds.length === 0) return;
  const own = getDb().prepare('SELECT id FROM assets WHERE id = ? AND user_id = ?');
  const insert = getDb().prepare(
    'INSERT OR IGNORE INTO project_assets (project_id, asset_id, created_at) VALUES (?, ?, ?)',
  );
  for (const assetId of assetIds) {
    if (own.get(assetId, userId)) insert.run(projectId, assetId, nowIso());
  }
}

export function insertAsset(input: {
  id: string;
  userId: string;
  projectId?: string | null;
  name: string;
  kind: ProjectAsset['kind'];
  mime: string;
  size: number;
  path: string;
  thumbPath?: string | null;
  width?: number | null;
  height?: number | null;
  pageCount?: number | null;
  excerpt: string;
  charCount: number;
  ocrUsed: boolean;
}): ProjectAsset {
  getDb()
    .prepare(
      `INSERT INTO assets
       (id, user_id, project_id, name, kind, mime, size, path, thumb_path, width, height,
        page_count, excerpt, char_count, ocr_used, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.userId,
      input.projectId ?? null,
      input.name,
      input.kind,
      input.mime,
      input.size,
      input.path,
      input.thumbPath ?? null,
      input.width ?? null,
      input.height ?? null,
      input.pageCount ?? null,
      input.excerpt,
      input.charCount,
      input.ocrUsed ? 1 : 0,
      nowIso(),
    );
  if (input.projectId) {
    getDb()
      .prepare(
        'INSERT OR IGNORE INTO project_assets (project_id, asset_id, created_at) VALUES (?, ?, ?)',
      )
      .run(input.projectId, input.id, nowIso());
  }
  return assetFromRow(getAssetRow(input.id)!);
}

export function deleteAsset(id: string, userId: string): boolean {
  const row = getAssetRow(id);
  if (!row || row.user_id !== userId) return false;
  try {
    fs.rmSync(row.path, { force: true });
    if (row.thumb_path) fs.rmSync(row.thumb_path, { force: true });
  } catch {
    // File cleanup is best effort; the database row is authoritative.
  }
  getDb().prepare('DELETE FROM assets WHERE id = ? AND user_id = ?').run(id, userId);
  return true;
}

export function listTemplates(userId: string): TemplateRecord[] {
  const rows = getDb()
    .prepare('SELECT * FROM templates WHERE user_id = ? ORDER BY created_at DESC')
    .all(userId) as unknown as {
    id: string;
    name: string;
    description: string;
    theme_json: string;
    builtin: number;
    created_at: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    theme: json<ThemeTokens>(row.theme_json, {} as ThemeTokens),
    builtin: row.builtin === 1,
    createdAt: row.created_at,
  }));
}

export function createTemplate(input: {
  userId: string;
  name: string;
  description: string;
  theme: ThemeTokens;
}): TemplateRecord {
  const id = newId('tpl');
  const createdAt = nowIso();
  getDb()
    .prepare(
      `INSERT INTO templates (id, user_id, name, description, theme_json, builtin, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(id, input.userId, input.name, input.description, JSON.stringify(input.theme), createdAt);
  return {
    id,
    name: input.name,
    description: input.description,
    theme: input.theme,
    builtin: false,
    createdAt,
  };
}

export function deleteTemplate(id: string, userId: string): boolean {
  const result = getDb()
    .prepare('DELETE FROM templates WHERE id = ? AND user_id = ? AND builtin = 0')
    .run(id, userId);
  return Number(result.changes) > 0;
}

export function getBrandKit(userId: string): BrandKit | null {
  const row = getDb().prepare('SELECT * FROM brand_kits WHERE user_id = ?').get(userId) as
    | {
        user_id: string;
        name: string;
        logo_asset_id: string | null;
        theme_json: string;
        footer: string;
        updated_at: string;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.user_id,
    name: row.name,
    logoAssetId: row.logo_asset_id,
    theme: json<ThemeTokens>(row.theme_json, {} as ThemeTokens),
    footer: row.footer,
    updatedAt: row.updated_at,
  };
}

export function saveBrandKit(input: {
  userId: string;
  name: string;
  logoAssetId: string | null;
  theme: ThemeTokens;
  footer: string;
}): BrandKit {
  const updatedAt = nowIso();
  getDb()
    .prepare(
      `INSERT INTO brand_kits (user_id, name, logo_asset_id, theme_json, footer, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         name = excluded.name,
         logo_asset_id = excluded.logo_asset_id,
         theme_json = excluded.theme_json,
         footer = excluded.footer,
         updated_at = excluded.updated_at`,
    )
    .run(
      input.userId,
      input.name,
      input.logoAssetId,
      JSON.stringify(input.theme),
      input.footer,
      updatedAt,
    );
  return getBrandKit(input.userId)!;
}

export function recordUsage(input: {
  userId: string;
  kind: string;
  units?: number;
  projectId?: string;
  meta?: Record<string, unknown>;
}): void {
  getDb()
    .prepare(
      `INSERT INTO usage_events (id, user_id, kind, units, project_id, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      newId('use'),
      input.userId,
      input.kind,
      input.units ?? 1,
      input.projectId ?? null,
      input.meta ? JSON.stringify(input.meta) : null,
      nowIso(),
    );
}

export function countUsage(userId: string, sinceIso: string): number {
  const row = getDb()
    .prepare(
      `SELECT COALESCE(SUM(units), 0) AS n FROM usage_events
       WHERE user_id = ? AND created_at >= ?`,
    )
    .get(userId, sinceIso) as { n: number };
  return Number(row.n);
}

export function countAiCalls(userId: string, sinceIso: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM usage_events
       WHERE user_id = ? AND created_at >= ? AND kind IN ('outline','slides','regen')`,
    )
    .get(userId, sinceIso) as { n: number };
  return Number(row.n);
}

export function recordExport(input: {
  userId: string;
  projectId: string;
  path: string;
  bytes: number;
}): void {
  getDb()
    .prepare(
      `INSERT INTO exports (id, user_id, project_id, path, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(newId('exp'), input.userId, input.projectId, input.path, input.bytes, nowIso());
}
