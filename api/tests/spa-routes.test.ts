import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { PUBLIC_GUIDE_SLUGS, PUBLIC_SITEMAP_PATHS } from '@classroompath/contracts';
import express from 'express';

import { registerGatewaySpaRoutes } from '../src/lib/gateway/spa-routes.ts';

const servers: Array<ReturnType<express.Express['listen']>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) {
              reject(error);
              return;
            }

            resolve();
          });
        })
    )
  );
});

async function startApp(reactSpaPath: string, publicOrigin = 'https://classroompath.test') {
  const app = express();
  registerGatewaySpaRoutes(app, {
    reactSpaPath,
    publicOrigin,
  });

  const server = app.listen(0);
  servers.push(server);

  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to resolve test server address');
  }

  return `http://127.0.0.1:${String(address.port)}`;
}

async function createReactSpaFixture() {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'cp-spa-file-'));
  const reactSpaPath = path.join(rootDir, 'dist');
  const reactSpaSsrPath = path.join(rootDir, 'dist-ssr');
  const assetsPath = path.join(reactSpaPath, 'assets');

  await mkdir(assetsPath, { recursive: true });
  await mkdir(reactSpaSsrPath, { recursive: true });

  await writeFile(
    path.join(reactSpaPath, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="es">',
      '<head>',
      '<meta charset="UTF-8" />',
      '<title>ClassroomPath</title>',
      '</head>',
      '<body>',
      '<div id="root"></div>',
      '<script type="module" src="/assets/app.js"></script>',
      '</body>',
      '</html>',
    ].join('')
  );
  await writeFile(path.join(assetsPath, 'app.js'), 'console.log("hydrated");');
  await writeFile(
    path.join(reactSpaSsrPath, 'ssr-entry.js'),
    [
      'export function renderPublicPage({ pathname, locale, origin }) {',
      '  if (pathname === "/guias" || pathname.startsWith("/guias/")) {',
      '    return {',
      '      appHtml: `<main data-path="${pathname}" data-locale="${locale}" data-origin="${origin}">SSR ${pathname} ${locale}</main>`,',
      '      canonicalPath: pathname,',
      '      description: `Description for ${pathname} in ${locale}`,',
      '      hydrationLocale: "es",',
      '      lang: "es",',
      '      ogType: pathname === "/guias" ? "website" : "article",',
      '      title: `${pathname} SSR ${locale}`,',
      '    };',
      '  }',
      '  if (pathname === "/" || pathname === "/pricing") {',
      '    return {',
      '      appHtml: `<main data-path="${pathname}" data-locale="${locale}">SSR ${pathname} ${locale}</main>`,',
      '      canonicalPath: pathname === "/" ? "/" : "/pricing",',
      '      description: `Description for ${pathname} in ${locale}`,',
      '      title: `${pathname === "/" ? "Landing" : "Pricing"} SSR ${locale}`,',
      '    };',
      '  }',
      '  return null;',
      '}',
    ].join('\n')
  );

  return reactSpaPath;
}

test('falls back to 404 when the SPA dist is missing', async () => {
  const baseUrl = await startApp(path.join(tmpdir(), 'cp-spa-missing-dist'));

  const response = await fetch(`${baseUrl}/`);

  assert.equal(response.status, 404);
});

test('serves SSR public routes and static assets from the built SPA', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);

  const pricingResponse = await fetch(`${baseUrl}/pricing`, {
    headers: { 'Accept-Language': 'es-ES, en;q=0.5' },
  });
  const pricingHtml = await pricingResponse.text();
  assert.equal(pricingResponse.status, 200);
  assert.equal(pricingResponse.headers.get('vary'), 'Accept-Language');
  assert.match(pricingHtml, /<html lang="es">/);
  assert.match(
    pricingHtml,
    /<main data-path="\/pricing" data-locale="es">SSR \/pricing es<\/main>/
  );
  assert.match(pricingHtml, /data-classroompath-locale="es"/);
  assert.match(pricingHtml, /data-product-locale="es"/);

  const assetResponse = await fetch(`${baseUrl}/assets/app.js`);
  assert.equal(assetResponse.status, 200);
  assert.match(await assetResponse.text(), /hydrated/);
});

test('renders Spanish guide routes, redirects trailing slashes and returns 404 noindex for invalid slugs', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);
  const slug = PUBLIC_GUIDE_SLUGS[0];

  const hubResponse = await fetch(`${baseUrl}/guias`, {
    headers: { 'Accept-Language': 'en' },
  });
  const hubHtml = await hubResponse.text();
  assert.equal(hubResponse.status, 200);
  assert.equal(hubResponse.headers.get('vary'), null);
  assert.match(hubHtml, /<html lang="es">/);
  assert.match(hubHtml, /<main data-path="\/guias" data-locale="es"/);

  const detailResponse = await fetch(`${baseUrl}/guias/${slug}`);
  const detailHtml = await detailResponse.text();
  assert.equal(detailResponse.status, 200);
  assert.match(detailHtml, new RegExp(`<main data-path="/guias/${slug}" data-locale="es"`));

  const hubSlash = await fetch(`${baseUrl}/guias/`, { redirect: 'manual' });
  assert.equal(hubSlash.status, 301);
  assert.equal(hubSlash.headers.get('location'), '/guias');

  const detailSlash = await fetch(`${baseUrl}/guias/${slug}/`, { redirect: 'manual' });
  assert.equal(detailSlash.status, 301);
  assert.equal(detailSlash.headers.get('location'), `/guias/${slug}`);

  for (const pathname of ['/guias/slug-inexistente', '/guias/slug-inexistente/', '/guias/a/b']) {
    const response = await fetch(`${baseUrl}${pathname}`, { redirect: 'manual' });
    const html = await response.text();
    assert.equal(response.status, 404, pathname);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', pathname);
    assert.match(html, /<meta name="robots" content="noindex" \/>/, pathname);
  }
});

test('serves sitemap.xml and robots.txt with production indexing rules', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath, 'https://classroompath.test');

  const sitemapResponse = await fetch(`${baseUrl}/sitemap.xml`);
  const sitemap = await sitemapResponse.text();
  assert.equal(sitemapResponse.status, 200);
  assert.match(sitemapResponse.headers.get('content-type') ?? '', /application\/xml/);
  assert.equal(sitemapResponse.headers.get('x-robots-tag'), null);
  for (const routePath of PUBLIC_SITEMAP_PATHS) {
    assert.ok(sitemap.includes(`<loc>https://classroompath.test${routePath}</loc>`));
  }

  const robotsResponse = await fetch(`${baseUrl}/robots.txt`);
  const robots = await robotsResponse.text();
  assert.equal(robotsResponse.status, 200);
  assert.match(robotsResponse.headers.get('content-type') ?? '', /text\/plain/);
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, /^Disallow: \/cp\/$/m);
  assert.match(robots, /^Disallow: \/billing\/$/m);
  assert.match(robots, /^Sitemap: https:\/\/classroompath\.test\/sitemap\.xml$/m);
});

test('staging origin serves Disallow: / and noindex headers', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath, 'https://staging.example.test');
  const slug = PUBLIC_GUIDE_SLUGS[0];

  const robots = await (await fetch(`${baseUrl}/robots.txt`)).text();
  assert.match(robots, /^Disallow: \/$/m);
  assert.doesNotMatch(robots, /^Allow: \/$/m);

  for (const pathname of ['/', '/pricing', '/guias', `/guias/${slug}`, '/sitemap.xml']) {
    const response = await fetch(`${baseUrl}${pathname}`);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', pathname);
  }
});
