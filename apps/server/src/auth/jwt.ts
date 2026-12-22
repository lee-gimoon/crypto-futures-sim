import type { FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string | null;
  }
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { userId: string };
    user: { userId: string };
  }
}

export const AUTH_COOKIE_NAME = 'cfs_token';
export const JWT_EXPIRES_IN = '7d';

export function extractToken(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    const bearer = match?.[1]?.trim();
    if (bearer) {
      return bearer;
    }
  }

  const cookieToken = request.cookies?.[AUTH_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }

  return null;
}

export async function requireAuth(request: FastifyRequest): Promise<void> {
  const token = extractToken(request);
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', '인증이 필요합니다.');
  }

  try {
    const payload = request.server.jwt.verify<{ userId?: string }>(token);
    if (!payload.userId) {
      throw new Error('Missing userId in token');
    }
    request.userId = payload.userId;
  } catch {
    throw new AppError(
      401,
      'UNAUTHORIZED',
      '유효하지 않거나 만료된 인증 토큰입니다.',
    );
  }
}

export async function optionalAuth(request: FastifyRequest): Promise<void> {
  request.userId = null;
  const token = extractToken(request);
  if (!token) return;

  try {
    const payload = request.server.jwt.verify<{ userId?: string }>(token);
    if (payload.userId) {
      request.userId = payload.userId;
    }
  } catch {
    request.userId = null;
  }
}

export function setAuthCookie(
  reply: FastifyReply,
  token: string,
  isHttps = false,
): void {
  reply.setCookie(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: isHttps,
    maxAge: 60 * 60 * 24 * 7,
  });
}

export function clearAuthCookie(reply: FastifyReply, isHttps = false): void {
  reply.clearCookie(AUTH_COOKIE_NAME, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttps,
  });
}
