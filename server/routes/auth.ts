import { Router } from 'express';
import { config } from '../config.js';
import {
  countUsers,
  createUser,
  findUserByEmail,
  updateUserPassword,
  updateUserProfile,
} from '../db.js';
import {
  createSession,
  destroySession,
  hashPassword,
  isSecureRequest,
  normalizeEmail,
  requireAuth,
  usageForUser,
  validEmail,
  validatePassword,
  verifyPassword,
} from '../auth.js';
import { ApiError, asString, rateLimit, sameOriginOnly } from '../http.js';

export const authRouter = Router();

authRouter.get('/status', (req, res) => {
  const setupRequired = countUsers() === 0;
  if (!req.user) {
    res.json({
      authenticated: false,
      setupRequired,
      registrationOpen: setupRequired || config.allowRegistration,
      aiConfigured: config.aiConfigured,
    });
    return;
  }
  res.json({
    authenticated: true,
    setupRequired,
    registrationOpen: setupRequired || config.allowRegistration,
    user: req.user,
    usage: usageForUser(req.user.id),
    aiConfigured: config.aiConfigured,
  });
});

authRouter.post(
  '/register',
  sameOriginOnly,
  rateLimit({ key: 'register', windowMs: 60 * 60 * 1000, max: 8 }),
  (req, res) => {
    const setupRequired = countUsers() === 0;
    if (!setupRequired) {
      if (!config.allowRegistration) {
        throw new ApiError(403, 'registration_closed', '公开注册已关闭。请联系管理员创建账户。');
      }
      if (config.signupCode && asString(req.body?.code, 120) !== config.signupCode) {
        throw new ApiError(403, 'invalid_invite', '邀请码不正确。');
      }
    }
    const name = asString(req.body?.name, 80);
    const email = normalizeEmail(asString(req.body?.email, 254));
    const password = asString(req.body?.password, 200);
    if (name.length < 1) throw new ApiError(400, 'invalid_name', '请输入你的姓名。');
    if (!validEmail(email)) throw new ApiError(400, 'invalid_email', '请输入有效的邮箱地址。');
    if (findUserByEmail(email)) throw new ApiError(409, 'email_exists', '这个邮箱已经注册。');
    const passwordError = validatePassword(password);
    if (passwordError) throw new ApiError(400, 'weak_password', passwordError);

    const user = createUser({
      email,
      name,
      passwordHash: hashPassword(password),
      role: setupRequired ? 'owner' : 'member',
    });
    createSession(user.id, res, isSecureRequest(req));
    res.status(201).json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.created_at,
      },
      usage: usageForUser(user.id),
    });
  },
);

authRouter.post(
  '/login',
  sameOriginOnly,
  rateLimit({ key: 'login', windowMs: 15 * 60 * 1000, max: 20 }),
  (req, res) => {
    const email = normalizeEmail(asString(req.body?.email, 254));
    const password = asString(req.body?.password, 200);
    if (!email || !password) throw new ApiError(400, 'invalid_credentials', '请输入邮箱和密码。');
    const user = findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw new ApiError(401, 'invalid_credentials', '邮箱或密码不正确。');
    }
    createSession(user.id, res, isSecureRequest(req));
    res.json({
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        createdAt: user.created_at,
      },
      usage: usageForUser(user.id),
    });
  },
);

authRouter.post('/logout', sameOriginOnly, (req, res) => {
  destroySession(req, res);
  res.json({ ok: true });
});

authRouter.get('/usage', requireAuth, (req, res) => {
  res.json(usageForUser(req.user!.id));
});

authRouter.patch('/profile', requireAuth, sameOriginOnly, (req, res) => {
  const name = asString(req.body?.name, 80);
  if (name.length < 1) throw new ApiError(400, 'invalid_name', '姓名不能为空。');
  updateUserProfile(req.user!.id, name);
  res.json({ ok: true, name });
});

authRouter.post('/password', requireAuth, sameOriginOnly, (req, res) => {
  const current = asString(req.body?.currentPassword, 200);
  const next = asString(req.body?.newPassword, 200);
  const user = findUserByEmail(req.user!.email);
  if (!user || !verifyPassword(current, user.password_hash)) {
    throw new ApiError(400, 'invalid_password', '当前密码不正确。');
  }
  const error = validatePassword(next);
  if (error) throw new ApiError(400, 'weak_password', error);
  updateUserPassword(user.id, hashPassword(next));
  res.json({ ok: true });
});
