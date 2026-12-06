import { z } from 'zod';
import {
  KLINE_INTERVALS,
  MAX_LEVERAGE,
  MIN_LEVERAGE,
  SYMBOLS,
} from './constants.js';

export const symbolSchema = z.enum(SYMBOLS);
export const klineIntervalSchema = z.enum(KLINE_INTERVALS);
export const marginModeSchema = z.enum(['ISOLATED', 'CROSS']);
export const marginAdjustmentActionSchema = z.enum(['ADD', 'REMOVE']);
export const orderSideSchema = z.enum(['BUY', 'SELL']);
export const orderTypeSchema = z.enum(['MARKET', 'LIMIT']);
export const leaderboardSortBySchema = z.enum(['roi', 'realizedPnl', 'winRate']);

export const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('올바른 이메일 형식이 아닙니다.'),
  password: z
    .string()
    .min(6, '비밀번호는 최소 6자 이상이어야 합니다.')
    .max(100, '비밀번호는 최대 100자까지 가능합니다.'),
  nickname: z
    .string()
    .trim()
    .min(2, '닉네임은 최소 2자 이상이어야 합니다.')
    .max(20, '닉네임은 최대 20자까지 가능합니다.')
    .regex(
      /^[a-zA-Z0-9가-힣_-]+$/,
      '닉네임은 한글, 영문, 숫자, 밑줄(_), 하이픈(-)만 사용할 수 있습니다.',
    ),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('올바른 이메일 형식이 아닙니다.'),
  password: z.string().min(1, '비밀번호를 입력해 주세요.'),
});

export const klinesQuerySchema = z.object({
  symbol: symbolSchema,
  interval: klineIntervalSchema.default('15m'),
  limit: z.coerce.number().int().min(10).max(500).default(300),
});

export const orderbookQuerySchema = z.object({
  symbol: symbolSchema,
  limit: z.coerce.number().int().min(5).max(50).default(20),
});

export const marketTradesQuerySchema = z.object({
  symbol: symbolSchema,
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const updatePreferenceSchema = z
  .object({
    symbol: symbolSchema,
    leverage: z.number().int().min(MIN_LEVERAGE).max(MAX_LEVERAGE).optional(),
    marginMode: marginModeSchema.optional(),
  })
  .refine((data) => data.leverage !== undefined || data.marginMode !== undefined, {
    message: '변경할 레버리지 또는 마진 모드를 입력해 주세요.',
  });

export const createOrderSchema = z
  .object({
    symbol: symbolSchema,
    side: orderSideSchema,
    type: orderTypeSchema,
    marginMode: marginModeSchema,
    leverage: z.number().int().min(MIN_LEVERAGE).max(MAX_LEVERAGE),
    quantity: z.number().positive('수량은 0보다 커야 합니다.'),
    price: z.number().positive('주문 가격은 0보다 커야 합니다.').optional(),
    reduceOnly: z.boolean().optional().default(false),
    takeProfitPrice: z.number().positive('익절가(TP)는 0보다 커야 합니다.').nullable().optional(),
    stopLossPrice: z.number().positive('손절가(SL)는 0보다 커야 합니다.').nullable().optional(),
  })
  .refine((data) => data.type !== 'LIMIT' || data.price !== undefined, {
    message: '지정가 주문에는 주문 가격(price)이 필수입니다.',
    path: ['price'],
  });

export const listOrdersQuerySchema = z.object({
  status: z.enum(['OPEN', 'HISTORY']).default('OPEN'),
  symbol: symbolSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const cancelAllOrdersQuerySchema = z.object({
  symbol: symbolSchema.optional(),
});

export const closePositionSchema = z.object({
  quantity: z.number().positive('청산 수량은 0보다 커야 합니다.').optional(),
});

export const updateTpSlSchema = z.object({
  takeProfitPrice: z.number().positive('익절가(TP)는 0보다 커야 합니다.').nullable(),
  stopLossPrice: z.number().positive('손절가(SL)는 0보다 커야 합니다.').nullable(),
});

export const adjustPositionMarginSchema = z.object({
  action: marginAdjustmentActionSchema,
  amount: z.number().finite().positive('조정 금액은 0보다 커야 합니다.'),
});

export const listTradesQuerySchema = z.object({
  symbol: symbolSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const listLedgerQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const listFundingQuerySchema = z.object({
  symbol: symbolSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export const leaderboardQuerySchema = z.object({
  sortBy: leaderboardSortBySchema.default('roi'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const wsClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('SUBSCRIBE_MARKET'),
    symbol: symbolSchema,
    interval: klineIntervalSchema,
  }),
  z.object({
    type: z.literal('PING'),
  }),
]);
