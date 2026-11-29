import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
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
} from '../../shared/types.js';
import { getTheme } from '../../shared/themes.js';

const configuredConnectionString =
  process.env.DATABASE_URL ||
  process.env.SUPABASE_DB_URL ||
  process.env.NETLIFY_DB_URL ||
  '';
let pool: Pool | null = null;
let schemaPromise: Promise<void> | null = null;

function db(): Pool {
  if (!configuredConnectionString) {
    throw new Error('DATABASE_URL is not configured. Set the Supabase Session Pooler connection string.');
  }
  if (!pool) {
    pool = new Pool({
      connectionString: configuredConnectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
      ssl: configuredConnectionString.includes('supabase')
        ? { rejectUnauthorized: false }
        : undefined,
    });
  }
  return pool;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(prefix?: string): string {
  return `${prefix ? `${prefix}_` : ''}${randomUUID()}`;
}

async function q<T>(text: string, params: unknown[] = []): Promise<T[]> {
  const result = await db().query(text, params as never[]);
  return result.rows as unknown as T[];
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    created_at TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email))`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS projects (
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
  )`,
  `CREATE INDEX IF NOT EXISTS idx_projects_user_updated ON projects(user_id, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS generation_jobs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    progress_json TEXT,
    error TEXT,
    usage_recorded BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_generation_jobs_active
     ON generation_jobs(project_id, kind)
     WHERE status IN ('queued', 'running')`,
  `CREATE INDEX IF NOT EXISTS idx_generation_jobs_status ON generation_jobs(status, updated_at)`,
  `CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    blob_key TEXT NOT NULL,
    thumb_key TEXT,
    width INTEGER,
    height INTEGER,
    page_count INTEGER,
    excerpt TEXT NOT NULL DEFAULT '',
    char_count INTEGER NOT NULL DEFAULT 0,
    ocr_used BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS project_assets (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    PRIMARY KEY (project_id, asset_id)
  )`,
  `CREATE INDEX IF NOT EXISTS idx_project_assets_asset ON project_assets(asset_id)`,
  `CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    theme_json TEXT NOT NULL,
    builtin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_templates_user ON templates(user_id)`,
  `CREATE TABLE IF NOT EXISTS brand_kits (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    logo_asset_id TEXT,
    theme_json TEXT NOT NULL,
    footer TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS usage_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    units INTEGER NOT NULL DEFAULT 1,
    project_id TEXT,
    job_id TEXT,
    meta_json TEXT,
    created_at TEXT NOT NULL
  )`,
  `ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS job_id TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_job_id ON usage_events(job_id) WHERE job_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_usage_user_created ON usage_events(user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS exports (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    blob_key TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_exports_project ON exports(project_id, created_at DESC)`,
];

export function ensureSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      for (const statement of SCHEMA) {
        await q(statement);
      }
    })();
  }
  return schemaPromise;
}

