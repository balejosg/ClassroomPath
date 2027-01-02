import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';

import { PUBLIC_GUIDE_SLUGS, PUBLIC_SITEMAP_PATHS } from '@classroompath/contracts';
import express from 'express';

import { isSearchIndexingAllowed } from '../src/lib/gateway/spa-routes.ts';
import { registerGatewaySpaRoutes } from '../src/lib/gateway-routes.ts';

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
  registerGatewaySpaRoutes(app, { reactSpaPath, publicOrigin });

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
  const rootDir = await mkdtemp(path.join(tmpdir(), 'cp-spa-'));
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

test('SSR renders landing and preserves client asset references', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);

  const response = await fetch(baseUrl, { headers: { 'Accept-Language': 'es-ES, en;q=0.5' } });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('vary'), 'Accept-Language');
  assert.match(response.headers.get('content-type') ?? '', /text\/html/);
  assert.match(html, /<html lang="es">/);
  assert.match(
    html,
    /<div id="root" data-classroompath-public-ssr="true" data-classroompath-locale="es" data-product-locale="es">/
  );
  assert.match(html, /<main data-path="\/" data-locale="es">SSR \/ es<\/main>/);
  assert.match(html, /window\.__CLASSROOMPATH_PRODUCT_LOCALE__="es"/);
  assert.match(html, /<title>Landing SSR es<\/title>/);
  assert.match(html, /<meta name="description" content="Description for \/ in es/);
  assert.match(html, /<script type="module" src="\/assets\/app.js"><\/script>/);
});

test('SSR renders pricing while other public routes fall back to the SPA shell', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);

  const pricingResponse = await fetch(`${baseUrl}/pricing`);
  const pricingHtml = await pricingResponse.text();
  assert.equal(pricingResponse.status, 200);
  assert.equal(pricingResponse.headers.get('vary'), 'Accept-Language');
  assert.match(
    pricingHtml,
    /<main data-path="\/pricing" data-locale="es">SSR \/pricing es<\/main>/
  );
  assert.match(pricingHtml, /<title>Pricing SSR es<\/title>/);

  const loginResponse = await fetch(`${baseUrl}/login`);
  const loginHtml = await loginResponse.text();
  assert.equal(loginResponse.status, 200);
  assert.doesNotMatch(loginHtml, /SSR \/login/);
  assert.match(loginHtml, /<div id="root"><\/div>/);
});

test('static assets still come from the gateway SPA handler', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);

  const response = await fetch(`${baseUrl}/assets/app.js`);

  assert.equal(response.status, 200);
  assert.match(await response.text(), /hydrated/);
});

test('SSR canonical and og:url use the configured publicOrigin regardless of Host and proto', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath, 'https://public.example.test');

  const response = await fetch(baseUrl, {
    headers: {
      'Accept-Language': 'en',
      Host: 'attacker.example.invalid',
      'X-Forwarded-Proto': 'http',
    },
  });
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /<link rel="canonical" href="https:\/\/public\.example\.test\/" \/>/);
  assert.match(html, /<meta property="og:url" content="https:\/\/public\.example\.test\/" \/>/);
  assert.doesNotMatch(html, /attacker\.example\.invalid/);
});

test('allows indexing only on public-looking origins', () => {
  assert.equal(isSearchIndexingAllowed('https://classroompath.test'), true);
  assert.equal(isSearchIndexingAllowed('https://staging.example.test'), false);
  assert.equal(isSearchIndexingAllowed('https://preview.example.test'), false);
  assert.equal(isSearchIndexingAllowed('http://localhost:3000'), false);
  assert.equal(isSearchIndexingAllowed('http://127.0.0.1:3000'), false);
  assert.equal(isSearchIndexingAllowed('https://app.example.invalid'), false);
  assert.equal(isSearchIndexingAllowed('https://app.example.local'), false);
  assert.equal(isSearchIndexingAllowed('not a url'), false);
});

