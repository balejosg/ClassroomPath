import { annotateRequestLog } from '../../openpath/request-log.js';
import { PUBLIC_SITEMAP_PATHS, isPublicGuideSlug } from '@classroompath/contracts';
import express, { type Express, type Response } from 'express';
import fs from 'fs';
import path from 'path';

import { escapeHtml } from '../html.js';
import { logger } from '../logger.js';
import { isLoopbackHostname } from '../public-origin.js';
import {
  createPublicSpaRenderer,
  resolveProductLocaleFromAcceptLanguage,
} from '../public-spa-ssr.js';

export interface GatewaySpaRoutesOptions {
  publicOrigin: string;
  reactSpaPath: string;
}

export function isSearchIndexingAllowed(publicOrigin: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(publicOrigin).hostname.toLowerCase();
  } catch {
    return false;
  }

  if (
    isLoopbackHostname(hostname) ||
    hostname.startsWith('staging.') ||
    hostname.startsWith('preview.') ||
    hostname.endsWith('.invalid') ||
    hostname.endsWith('.local')
  ) {
    return false;
  }

  return true;
}

function applyIndexingHeaders(res: Response, indexingAllowed: boolean): void {
  if (!indexingAllowed) {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
}

function buildRobotsTxt(indexingAllowed: boolean, normalizedOrigin: string): string {
  if (!indexingAllowed) {
    return ['User-agent: *', 'Disallow: /', ''].join('\n');
  }

  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /cp/',
    'Disallow: /api/',
    'Disallow: /trpc/',
    'Disallow: /w/',
    'Disallow: /login',
    'Disallow: /register',
    'Disallow: /reset-password',
    'Disallow: /accept-invitation',
    'Disallow: /billing/',
    '',
    `Sitemap: ${normalizedOrigin}/sitemap.xml`,
    '',
  ].join('\n');
}

function buildSitemapXml(normalizedOrigin: string): string {
  const urls = PUBLIC_SITEMAP_PATHS.map(
    (routePath) => `<url><loc>${escapeHtml(`${normalizedOrigin}${routePath}`)}</loc></url>`
  ).join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    urls,
    '</urlset>',
    '',
  ].join('\n');
}

function sendGuideNotFound(res: Response): void {
  res.status(404);
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res
    .type('html')
    .send(
      [
        '<!doctype html>',
        '<html lang="es">',
        '<head>',
        '<meta charset="UTF-8" />',
        '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
        '<meta name="robots" content="noindex" />',
        '<title>Guía no encontrada | ClassroomPath</title>',
        '</head>',
        '<body>',
        '<main>',
        '<h1>Guía no encontrada</h1>',
        '<p>La guía que buscas no existe.</p>',
        '<p><a href="/guias">Volver a las guías</a> · <a href="/">Ir al inicio</a></p>',
        '</main>',
        '</body>',
        '</html>',
      ].join('')
    );
}

export function registerGatewaySpaRoutes(app: Express, options: GatewaySpaRoutesOptions): void {
  if (!fs.existsSync(options.reactSpaPath)) {
    logger.warn('ClassroomPath React SPA dist not found', { path: options.reactSpaPath });
    return;
  }

  logger.info('Serving ClassroomPath public SSR routes from SPA build artifacts', {
    path: options.reactSpaPath,
  });
  const publicSpaRenderer = createPublicSpaRenderer(options.reactSpaPath);
  const spaShellPath = path.join(options.reactSpaPath, 'index.html');
  const normalizedOrigin = options.publicOrigin.replace(/\/+$/, '');
  const indexingAllowed = isSearchIndexingAllowed(options.publicOrigin);

  const renderSpanishGuidePage = async (pathname: string): Promise<string | null> => {
    if (!publicSpaRenderer.canRender) return null;

    try {
      return await publicSpaRenderer.render({
        locale: 'es',
        origin: options.publicOrigin,
        pathname,
      });
    } catch (error) {
      logger.warn('ClassroomPath public SSR failed, falling back to SPA shell', {
        error: error instanceof Error ? error.message : String(error),
        path: pathname,
      });
      return null;
    }
  };

  app.get('/robots.txt', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('text/plain; charset=utf-8');
    res.send(buildRobotsTxt(indexingAllowed, normalizedOrigin));
  });

  app.get('/sitemap.xml', (_req, res) => {
    applyIndexingHeaders(res, indexingAllowed);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.type('application/xml; charset=utf-8');
    res.send(buildSitemapXml(normalizedOrigin));
  });

  app.get(['/', '/pricing', '/pricing/'], async (req, res) => {
    applyIndexingHeaders(res, indexingAllowed);
    res.vary('Accept-Language');

    if (publicSpaRenderer.canRender) {
      try {
        const locale = resolveProductLocaleFromAcceptLanguage(req.get('accept-language'));
        const renderedHtml = await publicSpaRenderer.render({
          locale,
          origin: options.publicOrigin,
          pathname: req.path,
        });

        if (renderedHtml) {
          res.type('html').send(renderedHtml);
          return;
        }
      } catch (error) {
        logger.warn('ClassroomPath public SSR failed, falling back to SPA shell', {
          error: error instanceof Error ? error.message : String(error),
          path: req.path,
        });
      }
    }

    res.sendFile(spaShellPath);
  });

  app.get('/guias', async (req, res) => {
    if (req.path !== '/guias') {
      res.redirect(301, '/guias');
      return;
    }

    applyIndexingHeaders(res, indexingAllowed);
    const renderedHtml = await renderSpanishGuidePage('/guias');
    if (renderedHtml) {
      res.type('html').send(renderedHtml);
      return;
    }

    res.sendFile(spaShellPath);
  });

  app.get('/guias/:slug', async (req, res) => {
    const slug = req.params.slug;
    if (!isPublicGuideSlug(slug)) {
      sendGuideNotFound(res);
      return;
    }

    if (req.path !== `/guias/${slug}`) {
      res.redirect(301, `/guias/${slug}`);
      return;
    }

    applyIndexingHeaders(res, indexingAllowed);
    const renderedHtml = await renderSpanishGuidePage(`/guias/${slug}`);
    if (renderedHtml) {
      res.type('html').send(renderedHtml);
      return;
    }

    res.sendFile(spaShellPath);
  });

  app.use(
    express.static(options.reactSpaPath, {
      index: false,
      // No route matches a file, so the log line has to be told.
      setHeaders: () => annotateRequestLog({ 'http.route': 'static' }),
    })
  );

  app.get(/.*/, (req, res) => {
    if (req.path.startsWith('/guias/')) {
      sendGuideNotFound(res);
      return;
    }

    if (
      !req.url.startsWith('/cp/') &&
      !req.url.startsWith('/api') &&
      !req.url.startsWith('/trpc')
    ) {
      applyIndexingHeaders(res, indexingAllowed);
      res.sendFile(spaShellPath);
      return;
    }

    annotateRequestLog({ 'http.route': 'unmatched' });
    res.status(404).json({ error: 'Not found' });
  });
}