function asJson<T>(value: string | null | undefined, fallback: T): T {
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

export interface AssetRow {
  id: string;
  user_id: string;
  name: string;
  kind: ProjectAsset['kind'];
  mime: string;
  size: number;
  blob_key: string;
  thumb_key: string | null;
  width: number | null;
  height: number | null;
  page_count: number | null;
  excerpt: string;
  char_count: number;
  ocr_used: boolean;
  created_at: string;
}

function publicUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export async function countUsers(): Promise<number> {
  const rows = await q<{ n: string }>('SELECT COUNT(*)::int AS n FROM users');
  return Number(rows[0]?.n ?? 0);
}

export async function findUserByEmail(email: string): Promise<UserRow | undefined> {
  const rows = await q<UserRow>('SELECT * FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1', [
    email.toLowerCase(),
  ]);
  return rows[0];
}

export async function findUserById(id: string): Promise<UserRow | undefined> {
  const rows = await q<UserRow>('SELECT * FROM users WHERE id = $1 LIMIT 1', [id]);
  return rows[0];
}

export async function createUser(input: {
  email: string;
  name: string;
  passwordHash: string;
  role: 'owner' | 'member';
}): Promise<UserRow> {
  const id = newId('usr');
  const createdAt = nowIso();
  const rows = await q<UserRow>(
    `INSERT INTO users (id, email, name, password_hash, role, created_at)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [id, input.email.toLowerCase(), input.name, input.passwordHash, input.role, createdAt],
  );
  return rows[0];
}

export async function updateUserPassword(userId: string, passwordHash: string): Promise<void> {
  await q('UPDATE users SET password_hash = $1 WHERE id = $2', [passwordHash, userId]);
}

export async function updateUserProfile(userId: string, name: string): Promise<void> {
  await q('UPDATE users SET name = $1 WHERE id = $2', [name, userId]);
}

export async function insertSession(
  tokenHash: string,
  userId: string,
  createdAt: string,
  expiresAt: string,
): Promise<void> {
  await q(
    `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
     VALUES ($1, $2, $3, $4, $3)`,
    [tokenHash, userId, createdAt, expiresAt],
  );
}

export async function getDbSession(
  tokenHash: string,
): Promise<{ token_hash: string; user_id: string; expires_at: string } | undefined> {
  const rows = await q<{ token_hash: string; user_id: string; expires_at: string }>(
    'SELECT token_hash, user_id, expires_at FROM sessions WHERE token_hash = $1 LIMIT 1',
    [tokenHash],
  );
  return rows[0];
}

export async function deleteSession(tokenHash: string): Promise<void> {
  await q('DELETE FROM sessions WHERE token_hash = $1', [tokenHash]);
}

export async function touchSession(tokenHash: string): Promise<void> {
  await q('UPDATE sessions SET last_seen_at = $1 WHERE token_hash = $2', [nowIso(), tokenHash]);
}

export async function deleteExpiredSessions(): Promise<void> {
  await q('DELETE FROM sessions WHERE expires_at < $1', [nowIso()]);
}

export function userPublic(row: UserRow): User {
  return publicUser(row);
}

function assetFromRow(row: AssetRow): ProjectAsset {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    mime: row.mime,
    size: Number(row.size),
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    pageCount: row.page_count ?? undefined,
    excerpt: row.excerpt,
    charCount: Number(row.char_count),
    ocrUsed: Boolean(row.ocr_used),
    createdAt: row.created_at,
  };
}

export function publicAsset(row: AssetRow): ProjectAsset {
  return assetFromRow(row);
}

export async function getAssetRow(id: string): Promise<AssetRow | undefined> {
  const rows = await q<AssetRow>('SELECT * FROM assets WHERE id = $1 LIMIT 1', [id]);
  return rows[0];
}

export async function listAssetsForProject(projectId: string): Promise<ProjectAsset[]> {
  const rows = await q<AssetRow>(
    `SELECT a.* FROM assets a
     JOIN project_assets pa ON pa.asset_id = a.id
     WHERE pa.project_id = $1 ORDER BY pa.created_at ASC`,
    [projectId],
  );
  return rows.map(assetFromRow);
}

export async function listUserAssets(userId: string, limit = 200): Promise<ProjectAsset[]> {
  const rows = await q<AssetRow>(
    'SELECT * FROM assets WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
    [userId, limit],
  );
  return rows.map(assetFromRow);
}

function withAssets(row: ProjectRow, assets: ProjectAsset[]): Project {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    config: asJson<DeckConfig>(row.config_json, {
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
    theme: asJson<ThemeTokens | null>(row.theme_json, null) ?? getTheme(row.theme_id),
    outline: asJson<DeckOutline | null>(row.outline_json, null),
    slides: asJson<DeckSlide[]>(row.slides_json, []),
    assets,
    warnings: asJson<ValidationIssue[]>(row.warnings_json, []),
    error: row.error,
    progress: asJson<Project['progress']>(row.progress_json, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    exportedAt: row.exported_at,
    thumbnail: null,
  };
}

export async function getProject(id: string, userId: string): Promise<Project | undefined> {
  const rows = await q<ProjectRow>('SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1', [
    id,
    userId,
  ]);
  if (!rows[0]) return undefined;
  const assets = await listAssetsForProject(id);
  return withAssets(rows[0], assets);
}

export async function getProjectRow(id: string, userId: string): Promise<ProjectRow | undefined> {
  const rows = await q<ProjectRow>('SELECT * FROM projects WHERE id = $1 AND user_id = $2 LIMIT 1', [
    id,
    userId,
  ]);
  return rows[0];
}

export async function listProjects(userId: string): Promise<ProjectSummary[]> {
  const rows = await q<ProjectRow>(
    'SELECT * FROM projects WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 200',
    [userId],
  );
  return rows.map((row) => {
    const slides = asJson<DeckSlide[]>(row.slides_json, []);
    const cfg = asJson<DeckConfig>(row.config_json, {} as DeckConfig);
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      themeId: row.theme_id,
      theme: asJson<ThemeTokens | null>(row.theme_json, null) ?? getTheme(row.theme_id),
      slideCount: slides.length,
      language: cfg.language || 'zh',
      scene: cfg.scene || 'general',
      updatedAt: row.updated_at,
      createdAt: row.created_at,
      exportedAt: row.exported_at,
      thumbnail: null,
    };
  });
}

export async function insertProject(input: {
  id: string;
  userId: string;
  title: string;
  prompt: string;
  config: DeckConfig;
  themeId: string;
  theme?: ThemeTokens;
}): Promise<Project> {
  const time = nowIso();
  await q(
    `INSERT INTO projects
     (id, user_id, title, prompt, config_json, status, theme_id, theme_json, outline_json,
      slides_json, warnings_json, error, progress_json, created_at, updated_at, exported_at)
     VALUES ($1, $2, $3, $4, $5, 'draft', $6, $7, NULL, '[]', '[]', NULL, NULL, $8, $8, NULL)`,
    [
      input.id,
      input.userId,
      input.title,
      input.prompt,
      JSON.stringify(input.config),
      input.themeId,
      JSON.stringify(input.theme ?? getTheme(input.themeId)),
      time,
    ],
  );
  return (await getProject(input.id, input.userId))!;
}

export async function updateProject(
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
): Promise<Project | undefined> {
  const current = await getProjectRow(id, userId);
  if (!current) return undefined;
  const fields: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    fields.push(`${column} = $${values.length + 1}`);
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
  await q(`UPDATE projects SET ${fields.join(', ')} WHERE id = $${values.length - 1} AND user_id = $${values.length}`, values);
  return getProject(id, userId);
}

export async function deleteProject(id: string, userId: string): Promise<boolean> {
  const rows = await q<{ id: string }>(
    'DELETE FROM projects WHERE id = $1 AND user_id = $2 RETURNING id',
    [id, userId],
  );
  return rows.length > 0;
}

export interface GenerationJob {
  id: string;
  projectId: string;
  userId: string;
  kind: 'outline' | 'slides';
  status: 'queued' | 'running' | 'done' | 'error';
  progress: Project['progress'];
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

interface GenerationJobRow {
  id: string;
  project_id: string;
  user_id: string;
  kind: 'outline' | 'slides';
  status: 'queued' | 'running' | 'done' | 'error';
  progress_json: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

function jobFromRow(row: GenerationJobRow): GenerationJob {
  return {
    id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    kind: row.kind,
    status: row.status,
    progress: asJson<Project['progress']>(row.progress_json, null),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function getActiveJob(
  projectId: string,
  kind: 'outline' | 'slides',
): Promise<GenerationJob | null> {
  const rows = await q<GenerationJobRow>(
    `SELECT * FROM generation_jobs
     WHERE project_id = $1 AND kind = $2 AND status IN ('queued', 'running')
     ORDER BY created_at DESC LIMIT 1`,
    [projectId, kind],
  );
  return rows[0] ? jobFromRow(rows[0]) : null;
}

export async function getJob(id: string): Promise<GenerationJob | undefined> {
  const rows = await q<GenerationJobRow>('SELECT * FROM generation_jobs WHERE id = $1 LIMIT 1', [id]);
  return rows[0] ? jobFromRow(rows[0]) : undefined;
}

export async function createGenerationJob(input: {
  projectId: string;
  userId: string;
  kind: 'outline' | 'slides';
}): Promise<{ job: GenerationJob; created: boolean }> {
  const existing = await getActiveJob(input.projectId, input.kind);
  if (existing) return { job: existing, created: false };
  const time = nowIso();
  try {
    const rows = await q<GenerationJobRow>(
      `INSERT INTO generation_jobs
       (id, project_id, user_id, kind, status, progress_json, error, created_at, updated_at)
       VALUES ($1, $2, $3, $4, 'queued', $5, NULL, $6, $6)
       RETURNING *`,
      [
        newId('job'),
        input.projectId,
        input.userId,
        input.kind,
        JSON.stringify({ stage: 'queued', completed: 0, total: 1, message: '任务已排队' }),
        time,
      ],
    );
    return { job: jobFromRow(rows[0]), created: true };
  } catch (error) {
    if ((error as { code?: string }).code === '23505') {
      const active = await getActiveJob(input.projectId, input.kind);
      if (active) return { job: active, created: false };
    }
    throw error;
  }
}

export async function updateGenerationJob(
  id: string,
  patch: {
    status?: GenerationJob['status'];
    progress?: Project['progress'];
    error?: string | null;
    usageRecorded?: boolean;
  },
): Promise<void> {
  const fields: string[] = [];
  const values: unknown[] = [];
  const set = (column: string, value: unknown) => {
    fields.push(`${column} = $${values.length + 1}`);
    values.push(value);
  };
  if (patch.status !== undefined) set('status', patch.status);
  if (patch.progress !== undefined) set('progress_json', patch.progress ? JSON.stringify(patch.progress) : null);
  if (patch.error !== undefined) set('error', patch.error);
  if (patch.usageRecorded !== undefined) set('usage_recorded', patch.usageRecorded);
  set('updated_at', nowIso());
  if (patch.status === 'running') set('started_at', nowIso());
  if (patch.status === 'done' || patch.status === 'error') set('finished_at', nowIso());
  values.push(id);
  await q(`UPDATE generation_jobs SET ${fields.join(', ')} WHERE id = $${values.length}`, values);
}

export async function listInterruptedJobs(): Promise<GenerationJob[]> {
  const rows = await q<GenerationJobRow>(
    `SELECT * FROM generation_jobs
     WHERE status IN ('queued', 'running')
     ORDER BY created_at ASC`,
  );
  return rows.map(jobFromRow);
}

export async function failInterruptedJobs(): Promise<number> {
  const rows = await q<{ id: string }>(
    `UPDATE generation_jobs
     SET status = 'error', error = '服务重启，任务中断，请重试。', progress_json = NULL, updated_at = $1
     WHERE status IN ('queued', 'running') RETURNING id`,
    [nowIso()],
  );
  return rows.length;
}

export async function listInterruptedProjects(
  limit = 1000,
): Promise<{ id: string; user_id: string; status: string }[]> {
  return q<{ id: string; user_id: string; status: string }>(
    `SELECT id, user_id, status FROM projects
     WHERE status IN ('generating', 'outlining')
     ORDER BY updated_at ASC LIMIT $1`,
    [limit],
  );
}

export async function failStaleOutlines(): Promise<number> {
  const time = nowIso();
  await q(
    `UPDATE generation_jobs
     SET status = 'error', error = '服务重启，大纲生成中断，请重试。',
         progress_json = NULL, updated_at = $1
     WHERE kind = 'outline' AND status IN ('queued', 'running')`,
    [time],
  );
  const rows = await q<{ id: string }>(
    `UPDATE projects
     SET status = 'draft', error = '服务重启，大纲生成中断，请重新生成。',
         progress_json = NULL, updated_at = $1
     WHERE status = 'outlining' RETURNING id`,
    [time],
  );
  return rows.length;
}

export async function attachAssetsToProject(
  userId: string,
  projectId: string,
  assetIds: string[],
): Promise<void> {
  for (const assetId of assetIds) {
    await q(
      `INSERT INTO project_assets (project_id, asset_id, created_at)
       SELECT $1, id, $2 FROM assets WHERE id = $3 AND user_id = $4
       ON CONFLICT DO NOTHING`,
      [projectId, nowIso(), assetId, userId],
    );
  }
}

export async function insertAsset(input: {
  id: string;
  userId: string;
  projectId?: string | null;
  name: string;
  kind: ProjectAsset['kind'];
  mime: string;
  size: number;
  blobKey: string;
  thumbKey?: string | null;
  width?: number | null;
  height?: number | null;
  pageCount?: number | null;
  excerpt: string;
  charCount: number;
  ocrUsed: boolean;
}): Promise<ProjectAsset> {
  const rows = await q<AssetRow>(
    `INSERT INTO assets
     (id, user_id, name, kind, mime, size, blob_key, thumb_key, width, height,
      page_count, excerpt, char_count, ocr_used, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      input.id,
      input.userId,
      input.name,
      input.kind,
      input.mime,
      input.size,
      input.blobKey,
      input.thumbKey ?? null,
      input.width ?? null,
      input.height ?? null,
      input.pageCount ?? null,
      input.excerpt,
      input.charCount,
      input.ocrUsed,
      nowIso(),
    ],
  );
  if (input.projectId) {
    await q(
      'INSERT INTO project_assets (project_id, asset_id, created_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [input.projectId, input.id, nowIso()],
    );
  }
  return assetFromRow(rows[0]);
}

export async function deleteAsset(id: string, userId: string): Promise<boolean> {
  const rows = await q<AssetRow>(
    'DELETE FROM assets WHERE id = $1 AND user_id = $2 RETURNING *',
    [id, userId],
  );
  return rows.length > 0;
}

export async function listTemplates(userId: string): Promise<TemplateRecord[]> {
  const rows = await q<{
    id: string;
    name: string;
    description: string;
    theme_json: string;
    builtin: boolean;
    created_at: string;
  }>('SELECT * FROM templates WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    theme: asJson<ThemeTokens>(row.theme_json, {} as ThemeTokens),
    builtin: Boolean(row.builtin),
    createdAt: row.created_at,
  }));
}

