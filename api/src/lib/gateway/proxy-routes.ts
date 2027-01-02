import type { IncomingMessage } from 'node:http';

import { annotateRequestLog } from '../../openpath/request-log.js';
import type { Express, Request, RequestHandler } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

import { createGatewayErrorBody } from '../gateway-hardening.js';
import { errorOrigin, logger } from '../logger.js';
import { injectEnrollTicketAuth, preserveClientIpHeader } from '../enroll-ticket-proxy.js';
import {
  OPENPATH_PROXY_MANIFEST,
  findBlockedOpenPathPassthroughPath,
  findBlockedOpenPathProcedureFromUrl,
  isOpenPathProxyManifestPath,
  isUnsafeOpenPathProxyPath,
  rewriteOpenPathProxyUrl,
} from '../openpath-proxy-policy.js';
import type { Reason } from '../reasons.js';
import { getRequestId } from '../request-id.js';

type ProxyMiddlewareFactory = (options: unknown) => RequestHandler;

// These only note what happened: the answer stays the proxy's own. No machine,
// classroom or group id is noted here, because the gateway has not checked any.
const openPathFailed = { 'openpath.result.reason': 'upstream_unavailable' } satisfies {
  'openpath.result.reason': Reason;
};

function recordProxyFailure(error: Error, req: Request): void {
  const origin = errorOrigin(error);
  annotateRequestLog({ ...origin, ...openPathFailed });
  logger.request(getRequestId(req)).error('Proxied request failed', { ...origin, error });
}

// A plugin, so that the proxy keeps its own error answer.
function observeProxyFailures(proxy: {
  on: (event: 'error', listener: typeof recordProxyFailure) => unknown;
}): void {
  proxy.on('error', recordProxyFailure);
}

export interface GatewayProxyRoutesOptions {
  openPathApiTarget: string;
  proxyMiddlewareFactory?: ProxyMiddlewareFactory;
}

export function registerGatewayProxyRoutes(app: Express, options: GatewayProxyRoutesOptions): void {
  const proxyMiddlewareFactory =
    options.proxyMiddlewareFactory ?? (createProxyMiddleware as ProxyMiddlewareFactory);

  app.use((req, res, next) => {
    if (!(req.originalUrl ?? '').startsWith('/')) {
      res.status(400).json(createGatewayErrorBody('BAD_REQUEST', 'Invalid request path'));
      return;
    }

    next();
  });

  for (const route of OPENPATH_PROXY_MANIFEST.notFoundRoutes) {
    app.use(route, (_req, res) => {
      res.status(404).type('text/plain').send('Not found');
    });
  }

  app.use((req, res, next) => {
    const requestUrl = req.originalUrl || req.url;
    const rewrittenUrl = rewriteOpenPathProxyUrl(requestUrl);
    const isInvalid = (url: string): boolean => {
      const requestPath = (url.split('?', 1)[0] || '/').replace(/^\/+/, '/');
      const isTrpcRequest = /^\/trpc(?:\/|$)/iu.test(requestPath);
      return isUnsafeOpenPathProxyPath(url) && (isTrpcRequest || isOpenPathProxyManifestPath(url));
    };

    if (isInvalid(requestUrl) || isInvalid(rewrittenUrl)) {
      res.status(400).json(createGatewayErrorBody('BAD_REQUEST', 'Invalid request path'));
      return;
    }

    next();
  });

  app.use((req, res, next) => {
    const requestUrl = req.originalUrl || req.url;
    const requestPath = (requestUrl.split('?', 1)[0] || '/').replace(/^\/+/, '/');
    const isTrpcRequest = /^\/trpc(?:\/|$)/iu.test(requestPath);

    if (isTrpcRequest) {
      const blocked = findBlockedOpenPathProcedureFromUrl(requestUrl, req.method);
      if (!blocked) {
        next();
        return;
      }

      res.status(403).json(
        createGatewayErrorBody('FORBIDDEN', 'Use /cp/trpc for tenant-scoped data', {
          blocked,
        })
      );
      return;
    }

    const blockedPath = findBlockedOpenPathPassthroughPath(requestUrl, req.method);
    if (!blockedPath) {
      next();
      return;
    }

    res.status(403).json(
      createGatewayErrorBody('FORBIDDEN', 'Direct upstream passthrough disabled', {
        path: blockedPath,
      })
    );
  });

  for (const route of OPENPATH_PROXY_MANIFEST.proxyRoutes) {
    const fixedTargetPath = 'targetPath' in route ? route.targetPath : undefined;
    const handler = proxyMiddlewareFactory({
      target: options.openPathApiTarget,
      changeOrigin: true,
      pathRewrite: fixedTargetPath
        ? () => fixedTargetPath
        : (_path: string, req: Request) => rewriteOpenPathProxyUrl(req.originalUrl || req.url),
      on: {
        proxyReq: (
          proxyReq: Parameters<typeof injectEnrollTicketAuth>[0],
          req: Parameters<typeof preserveClientIpHeader>[1]
        ) => {
          injectEnrollTicketAuth(proxyReq, req);
          preserveClientIpHeader(proxyReq, req);
        },
        proxyRes: (proxyRes: IncomingMessage) => {
          if ((proxyRes.statusCode ?? 0) >= 500) annotateRequestLog(openPathFailed);
        },
      },
      plugins: [observeProxyFailures],
      ...('proxyTimeout' in route ? { proxyTimeout: route.proxyTimeout } : {}),
      ...('timeout' in route ? { timeout: route.timeout } : {}),
    });

    if (route.method === 'use') {
      app.use(route.path, handler);
      continue;
    }

    app[route.method](route.path, handler);
  }
}
