import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';

// Netlify bundles functions as CommonJS; import.meta.url is empty there.
// process.cwd() is the project root for local `tsx server/index.ts` and a
// safe writable/read-only base inside the function runtime.
const projectRoot = process.env.PROJECT_ROOT || process.cwd();
const isNetlify = Boolean(
  process.env.NETLIFY === 'true' ||
  process.env.NETLIFY_DB_URL ||
  process.env.NETLIFY_DATABASE_URL ||
  process.env.AWS_LAMBDA_FUNCTION_NAME,
);

dotenv.config({ path: path.join(projectRoot, '.env.local'), quiet: true });
dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });

function intEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// Netlify functions have an ephemeral /tmp, not a persistent disk. The cloud
// backend uses Netlify Blobs for files and Netlify DB for metadata, so only
// temporary render artifacts belong here.
const dataDir = isNetlify
  ? path.join(os.tmpdir(), 'ai-ppt-studio')
  : path.resolve(projectRoot, process.env.DATA_DIR || 'data');
const uploadDir = isNetlify
  ? path.join(os.tmpdir(), 'ai-ppt-studio', 'uploads')
  : path.resolve(projectRoot, process.env.UPLOAD_DIR || 'uploads');
for (const dir of [dataDir, uploadDir]) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // The serverless runtime should always permit /tmp; if not, storage
    // operations will fail with a clear error rather than crashing boot.
  }
}

const sessionSecret = process.env.SESSION_SECRET || '';
if (sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must be set to at least 32 characters in .env.local');
}

const deepseekApiKey = process.env.DEEPSEEK_API_KEY || '';
let version = '0.1.0';
try {
  const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as {
    version?: string;
  };
  if (packageJson.version) version = packageJson.version;
} catch {
  // Netlify function bundles do not necessarily include package.json.
}

export const config = {
  projectRoot,
  version,
  env: process.env.NODE_ENV || (isNetlify ? 'production' : 'development'),
  isProduction: process.env.NODE_ENV === 'production' || isNetlify,
  isNetlify,
  host: process.env.HOST || '0.0.0.0',
  port: intEnv('PORT', 4310),
  appOrigin:
    process.env.APP_ORIGIN ||
    process.env.URL ||
    `http://localhost:${intEnv('PORT', 4310)}`,
  dataDir,
  uploadDir,
  dbPath: path.join(dataDir, 'ai-ppt-studio.db'),
  distDir: path.join(projectRoot, 'dist'),
  sessionSecret,
  sessionDays: intEnv('SESSION_DAYS', 30),
  sessionCookie: 'ai_ppt_session',
  deepseekApiKey,
  deepseekBaseUrl: (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, ''),
  deepseekModel: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  aiConfigured: deepseekApiKey.length > 10,
  allowRegistration: process.env.ALLOW_REGISTRATION !== 'false',
  signupCode: process.env.SIGNUP_CODE || '',
  dailyAiLimit: intEnv('DAILY_AI_LIMIT', 40),
  monthlySlideLimit: intEnv('MONTHLY_SLIDE_LIMIT', 240),
  maxUploadBytes: intEnv('MAX_UPLOAD_MB', isNetlify ? 5 : 25) * 1024 * 1024,
  trustProxy: process.env.TRUST_PROXY !== '0',
  ocrEnabled: isNetlify ? false : process.env.OCR_ENABLED !== 'false',
  maxReferenceChars: intEnv('MAX_REFERENCE_CHARS', 90000),
  aiTimeoutMs: intEnv('AI_TIMEOUT_MS', isNetlify ? 50000 : 150000),
  logLevel: process.env.LOG_LEVEL || 'info',
} as const;

export type AppConfig = typeof config;