test('SSR renders the Spanish guides hub and detail without Accept-Language variation', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);

  const hubResponse = await fetch(`${baseUrl}/guias`, {
    headers: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
  const hubHtml = await hubResponse.text();
  assert.equal(hubResponse.status, 200);
  assert.equal(hubResponse.headers.get('vary'), null);
  assert.match(hubResponse.headers.get('content-type') ?? '', /text\/html/);
  assert.match(hubHtml, /<html lang="es">/);
  assert.match(
    hubHtml,
    /data-classroompath-public-ssr="true" data-classroompath-locale="es" data-product-locale="es"/
  );
  assert.match(hubHtml, /<main data-path="\/guias" data-locale="es"/);
  assert.match(hubHtml, /<meta property="og:type" content="website" \/>/);

  const slug = PUBLIC_GUIDE_SLUGS[0];
  const detailResponse = await fetch(`${baseUrl}/guias/${slug}`);
  const detailHtml = await detailResponse.text();
  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.headers.get('vary'), null);
  assert.match(detailHtml, /<html lang="es">/);
  assert.match(detailHtml, new RegExp(`<main data-path="/guias/${slug}" data-locale="es"`));
  assert.match(detailHtml, /<meta property="og:type" content="article" \/>/);
  assert.match(detailHtml, /<link rel="canonical" href="https:\/\/classroompath\.test\/guias\//);
});

test('redirects trailing slashes and returns 404 noindex HTML for unknown or nested guide paths', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath);
  const slug = PUBLIC_GUIDE_SLUGS[0];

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
    assert.equal(response.headers.get('location'), null, pathname);
  }
});

test('serves sitemap.xml and production robots.txt from the public origin', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath, 'https://classroompath.test');

  const sitemapResponse = await fetch(`${baseUrl}/sitemap.xml`);
  const sitemap = await sitemapResponse.text();
  assert.equal(sitemapResponse.status, 200);
  assert.match(sitemapResponse.headers.get('content-type') ?? '', /application\/xml/);
  assert.equal(sitemapResponse.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(sitemapResponse.headers.get('x-robots-tag'), null);
  assert.match(sitemap, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(sitemap, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  for (const routePath of PUBLIC_SITEMAP_PATHS) {
    assert.ok(
      sitemap.includes(`<loc>https://classroompath.test${routePath}</loc>`),
      `missing ${routePath}`
    );
  }

  const robotsResponse = await fetch(`${baseUrl}/robots.txt`);
  const robots = await robotsResponse.text();
  assert.equal(robotsResponse.status, 200);
  assert.match(robotsResponse.headers.get('content-type') ?? '', /text\/plain/);
  assert.equal(robotsResponse.headers.get('cache-control'), 'public, max-age=3600');
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Allow: \/$/m);
  assert.doesNotMatch(robots, /^Disallow: \/$/m);
  for (const disallow of [
    '/cp/',
    '/api/',
    '/trpc/',
    '/w/',
    '/login',
    '/register',
    '/reset-password',
    '/accept-invitation',
    '/billing/',
  ]) {
    assert.match(robots, new RegExp(`^Disallow: ${disallow.replace('/', '\\/')}$`, 'm'));
  }
  assert.match(robots, /^Sitemap: https:\/\/classroompath\.test\/sitemap\.xml$/m);
});

test('staging origin disables indexing on robots, sitemap and public pages', async () => {
  const reactSpaPath = await createReactSpaFixture();
  const baseUrl = await startApp(reactSpaPath, 'https://staging.example.test');
  const slug = PUBLIC_GUIDE_SLUGS[0];

  const robotsResponse = await fetch(`${baseUrl}/robots.txt`);
  const robots = await robotsResponse.text();
  assert.equal(robotsResponse.status, 200);
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(robots, /^Disallow: \/$/m);
  assert.doesNotMatch(robots, /^Allow: \/$/m);

  for (const pathname of [
    '/',
    '/pricing',
    '/guias',
    `/guias/${slug}`,
    '/sitemap.xml',
    '/login',
    '/register',
  ]) {
    const response = await fetch(`${baseUrl}${pathname}`);
    assert.equal(response.status, 200, pathname);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow', pathname);
  }

  const sitemap = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
  assert.ok(sitemap.includes('<loc>https://staging.example.test/guias</loc>'));
});
