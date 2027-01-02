import express from 'express';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { createExpressMiddleware } from '@trpc/server/adapters/express';

import { assertRuntimeSecretsConfigured, config } from './config.js';
import { createGatewayRateLimitRules, createRateLimitMiddleware } from './lib/gateway-hardening.js';
import { closePool } from './db/pool.js';
import { type GatewayAppOptions, resolveGatewayConfig } from './lib/gateway-config.js';
import { composeGatewayApp } from './lib/gateway/compose-gateway.js';
import { installGracefulShutdown } from './lib/gateway/graceful-shutdown.js';
import { getGatewayReadiness } from './lib/gateway-readiness.js';
import { clientCanaryFleetHealthHandler } from './lib/client-canary-fleet-health-route.js';
import {
  clientCanaryCleanupHandler,
  clientCanaryGroupDiagnosticsHandler,
  clientCanaryManualBillingApprovalHandler,
} from './lib/client-canary-manual-approval-route.js';
import { logger } from './lib/logger.js';
import { notificationApproveDomainRequestHandler } from './lib/notification-actions-route.js';
import { stripeWebhookHandler } from './lib/stripe-webhook-route.js';
import { createPrivacyRetentionScheduler } from './services/privacy/retention-scheduler.service.js';
import { createContext } from './trpc/context.js';
import { appRouter } from './trpc/router.js';
import { logTrpcError } from './trpc/trpc.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createGatewayApp(options: GatewayAppOptions = {}) {
  assertRuntimeSecretsConfigured();

  const app = express();
  const gatewayConfig = resolveGatewayConfig(options);
  const reactSpaPath = path.join(__dirname, '../../react-spa/dist');
  const rateLimitMiddleware = gatewayConfig.enableRateLimit
    ? createRateLimitMiddleware(createGatewayRateLimitRules(gatewayConfig))
    : null;
  const trpcMiddleware = createExpressMiddleware({
    router: appRouter,
    createContext,
    onError({ path, ctx, error }) {
      logTrpcError({ path, ctx, error, procedures: appRouter._def.procedures });
    },
  });

  composeGatewayApp({
    app,
    corsOrigins: gatewayConfig.corsOrigins,
    publicOrigin: gatewayConfig.publicOrigin,
    rateLimitMiddleware,
    openPathApiTarget: config.openpathUrl,
    getGatewayReadiness,
    jsonBodyLimit: gatewayConfig.jsonBodyLimit,
    trpcMiddleware,
    stripeWebhookHandler,
    notificationApproveDomainRequestHandler,
    clientCanaryManualBillingApprovalHandler,
    clientCanaryGroupDiagnosticsHandler,
    clientCanaryFleetHealthHandler,
    clientCanaryCleanupHandler,
    serveSpa: gatewayConfig.serveSpa,
    reactSpaPath,
  });

  return app;
}

const app = createGatewayApp();

let privacyRetentionScheduler: ReturnType<typeof createPrivacyRetentionScheduler> | null = null;

function stopPrivacyRetentionScheduler(): void {
  privacyRetentionScheduler?.stop();
  privacyRetentionScheduler = null;
}

function startGateway() {
  const server = app.listen(config.port, () => {
    logger.info('Service started', { 'process.runtime.version': process.version });
    logger.info('ClassroomPath Gateway listening', { port: config.port });
    logger.info('Proxying OpenPath API routes', { target: config.openpathUrl });
  });
  stopPrivacyRetentionScheduler();
  privacyRetentionScheduler = createPrivacyRetentionScheduler();
  privacyRetentionScheduler.start();
  server.once('close', stopPrivacyRetentionScheduler);
  return server;
}

const isMain = (() => {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  const server = startGateway();
  installGracefulShutdown({
    server,
    closePool,
    logger,
    exitProcess: (code) => process.exit(code),
    onShutdown: stopPrivacyRetentionScheduler,
  });
}

export { app, startGateway };
