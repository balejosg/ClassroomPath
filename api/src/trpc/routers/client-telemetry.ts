import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { getRequestId } from '../../lib/request-id.js';
import { publicProcedure, router } from '../trpc.js';

const ClientTelemetryErrorSchema = z.object({
  name: z.string().max(200).optional(),
  message: z.string().min(1).max(2_000),
  stack: z.string().max(20_000).optional(),
  code: z.string().max(200).optional(),
});

const ClientTelemetryEventSchema = z.object({
  app: z.literal('classroompath-spa'),
  message: z.string().min(1).max(500),
  route: z.string().max(2_000).nullable(),
  action: z.string().max(200).optional(),
  userRole: z.string().max(100).optional(),
  meta: z.record(z.string(), z.unknown()),
  error: ClientTelemetryErrorSchema,
  timestamp: z.string().datetime({ offset: true }),
});

const MAX_META_LENGTH = 4_000;

// The only field whose size the schema does not bound.
function limitMeta(meta: Record<string, unknown>): Record<string, unknown> | string {
  const json = JSON.stringify(meta);
  return json.length > MAX_META_LENGTH ? json.slice(0, MAX_META_LENGTH) : meta;
}

export const clientTelemetryRouter = router({
  report: publicProcedure.input(ClientTelemetryEventSchema).mutation(async ({ ctx, input }) => {
    // `message` would be appended to the line's own message, and `timestamp`
    // would replace the server's time; keep both as client-prefixed fields.
    const { message: clientMessage, timestamp: clientTimestamp, meta, ...event } = input;
    logger.warn('Frontend telemetry event', {
      requestId: getRequestId(ctx.req, ctx.res),
      userId: ctx.user?.sub ?? null,
      ...event,
      clientMessage,
      clientTimestamp,
      meta: limitMeta(meta),
    });

    return { success: true };
  }),
});
