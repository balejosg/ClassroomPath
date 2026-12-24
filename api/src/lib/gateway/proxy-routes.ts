import type { Express, Request, RequestHandler } from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';

import { createGatewayErrorBody } from '../gateway-hardening.js';
import { injectEnrollTicketAuth, preserveClientIpHeader } from '../enroll-ticket-proxy.js';
import {
  OPENPATH_PROXY_MANIFEST,
  findBlockedOpenPathPassthroughPath,
  findBlockedOpenPathProcedureFromUrl,
  rewriteOpenPathProxyUrl,
} from '../openpath-proxy-policy.js';

type ProxyMiddlewareFactory = (options: unknown) => RequestHandler;

export interface GatewayProxyRoutesOptions {
  openPathApiTarget: string;
  proxyMiddlewareFactory?: ProxyMiddlewareFactory;
}

export function registerGatewayProxyRoutes(app: Express, options: GatewayProxyRoutesOptions): void {
  const proxyMiddlewareFactory =
    options.proxyMiddlewareFactory ?? (createProxyMiddleware as ProxyMiddlewareFactory);

  for (const route of OPENPATH_PROXY_MANIFEST.notFoundRoutes) {
    app.use(route, (_req, res) => {
      res.status(404).type('text/plain').send('Not found');
    });
  }

  for (const route of OPENPATH_PROXY_MANIFEST.proxyRoutes) {
    const handler = proxyMiddlewareFactory({
      target: options.openPathApiTarget,
      changeOrigin: true,
      pathRewrite: (_path: string, req: Request) =>
        rewriteOpenPathProxyUrl(req.originalUrl || req.url),
      on: {
        proxyReq: (
          proxyReq: Parameters<typeof injectEnrollTicketAuth>[0],
          req: Parameters<typeof preserveClientIpHeader>[1]
        ) => {
          injectEnrollTicketAuth(proxyReq, req);
          preserveClientIpHeader(proxyReq, req);
        },
      },
      ...('proxyTimeout' in route ? { proxyTimeout: route.proxyTimeout } : {}),
      ...('timeout' in route ? { timeout: route.timeout } : {}),
    });

    if (route.method === 'use') {
      app.use(route.path, handler);
      continue;
    }

    app[route.method](route.path, handler);
  }

  app.use((req, res, next) => {
    if (!req.url.startsWith('/trpc')) {
      const blockedPath = findBlockedOpenPathPassthroughPath(req.url, req.method);
      if (blockedPath) {
        res.status(403).json(
          createGatewayErrorBody('FORBIDDEN', 'Direct upstream passthrough disabled', {
            path: blockedPath,
          })
        );
        return;
      }

      next();
      return;
    }

    const blocked = findBlockedOpenPathProcedureFromUrl(req.url);
    if (!blocked) {
      next();
      return;
    }

    res.status(403).json(
      createGatewayErrorBody('FORBIDDEN', 'Use /cp/trpc for tenant-scoped data', {
        blocked,
      })
    );
  });
}