export async function createTemplate(input: {
  userId: string;
  name: string;
  description: string;
  theme: ThemeTokens;
}): Promise<TemplateRecord> {
  const id = newId('tpl');
  const createdAt = nowIso();
  await q(
    `INSERT INTO templates (id, user_id, name, description, theme_json, builtin, created_at)
     VALUES ($1, $2, $3, $4, $5, FALSE, $6)`,
    [id, input.userId, input.name, input.description, JSON.stringify(input.theme), createdAt],
  );
  return {
    id,
    name: input.name,
    description: input.description,
    theme: input.theme,
    builtin: false,
    createdAt,
  };
}

export async function deleteTemplate(id: string, userId: string): Promise<boolean> {
  const rows = await q<{ id: string }>(
    'DELETE FROM templates WHERE id = $1 AND user_id = $2 AND builtin = FALSE RETURNING id',
    [id, userId],
  );
  return rows.length > 0;
}

export async function getBrandKit(userId: string): Promise<BrandKit | null> {
  const rows = await q<{
    user_id: string;
    name: string;
    logo_asset_id: string | null;
    theme_json: string;
    footer: string;
    updated_at: string;
  }>('SELECT * FROM brand_kits WHERE user_id = $1 LIMIT 1', [userId]);
  if (!rows[0]) return null;
  const row = rows[0];
  return {
    id: row.user_id,
    name: row.name,
    logoAssetId: row.logo_asset_id,
    theme: asJson<ThemeTokens>(row.theme_json, {} as ThemeTokens),
    footer: row.footer,
    updatedAt: row.updated_at,
  };
}

