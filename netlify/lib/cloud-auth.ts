import type { NextFunction, Request, Response } from 'express';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from '../../server/config.js';
import { ApiError } from '../../server/http.js';
import type { UsageSummary, User } from '../../shared/types.js';
import {
  countAiCalls,
  countUsage,
  deleteExpiredSessions,
  deleteSession,
  findUserById,
  getDbSession,
  insertSession,
  touchSession,
} from './cloud-db.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

declare global {
  namespace Express {
    interface Request {
      user?: User;
      sessionTokenHash?: string;
    }
  }
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const derived = scryptSync(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    return expected.length === derived.length && timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function createSession(userId: string, res: Response, secure = false): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const createdAt = new Date().toISOString();
  const expires = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
  await insertSession(tokenHash, userId, createdAt, expires.toISOString());
  res.cookie(config.sessionCookie, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: config.sessionDays * 24 * 60 * 60 * 1000,
    path: '/',
  });
  return token;
}

export async function destroySession(req: Request, res: Response): Promise<void> {
  if (req.sessionTokenHash) await deleteSession(req.sessionTokenHash);
  res.clearCookie(config.sessionCookie, { path: '/' });
}

export async function readSession(req: Request): Promise<{ user: User; tokenHash: string } | null> {
  const raw = req.cookies?.[config.sessionCookie];
  if (!raw || typeof raw !== 'string') return null;
  const tokenHash = hashToken(raw);
  const row = await getDbSession(tokenHash);
  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    await deleteSession(tokenHash);
    return null;
  }
  await touchSession(tokenHash);
  const userRow = await findUserById(row.user_id);
  if (!userRow) return null;
  return {
    user: {
      id: userRow.id,
      email: userRow.email,
      name: userRow.name,
      role: userRow.role,
      createdAt: userRow.created_at,
    },
    tokenHash,
  };
}

export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  void readSession(req)
    .then((session) => {
      if (session) {
        req.user = session.user;
        req.sessionTokenHash = session.tokenHash;
      }
      next();
    })
    .catch(next);
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: { code: 'unauthorized', message: '请先登录后再继续。' } });
    return;
  }
  next();
}

export function isSecureRequest(req: Request): boolean {
  return req.secure || req.get('x-forwarded-proto') === 'https';
}

export async function usageForUser(userId: string): Promise<UsageSummary> {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const monthStart = new Date(dayStart.getFullYear(), dayStart.getMonth(), 1);
  const dailyUsed = await countUsage(userId, dayStart.toISOString());
  const monthlySlidesUsed = await countUsage(userId, monthStart.toISOString());
  const aiCalls = await countAiCalls(userId, monthStart.toISOString());
  const tomorrow = new Date(dayStart);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return {
    dailyUsed,
    dailyLimit: config.dailyAiLimit,
    monthlySlidesUsed,
    monthlySlideLimit: config.monthlySlideLimit,
    aiCalls,
    resetAt: tomorrow.toISOString(),
  };
}

export function validatePassword(password: string): string | null {
  if (password.length < 8) return '密码至少需要 8 个字符。';
  if (password.length > 128) return '密码过长。';
  if (!/[a-zA-Z]/.test(password) || !/\d/.test(password)) {
    return '密码需要同时包含字母和数字。';
  }
  return null;
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function validEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) && email.length <= 254;
}

export function canGenerate(
  usage: { dailyUsed: number; dailyLimit: number; monthlySlidesUsed: number; monthlySlideLimit: number },
  slides: number,
): void {
  if (usage.dailyUsed >= usage.dailyLimit) {
    throw new ApiError(
      429,
      'daily_quota_exceeded',
      `今日 AI 调用额度已用完（${usage.dailyUsed}/${usage.dailyLimit}）。额度将在次日重置。`,
    );
  }
  if (usage.monthlySlidesUsed + slides > usage.monthlySlideLimit) {
    throw new ApiError(
      429,
      'monthly_quota_exceeded',
      `本月可生成页数不足（已用 ${usage.monthlySlidesUsed}/${usage.monthlySlideLimit} 页）。`,
    );
  }
}

export async function cleanupExpiredSessions(): Promise<void> {
  await deleteExpiredSessions();
}
