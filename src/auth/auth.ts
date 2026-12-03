import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { repository, toPublicUser } from '../db/repository.js';
import type { PublicUser } from '../types.js';

export const SESSION_COOKIE_NAME = 'ptv_airoc_session';

export interface AuthenticatedRequest extends Request {
  currentUser?: PublicUser;
}

let cachedSecret: string | null = null;

export function getSessionSecret(useEphemeral = false): string {
  if (config.auth.sessionSecret.length >= 16) {
    return config.auth.sessionSecret;
  }
  if (cachedSecret) {
    return cachedSecret;
  }
  if (!useEphemeral && !config.isServerless) {
    const secretFile = path.join(config.dataDir, '.session_secret');
    try {
      if (fs.existsSync(secretFile)) {
        const existing = fs.readFileSync(secretFile, 'utf8').trim();
        if (existing.length >= 32) {
          cachedSecret = existing;
          return existing;
        }
      }
      if (!fs.existsSync(config.dataDir)) {
        fs.mkdirSync(config.dataDir, { recursive: true });
      }
      const generated = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(secretFile, generated, 'utf8');
      cachedSecret = generated;
      return generated;
    } catch {
      // fall through to ephemeral
    }
  }
  cachedSecret = crypto.randomBytes(32).toString('hex');
  return cachedSecret;
}

export async function ensureSessionSecret(): Promise<string> {
  if (config.auth.sessionSecret.length >= 16) {
    cachedSecret = config.auth.sessionSecret;
    return cachedSecret;
  }
  if (cachedSecret) {
    return cachedSecret;
  }
  try {
    const stored = await repository.getKv<{ secret?: string }>('session_secret');
    if (stored?.secret && stored.secret.length >= 32) {
      cachedSecret = stored.secret;
      return stored.secret;
    }
    const generated = getSessionSecret(config.isServerless);
    await repository.setKv('session_secret', { secret: generated });
    cachedSecret = generated;
    return generated;
  } catch {
    return getSessionSecret(true);
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, salt, expectedHex] = parts;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = crypto.scryptSync(password, salt, 64);
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

interface SessionPayload {
  uid: number;
  u: string;
  name: string;
  role: 'admin' | 'reviewer';
  exp: number;
}

export function createSessionToken(user: PublicUser): string {
  const ttlMs = Math.max(1, config.auth.sessionTtlHours) * 3600 * 1000;
  const payload: SessionPayload = {
    uid: user.id,
    u: user.username,
    name: user.displayName,
    role: user.role,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined): SessionPayload | null {
  if (!token) return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;

  const encoded = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed || typeof parsed.uid !== 'number' || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp < Date.now()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookies(req: Request): Record<string, string> {
  const raw = req.header('cookie') ?? '';
  const map: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    try {
      map[key] = decodeURIComponent(val);
    } catch {
      map[key] = val;
    }
  }
  return map;
}

function isHttpsRequest(req: Request): boolean {
  const proto = (req.header('x-forwarded-proto') ?? '').toLowerCase();
  return req.secure || proto.includes('https');
}

export function setSessionCookie(res: Response, req: Request, token: string): void {
  const maxAgeSec = Math.max(3600, config.auth.sessionTtlHours * 3600);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`,
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: Response, req: Request): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

export async function ensureDefaultAdminUser(): Promise<void> {
  if ((await repository.countUsers()) > 0) {
    return;
  }
  const username = config.auth.adminUsername || 'admin';
  const password = config.auth.adminPassword || 'pythaverse2026';
  const displayName = config.auth.adminDisplayName || 'Admin Pythaverse';
  await repository.createUser({
    username,
    displayName,
    role: 'admin',
    passwordHash: hashPassword(password),
  });
  console.log(`[Auth] Created default admin user "${username}".`);
  if (password === 'pythaverse2026') {
    console.warn('[Auth] WARNING: Using default admin password "pythaverse2026". Please change it after login!');
  }
}

const LOCAL_FALLBACK_ADMIN: PublicUser = {
  id: 0,
  username: 'local',
  displayName: 'Admin Pythaverse',
  role: 'admin',
  active: true,
  createdAt: new Date(0).toISOString(),
};

export function attachCurrentUser(req: AuthenticatedRequest, _res: Response, next: NextFunction): void {
  if (!config.auth.enabled) {
    req.currentUser = LOCAL_FALLBACK_ADMIN;
    next();
    return;
  }

  const cookies = parseCookies(req);
  const payload = verifySessionToken(cookies[SESSION_COOKIE_NAME]);
  if (!payload) {
    next();
    return;
  }

  void repository
    .findUserById(payload.uid)
    .then((dbUser) => {
      if (dbUser && dbUser.active) {
        req.currentUser = toPublicUser(dbUser);
      }
      next();
    })
    .catch((err) => next(err));
}

export function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!config.auth.enabled) {
    req.currentUser = LOCAL_FALLBACK_ADMIN;
    next();
    return;
  }
  if (!req.currentUser) {
    res.status(401).json({ ok: false, error: 'Vui lòng đăng nhập để sử dụng Dashboard.' });
    return;
  }
  next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!config.auth.enabled) {
    next();
    return;
  }
  if (!req.currentUser || req.currentUser.role !== 'admin') {
    res.status(403).json({ ok: false, error: 'Chỉ quản trị viên (Admin) mới có quyền thực hiện thao tác này.' });
    return;
  }
  next();
}

export function requireAuthOrBridgeKey(req: AuthenticatedRequest, res: Response, next: NextFunction): void {
  if (!config.auth.enabled) {
    req.currentUser = LOCAL_FALLBACK_ADMIN;
    next();
    return;
  }
  if (req.currentUser) {
    next();
    return;
  }
  const bridgeKey = (req.header('x-bridge-key') ?? '').trim();
  if (config.bridgeApiKey && bridgeKey === config.bridgeApiKey) {
    next();
    return;
  }
  res.status(401).json({ ok: false, error: 'Cần đăng nhập hoặc cung cấp X-Bridge-Key hợp lệ.' });
}
