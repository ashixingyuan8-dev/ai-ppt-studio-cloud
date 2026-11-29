import type { NextFunction, Request, Response } from 'express';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) return;
  if (error instanceof ApiError) {
    res.status(error.status).json({
      error: { code: error.code, message: error.message, details: error.details },
    });
    return;
  }
  if (error instanceof Error && error.message.includes('UNIQUE constraint failed: users.email')) {
    res.status(409).json({ error: { code: 'email_exists', message: '这个邮箱已经注册。' } });
    return;
  }
  if (
    error instanceof Error &&
    (error.message.includes('duplicate key value violates unique constraint') ||
      (error as Error & { code?: string }).code === '23505')
  ) {
    res.status(409).json({ error: { code: 'email_exists', message: '这个邮箱已经注册。' } });
    return;
  }
  if (error instanceof Error && error.name === 'MulterError') {
    res.status(400).json({ error: { code: 'upload_error', message: error.message } });
    return;
  }
  console.error('[unhandled]', error);
  res.status(500).json({
    error: {
      code: 'internal_error',
      message: '服务器处理请求时出错。请稍后重试；如果问题持续，请查看服务日志。',
    },
  });
}

export function notFound(_req: Request, res: Response): void {
  res.status(404).json({ error: { code: 'not_found', message: '请求的资源不存在。' } });
}

export function asString(value: unknown, max = 5000): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function routeParam(req: Request, name: string): string {
  const value: unknown = req.params[name];
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0] : '';
  return typeof value === 'string' ? value : '';
}

export function assertString(value: unknown, name: string, max = 5000): string {
  const text = asString(value, max);
  if (!text) throw new ApiError(400, 'invalid_input', `${name} 不能为空。`);
  return text;
}

interface RateBucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, RateBucket>();

export function rateLimit(options: { key: string; windowMs: number; max: number }) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const identity = req.user?.id || req.ip || req.socket.remoteAddress || 'unknown';
    const bucketKey = `${options.key}:${identity}`;
    const now = Date.now();
    const bucket = buckets.get(bucketKey);
    if (!bucket || bucket.resetAt <= now) {
      buckets.set(bucketKey, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }
    bucket.count += 1;
    if (bucket.count > options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: {
          code: 'rate_limited',
          message: `操作过于频繁，请在 ${retryAfter} 秒后重试。`,
        },
      });
      return;
    }
    next();
  };
}

export function sameOriginOnly(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get('origin');
  if (!origin) {
    next();
    return;
  }
  try {
    const originHost = new URL(origin).host;
    const requestHost = req.get('host');
    const devHosts = new Set(['localhost:5173', '127.0.0.1:5173']);
    if (!requestHost || (originHost !== requestHost && !devHosts.has(originHost))) {
      res.status(403).json({
        error: { code: 'origin_rejected', message: '请求来源校验失败。请刷新页面后重试。' },
      });
      return;
    }
  } catch {
    res.status(403).json({ error: { code: 'origin_rejected', message: '无效的请求来源。' } });
    return;
  }
  next();
}
