import { router, publicProcedure } from '../trpc.js';
import type { OpenPathForwardRequest } from '../../lib/openpath/headers.js';
import {
  createOpenPathGateway,
  forwardOpenPathHealthcheck,
  getOpenPathGatewaySystemInfo,
  openPathGateway,
  type OpenPathGatewaySystemInfoStatus,
} from '../../lib/openpath/gateway.js';

export type GatewaySystemInfo = OpenPathGatewaySystemInfoStatus;

export async function getGatewaySystemInfo(
  fetchImpl: typeof fetch = fetch,
  req?: OpenPathForwardRequest
): Promise<GatewaySystemInfo> {
  return getOpenPathGatewaySystemInfo(createOpenPathGateway({ fetchImpl }), req);
}

export const healthcheckRouter = router({
  /**
   * Liveness probe - forwards to OpenPath API
   */
  live: publicProcedure.query(async ({ ctx }) =>
    forwardOpenPathHealthcheck('healthcheck.live', openPathGateway, ctx.req)
  ),

  /**
   * Readiness probe - forwards to OpenPath API
   */
  ready: publicProcedure.query(async ({ ctx }) =>
    forwardOpenPathHealthcheck('healthcheck.ready', openPathGateway, ctx.req)
  ),

  /**
   * System info for Settings page - forwards to OpenPath API
   */
  systemInfo: publicProcedure.query(async ({ ctx }) => getGatewaySystemInfo(fetch, ctx.req)),
});
