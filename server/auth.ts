import type { NextFunction, Request, Response } from 'express';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';
import {
  countAiCalls,
  countUsage,
  findUserById,
  getDb,
  nowIso,
} from './db.js';
import type { UsageSummary, User } from '../shared/types.js';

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

export function createSession(userId: string, res: Response, secure = false): string {
  const token = randomBytes(32).toString('base64url');
  const tokenHash = hashToken(token);
  const createdAt = nowIso();
  const expires = new Date(Date.now() + config.sessionDays * 24 * 60 * 60 * 1000);
  getDb()
    .prepare(
      `INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(tokenHash, userId, createdAt, expires.toISOString(), createdAt);
  res.cookie(config.sessionCookie, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: config.sessionDays * 24 * 60 * 60 * 1000,
    path: '/',
  });
  return token;
}

export function destroySession(req: Request, res: Response): void {
  if (req.sessionTokenHash) {
    getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.sessionTokenHash);
  }
  res.clearCookie(config.sessionCookie, { path: '/' });
}

export function readSession(req: Request): { user: User; tokenHash: string } | null {
  const raw = req.cookies?.[config.sessionCookie];
  if (!raw || typeof raw !== 'string') return null;
  const tokenHash = hashToken(raw);
  const row = getDb()
    .prepare(
      `SELECT s.token_hash, s.expires_at, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(tokenHash) as
    | {
        token_hash: string;
        expires_at: string;
        id: string;
        email: string;
        name: string;
        role: 'owner' | 'member';
        created_at: string;
        password_hash: string;
      }
    | undefined;
  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    getDb().prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  getDb().prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(nowIso(), tokenHash);
  return {
    user: {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      createdAt: row.created_at,
    },
    tokenHash,
  };
}

export function attachUser(req: Request, _res: Response, next: NextFunction): void {
  const session = readSession(req);
  if (session) {
    req.user = session.user;
    req.sessionTokenHash = session.tokenHash;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: { code: 'unauthorized', message: '请先登录后再继续。' } });
    return;
  }
  next();
}

export function cleanupExpiredSessions(): void {
  getDb().prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
}

export function usageForUser(userId: string): UsageSummary {
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const monthStart = new Date(dayStart.getFullYear(), dayStart.getMonth(), 1);
  const dailyUsed = countUsage(userId, dayStart.toISOString());
  const monthlySlidesUsed = countUsage(userId, monthStart.toISOString());
  const aiCalls = countAiCalls(userId, monthStart.toISOString());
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

export function userFromId(id: string): User | null {
  const row = findUserById(id);
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    createdAt: row.created_at,
  };
}

export function isSecureRequest(req: Request): boolean {
  return req.secure || req.get('x-forwarded-proto') === 'https';
}
