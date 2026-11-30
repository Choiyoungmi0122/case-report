import type { NextFunction, Request, Response } from 'express';
import { newSessionToken, sha256 } from './crypto';
import { AuthSessionModel, UserModel, UserRecord } from './models';

/**
 * 로그인 세션. 토큰은 httpOnly 쿠키로만 주고받고(스크립트가 읽지 못함), DB 에는 해시만 둔다.
 * SameSite=Lax 라서 다른 사이트에서 보낸 POST 에는 쿠키가 붙지 않는다.
 */
const COOKIE_NAME = 'cr_session';
const SESSION_DAYS = 7;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  phone: string;
  affiliation: string;
  role: 'user' | 'admin';
  status: UserRecord['status'];
}

export function toAuthUser(doc: any): AuthUser {
  return {
    id: doc.id,
    email: doc.email,
    name: doc.name,
    phone: doc.phone,
    affiliation: doc.affiliation,
    role: doc.role === 'admin' ? 'admin' : 'user',
    status: doc.status
  };
}

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      try {
        return decodeURIComponent(part.slice(index + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function isHttps(req: Request): boolean {
  return req.secure || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function cookieAttributes(req: Request, maxAgeSeconds: number): string {
  return [
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
    ...(isHttps(req) ? ['Secure'] : [])
  ].join('; ');
}

export async function startSession(req: Request, res: Response, userId: string): Promise<void> {
  const token = newSessionToken();
  await AuthSessionModel.create({
    tokenHash: sha256(token),
    userId,
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + SESSION_MS)
  });
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; ${cookieAttributes(req, Math.floor(SESSION_MS / 1000))}`);
}

export async function endSession(req: Request, res: Response): Promise<void> {
  const token = readCookie(req, COOKIE_NAME);
  if (token) await AuthSessionModel.deleteOne({ tokenHash: sha256(token) }).exec();
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; ${cookieAttributes(req, 0)}`);
}

/** 그 회원의 세션을 모두 끊는다(거절·비밀번호 변경 때). */
export async function endAllSessionsOf(userId: string): Promise<void> {
  await AuthSessionModel.deleteMany({ userId }).exec();
}

export function getAuthUser(req: Request): AuthUser | null {
  return ((req as any).authUser as AuthUser | undefined) || null;
}

/**
 * 쿠키가 있으면 회원을 찾아 req 에 붙인다. 막지는 않는다.
 * 승인된 회원만 로그인된 것으로 본다(승인 뒤 거절되면 다음 요청부터 바로 끊긴다).
 */
export async function attachAuth(req: Request, _res: Response, next: NextFunction) {
  try {
    const token = readCookie(req, COOKIE_NAME);
    if (token) {
      const session: any = await AuthSessionModel.findOne({ tokenHash: sha256(token) }).lean().exec();
      if (session && new Date(session.expiresAt).getTime() > Date.now()) {
        const user: any = await UserModel.findOne({ id: session.userId }).lean().exec();
        if (user && user.status === 'approved') (req as any).authUser = toAuthUser(user);
      }
    }
    next();
  } catch (error) {
    next(error);
  }
}

export const AUTH_REQUIRED = 'AUTH_REQUIRED';

export function sendAuthRequired(res: Response) {
  res.status(401).json({ error: '로그인이 필요합니다.', code: AUTH_REQUIRED });
}

export function requireLogin(req: Request, res: Response, next: NextFunction) {
  if (!getAuthUser(req)) {
    sendAuthRequired(res);
    return;
  }
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  const user = getAuthUser(req);
  if (!user) {
    sendAuthRequired(res);
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: '관리자만 볼 수 있습니다.' });
    return;
  }
  next();
}
