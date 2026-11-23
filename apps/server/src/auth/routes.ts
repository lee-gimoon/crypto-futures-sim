import { Prisma, type PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import {
  DEFAULT_LEVERAGE,
  DEFAULT_MARGIN_MODE,
  INITIAL_BALANCE_USDT,
  SYMBOLS,
  loginSchema,
  registerSchema,
  type AuthResponse,
  type LogoutResponse,
} from '@crypto-futures-sim/shared';
import { toUserDto } from '../engine/mappers.js';
import type { TradingEngine } from '../engine/trading-engine.js';
import { AppError } from '../errors.js';
import {
  JWT_EXPIRES_IN,
  clearAuthCookie,
  requireAuth,
  setAuthCookie,
} from './jwt.js';
import { hashPassword, verifyPassword } from './password.js';

export interface AuthRoutesDeps {
  prisma: PrismaClient;
  tradingEngine: TradingEngine;
}

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: AuthRoutesDeps,
): void {
  const { prisma, tradingEngine } = deps;

  app.post('/api/auth/register', async (request, reply) => {
    const input = registerSchema.parse(request.body);

    const existing = await prisma.user.findFirst({
      where: {
        OR: [{ email: input.email }, { nickname: input.nickname }],
      },
      select: { email: true, nickname: true },
    });

    if (existing?.email === input.email) {
      throw new AppError(409, 'CONFLICT', '이미 사용 중인 이메일입니다.');
    }
    if (existing?.nickname === input.nickname) {
      throw new AppError(409, 'CONFLICT', '이미 사용 중인 닉네임입니다.');
    }

    const passwordHash = hashPassword(input.password);

    let createdUser;
    try {
      createdUser = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email: input.email,
            nickname: input.nickname,
            passwordHash,
            walletBalance: INITIAL_BALANCE_USDT,
            initialBalance: INITIAL_BALANCE_USDT,
          },
        });

        await tx.userSymbolPreference.createMany({
          data: SYMBOLS.map((symbol) => ({
            userId: user.id,
            symbol,
            leverage: DEFAULT_LEVERAGE,
            marginMode: DEFAULT_MARGIN_MODE,
          })),
        });

        await tx.ledgerEntry.create({
          data: {
            userId: user.id,
            type: 'INITIAL_SEED',
            amount: INITIAL_BALANCE_USDT,
            balanceAfter: INITIAL_BALANCE_USDT,
            symbol: null,
            note: '신규 가입 초기 시드 지급 (10,000 USDT)',
          },
        });

        return user;
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new AppError(
          409,
          'CONFLICT',
          '이미 사용 중인 이메일 또는 닉네임입니다.',
        );
      }
      throw err;
    }

    const token = app.jwt.sign(
      { userId: createdUser.id },
      { expiresIn: JWT_EXPIRES_IN },
    );
    setAuthCookie(reply, token, request.protocol === 'https');

    const account = await tradingEngine.getAccountSummary(createdUser.id);
    const body: AuthResponse = {
      user: toUserDto(createdUser),
      account,
    };
    return reply.status(201).send(body);
  });

  app.post('/api/auth/login', async (request, reply) => {
    const input = loginSchema.parse(request.body);

    const user = await prisma.user.findUnique({
      where: { email: input.email },
    });
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(
        401,
        'UNAUTHORIZED',
        '이메일 또는 비밀번호가 올바르지 않습니다.',
      );
    }

    const token = app.jwt.sign(
      { userId: user.id },
      { expiresIn: JWT_EXPIRES_IN },
    );
    setAuthCookie(reply, token, request.protocol === 'https');

    const account = await tradingEngine.getAccountSummary(user.id);
    const body: AuthResponse = {
      user: toUserDto(user),
      account,
    };
    return reply.status(200).send(body);
  });

  app.post(
    '/api/auth/logout',
    { preHandler: [requireAuth] },
    async (_request, reply) => {
      clearAuthCookie(reply);
      const body: LogoutResponse = { ok: true };
      return reply.status(200).send(body);
    },
  );

  app.get(
    '/api/auth/me',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const userId = request.userId!;
      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) {
        clearAuthCookie(reply);
        throw new AppError(401, 'UNAUTHORIZED', '유효하지 않은 사용자 세션입니다.');
      }

      const account = await tradingEngine.getAccountSummary(user.id);
      const body: AuthResponse = {
        user: toUserDto(user),
        account,
      };
      return reply.status(200).send(body);
    },
  );
}
