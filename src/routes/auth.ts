import { Router, type NextFunction, type Request, type Response } from 'express';
import { config } from '../config.js';
import { repository, toPublicUser } from '../db/repository.js';
import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  requireAuth,
  setSessionCookie,
  verifyPassword,
  type AuthenticatedRequest,
} from '../auth/auth.js';

export const authRouter = Router();

function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void,
) {
  return (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

authRouter.get('/me', (req: AuthenticatedRequest, res: Response) => {
  res.json({
    ok: true,
    authEnabled: config.auth.enabled,
    user: req.currentUser ?? null,
  });
});

authRouter.post(
  '/login',
  asyncHandler(async (req: Request, res: Response) => {
    if (!config.auth.enabled) {
      res.json({ ok: true, authEnabled: false, user: null });
      return;
    }

    const body = (req.body ?? {}) as { username?: string; password?: string };
    const username = (body.username ?? '').trim();
    const password = body.password ?? '';

    if (!username || !password) {
      res.status(400).json({ ok: false, error: 'Vui lòng nhập tên đăng nhập và mật khẩu.' });
      return;
    }

    const user = await repository.findUserByUsername(username);
    if (!user || !user.active || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ ok: false, error: 'Sai tên đăng nhập hoặc mật khẩu.' });
      return;
    }

    const publicUser = toPublicUser(user);
    const token = createSessionToken(publicUser);
    setSessionCookie(res, req, token);
    res.json({ ok: true, user: publicUser });
  }),
);

authRouter.post('/logout', (req: Request, res: Response) => {
  clearSessionCookie(res, req);
  res.json({ ok: true });
});

authRouter.post(
  '/change-password',
  requireAuth,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const user = req.currentUser;
    if (!user || user.id <= 0) {
      res.status(400).json({ ok: false, error: 'Tài khoản cục bộ không hỗ trợ đổi mật khẩu.' });
      return;
    }

    const body = (req.body ?? {}) as { currentPassword?: string; newPassword?: string };
    const currentPassword = body.currentPassword ?? '';
    const newPassword = body.newPassword ?? '';

    if (newPassword.length < 6) {
      res.status(400).json({ ok: false, error: 'Mật khẩu mới phải có ít nhất 6 ký tự.' });
      return;
    }

    const dbUser = await repository.findUserById(user.id);
    if (!dbUser || !verifyPassword(currentPassword, dbUser.passwordHash)) {
      res.status(400).json({ ok: false, error: 'Mật khẩu hiện tại không đúng.' });
      return;
    }

    await repository.updateUserPassword(user.id, hashPassword(newPassword));
    res.json({ ok: true });
  }),
);