export async function saveBrandKit(input: {
  userId: string;
  name: string;
  logoAssetId: string | null;
  theme: ThemeTokens;
  footer: string;
}): Promise<BrandKit> {
  const updatedAt = nowIso();
  await q(
    `INSERT INTO brand_kits (user_id, name, logo_asset_id, theme_json, footer, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id) DO UPDATE SET
       name = EXCLUDED.name,
       logo_asset_id = EXCLUDED.logo_asset_id,
       theme_json = EXCLUDED.theme_json,
       footer = EXCLUDED.footer,
       updated_at = EXCLUDED.updated_at`,
    [input.userId, input.name, input.logoAssetId, JSON.stringify(input.theme), input.footer, updatedAt],
  );
  return (await getBrandKit(input.userId))!;
}

export async function recordUsage(input: {
  userId: string;
  kind: string;
  units?: number;
  projectId?: string;
  jobId?: string;
  meta?: Record<string, unknown>;
}): Promise<void> {
  await q(
    `INSERT INTO usage_events (id, user_id, kind, units, project_id, job_id, meta_json, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT DO NOTHING`,
    [
      newId('use'),
      input.userId,
      input.kind,
      input.units ?? 1,
      input.projectId ?? null,
      input.jobId ?? null,
      input.meta ? JSON.stringify(input.meta) : null,
      nowIso(),
    ],
  );
}

export async function countUsage(userId: string, sinceIso: string): Promise<number> {
  const rows = await q<{ n: string }>(
    'SELECT COALESCE(SUM(units), 0)::int AS n FROM usage_events WHERE user_id = $1 AND created_at >= $2',
    [userId, sinceIso],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function countAiCalls(userId: string, sinceIso: string): Promise<number> {
  const rows = await q<{ n: string }>(
    `SELECT COUNT(*)::int AS n FROM usage_events
     WHERE user_id = $1 AND created_at >= $2 AND kind IN ('outline','slides','regen')`,
    [userId, sinceIso],
  );
  return Number(rows[0]?.n ?? 0);
}

export async function recordExport(input: {
  userId: string;
  projectId: string;
  blobKey: string;
  bytes: number;
}): Promise<void> {
  await q(
    `INSERT INTO exports (id, user_id, project_id, blob_key, bytes, created_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [newId('exp'), input.userId, input.projectId, input.blobKey, input.bytes, nowIso()],
  );
}
