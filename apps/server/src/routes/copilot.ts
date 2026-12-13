import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createCopilotSessionSchema,
  executeCopilotActionSchema,
  sendCopilotMessageSchema,
  updateCopilotPreferenceSchema,
  type CopilotPreferencesResponse,
  type CopilotStreamEvent,
  type CreateCopilotSessionResponse,
  type DeleteCopilotSessionResponse,
  type ExecuteCopilotActionResponse,
  type GetCopilotSessionResponse,
  type ListCopilotSessionsResponse,
  type RejectCopilotActionResponse,
  type UpdateCopilotPreferenceResponse,
} from '@crypto-futures-sim/shared';
import { requireAuth } from '../auth/jwt.js';
import { AppError } from '../errors.js';
import type { CopilotService } from '../copilot/copilot-service.js';

export interface CopilotRoutesDeps {
  copilotService: CopilotService;
  clientOrigin: string;
}

const sessionIdParamsSchema = z.object({
  id: z.string().min(1),
});

const messageIdParamsSchema = z.object({
  messageId: z.string().min(1),
});

export function registerCopilotRoutes(
  app: FastifyInstance,
  deps: CopilotRoutesDeps,
): void {
  const { copilotService, clientOrigin } = deps;

  app.get(
    '/api/copilot/preferences',
    { preHandler: [requireAuth] },
    async (request): Promise<CopilotPreferencesResponse> => {
      return copilotService.getPreferencesWithStatus(request.userId!);
    },
  );

  app.patch(
    '/api/copilot/preferences',
    { preHandler: [requireAuth] },
    async (request): Promise<UpdateCopilotPreferenceResponse> => {
      const input = updateCopilotPreferenceSchema.parse(request.body);
      const preference = await copilotService.updatePreference(
        request.userId!,
        input,
      );
      return { preference };
    },
  );

  app.get(
    '/api/copilot/sessions',
    { preHandler: [requireAuth] },
    async (request): Promise<ListCopilotSessionsResponse> => {
      const sessions = await copilotService.listSessions(request.userId!);
      return { sessions };
    },
  );

  app.post(
    '/api/copilot/sessions',
    { preHandler: [requireAuth] },
    async (request, reply): Promise<CreateCopilotSessionResponse> => {
      const input = createCopilotSessionSchema.parse(request.body ?? {});
      const session = await copilotService.createSession(request.userId!, input);
      return reply.status(201).send({ session });
    },
  );

  app.get(
    '/api/copilot/sessions/:id',
    { preHandler: [requireAuth] },
    async (request): Promise<GetCopilotSessionResponse> => {
      const { id } = sessionIdParamsSchema.parse(request.params);
      return copilotService.getSession(request.userId!, id);
    },
  );

  app.delete(
    '/api/copilot/sessions/:id',
    { preHandler: [requireAuth] },
    async (request): Promise<DeleteCopilotSessionResponse> => {
      const { id } = sessionIdParamsSchema.parse(request.params);
      return copilotService.deleteSession(request.userId!, id);
    },
  );

  app.post(
    '/api/copilot/sessions/:id/messages/stream',
    { preHandler: [requireAuth] },
    async (request, reply) => {
      const { id } = sessionIdParamsSchema.parse(request.params);
      const input = sendCopilotMessageSchema.parse(request.body);
      const userId = request.userId!;

      await copilotService.prepareStream(userId, id);

      const abortController = new AbortController();
      const onAbort = () => {
        abortController.abort();
      };
      const onResponseClose = () => {
        if (!reply.raw.writableEnded) {
          abortController.abort();
        }
      };
      request.raw.on('aborted', onAbort);
      reply.raw.on('close', onResponseClose);

      reply.hijack();

      const originHeader = request.headers.origin;
      const corsHeaders: Record<string, string> =
        originHeader === clientOrigin
          ? {
              'Access-Control-Allow-Origin': clientOrigin,
              'Access-Control-Allow-Credentials': 'true',
              Vary: 'Origin',
            }
          : {};

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        ...corsHeaders,
      });

      const writeEvent = (event: CopilotStreamEvent): void => {
        if (reply.raw.writableEnded || reply.raw.destroyed) return;
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      };

      try {
        await copilotService.processMessageStream(
          userId,
          id,
          input,
          writeEvent,
          abortController.signal,
        );
      } catch (err) {
        if (!abortController.signal.aborted) {
          if (err instanceof AppError) {
            writeEvent({
              type: 'error',
              code: err.code,
              message: err.message,
            });
          } else {
            writeEvent({
              type: 'error',
              code: 'INTERNAL_ERROR',
              message: '코파일럿 응답 생성 중 오류가 발생했습니다.',
            });
          }
          writeEvent({ type: 'done' });
        }
      } finally {
        request.raw.off('aborted', onAbort);
        reply.raw.off('close', onResponseClose);
        if (!reply.raw.writableEnded) {
          reply.raw.end();
        }
      }
    },
  );

  app.post(
    '/api/copilot/messages/:messageId/execute',
    { preHandler: [requireAuth] },
    async (request): Promise<ExecuteCopilotActionResponse> => {
      const { messageId } = messageIdParamsSchema.parse(request.params);
      const input = executeCopilotActionSchema.parse(request.body ?? {});
      return copilotService.executeMessageAction(
        request.userId!,
        messageId,
        input,
      );
    },
  );

  app.post(
    '/api/copilot/messages/:messageId/reject',
    { preHandler: [requireAuth] },
    async (request): Promise<RejectCopilotActionResponse> => {
      const { messageId } = messageIdParamsSchema.parse(request.params);
      return copilotService.rejectMessageAction(request.userId!, messageId);
    },
  );
}
