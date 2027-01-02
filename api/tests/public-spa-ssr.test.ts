import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  createPublicSpaRenderer,
  resolveProductLocaleFromAcceptLanguage,
} from '../src/lib/public-spa-ssr.ts';

async function createFixture(
  options: { headHtml?: string; indexHtml?: string; ssrSource?: string } = {}
) {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'cp-public-ssr-'));
  const reactSpaPath = path.join(rootDir, 'dist');
  const reactSpaSsrPath = path.join(rootDir, 'dist-ssr');

  await mkdir(reactSpaPath, { recursive: true });
  await mkdir(reactSpaSsrPath, { recursive: true });

  await writeFile(
    path.join(reactSpaPath, 'index.html'),
    options.indexHtml ??
      [
        '<!doctype html>',
        '<html lang="es">',
        '<head>',
        '<meta charset="UTF-8" />',
        '<title>ClassroomPath</title>',
        options.headHtml ?? '',
        '</head>',
        '<body>',
        '<div id="root"></div>',
        '<script type="module" src="/assets/app.js"></script>',
        '</body>',
        '</html>',
      ].join('')
  );

  await writeFile(
    path.join(reactSpaSsrPath, 'ssr-entry.js'),
    options.ssrSource ??
      [
        'export function renderPublicPage({ pathname, locale }) {',
        '  if (pathname !== "/" && pathname !== "/pricing") return null;',
        '  return {',
        '    appHtml: `<main data-locale="${locale}"><h1>${pathname === "/" ? "Landing" : "Pricing"} ${locale}</h1></main>`,',
        '    canonicalPath: pathname === "/" ? "/" : "/pricing",',
        '    description: `Description for ${pathname} in ${locale}`,',
        '    title: `${pathname === "/" ? "Landing" : "Pricing"} SSR ${locale}`,',
        '  };',
        '}',
      ].join('\n')
  );

  return reactSpaPath;
}

test('returns a disabled renderer when build artifacts are missing', async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), 'cp-public-ssr-missing-'));
  const renderer = createPublicSpaRenderer(path.join(rootDir, 'dist'));

  assert.equal(renderer.canRender, false);
  assert.equal(
    await renderer.render({
      locale: 'en',
      origin: 'https://classroompath.test',
      pathname: '/',
    }),
    null
  );
});

test('renders SSR HTML with metadata for supported public routes', async () => {
  const reactSpaPath = await createFixture();
  const renderer = createPublicSpaRenderer(reactSpaPath);

  assert.equal(renderer.canRender, true);

  const html = await renderer.render({
    locale: 'es',
    origin: 'https://classroompath.test',
    pathname: '/pricing',
  });

  assert.ok(html);
  assert.match(html, /<html lang="es">/);
  assert.match(
    html,
    /<div id="root" data-classroompath-public-ssr="true" data-classroompath-locale="es" data-product-locale="es"><main data-locale="es"><h1>Pricing es<\/h1><\/main><\/div>/
  );
  assert.match(html, /window\.__CLASSROOMPATH_PRODUCT_LOCALE__="es"/);
  assert.match(html, /<title>Pricing SSR es<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/classroompath\.test\/pricing" \/>/);
  assert.match(html, /<meta property="og:title" content="Pricing SSR es" \/>/);
  assert.match(
    html,
    /<meta property="og:image" content="https:\/\/classroompath\.test\/brand\/classroompath-og-cover\.png" \/>/
  );
  assert.match(
    html,
    /<meta name="twitter:image" content="https:\/\/classroompath\.test\/brand\/classroompath-og-cover\.png" \/>/
  );
});

test('replaces relative social image tags with exactly one absolute pair', async () => {
  const reactSpaPath = await createFixture({
    headHtml: [
      '<meta',
      '  content="/brand/classroompath-og-cover.png"',
      '  property="og:image"',
      '/>',
      '<meta content="/brand/classroompath-og-cover.png" name="twitter:image" />',
    ].join('\n'),
  });
  const renderer = createPublicSpaRenderer(reactSpaPath);

  const html = await renderer.render({
    locale: 'es',
    origin: 'https://classroompath.test',
    pathname: '/',
  });

  assert.ok(html);
  const ogImages = html.match(/<meta\b[^>]*property=["']og:image["'][^>]*>/g) ?? [];
  const twitterImages = html.match(/<meta\b[^>]*name=["']twitter:image["'][^>]*>/g) ?? [];
  assert.equal(ogImages.length, 1);
  assert.equal(twitterImages.length, 1);
  assert.match(
    ogImages[0],
    /content="https:\/\/classroompath\.test\/brand\/classroompath-og-cover\.png"/
  );
  assert.match(
    twitterImages[0],
    /content="https:\/\/classroompath\.test\/brand\/classroompath-og-cover\.png"/
  );
  assert.doesNotMatch(html, /content=["']\/brand\/classroompath-og-cover\.png["']/);
});

function findMetaTags(html: string, attribute: 'name' | 'property', key: string): string[] {
  const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<meta\\b[^>]*\\b${attribute}=["']${escapedKey}["'][^>]*>`, 'gi');
  return html.match(pattern) ?? [];
}

test('writes every managed meta tag exactly once with the real index head', async () => {
  const realIndexHtml = await readFile(
    new URL('../../react-spa/index.html', import.meta.url),
    'utf8'
  );
  const reactSpaPath = await createFixture({ indexHtml: realIndexHtml });
  const renderer = createPublicSpaRenderer(reactSpaPath);

  const html = await renderer.render({
    locale: 'es',
    origin: 'https://classroompath.test',
    pathname: '/',
  });

  assert.ok(html);
  const expectedMeta = [
    { attribute: 'name', key: 'description', content: 'Description for / in es' },
    { attribute: 'property', key: 'og:type', content: 'website' },
    { attribute: 'property', key: 'og:title', content: 'Landing SSR es' },
    { attribute: 'property', key: 'og:description', content: 'Description for / in es' },
    { attribute: 'property', key: 'og:url', content: 'https://classroompath.test/' },
    {
      attribute: 'property',
      key: 'og:image',
      content: 'https://classroompath.test/brand/classroompath-og-cover.png',
    },
    { attribute: 'name', key: 'twitter:title', content: 'Landing SSR es' },
    { attribute: 'name', key: 'twitter:description', content: 'Description for / in es' },
    {
      attribute: 'name',
      key: 'twitter:image',
      content: 'https://classroompath.test/brand/classroompath-og-cover.png',
    },
  ] as const;

  for (const meta of expectedMeta) {
    const tags = findMetaTags(html, meta.attribute, meta.key);
    assert.equal(tags.length, 1, `${meta.attribute}=${meta.key} should appear exactly once`);
    assert.match(tags[0]!, new RegExp(`content="${meta.content}"`));
  }
  assert.equal((html.match(/<link rel="canonical"/g) ?? []).length, 1);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /<meta name="theme-color" content="#0f172a" \/>/);
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1.0" \/>/);
  assert.match(html, /<meta charset="UTF-8" \/>/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes" \/>/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="ClassroomPath" \/>/);
});

test('keeps og:image:alt when removing managed meta tags', async () => {
  const reactSpaPath = await createFixture({
    headHtml: [
      '<meta property="og:image" content="/brand/classroompath-og-cover.png" />',
      '<meta property="og:image:alt" content="Vista del panel" />',
    ].join('\n'),
  });
  const renderer = createPublicSpaRenderer(reactSpaPath);

  const html = await renderer.render({
    locale: 'es',
    origin: 'https://classroompath.test',
    pathname: '/',
  });

  assert.ok(html);
  assert.equal(findMetaTags(html, 'property', 'og:image').length, 1);
  const altTags = findMetaTags(html, 'property', 'og:image:alt');
  assert.equal(altTags.length, 1);
  assert.match(altTags[0]!, /content="Vista del panel"/);
});

test('returns null when the SSR module does not support a route', async () => {
  const reactSpaPath = await createFixture();
  const renderer = createPublicSpaRenderer(reactSpaPath);

  assert.equal(
    await renderer.render({
      locale: 'en',
      origin: 'https://classroompath.test',
      pathname: '/login',
    }),
    null
  );
});

test('honors page lang and hydrationLocale, article metadata and escaped JSON-LD', async () => {
  const reactSpaPath = await createFixture({
    ssrSource: [
      'export function renderPublicPage({ pathname, locale, origin }) {',
      '  if (pathname !== "/guias/test") return null;',
      '  return {',
      '    appHtml: `<main data-locale="es" data-origin="${origin}"><h1>Guide</h1></main>`,',
      '    canonicalPath: "/guias/test",',
      '    description: "Guide description",',
      '    hydrationLocale: "es",',
      '    lang: "es",',
      '    modifiedTime: "2027-01-02",',
      '    ogType: "article",',
      '    publishedTime: "2027-01-02",',
      '    title: "Guide title",',
      '    jsonLd: [{ "@context": "https://schema.org", "@type": "Article", "headline": "</script><script>alert(1)</script> & <tag>" }],',
      '  };',
      '}',
    ].join('\n'),
  });
  const renderer = createPublicSpaRenderer(reactSpaPath);

  const html = await renderer.render({
    locale: 'en',
    origin: 'https://classroompath.test',
    pathname: '/guias/test',
  });

  assert.ok(html);
  assert.match(html, /<html lang="es">/);
  assert.match(
    html,
    /<div id="root" data-classroompath-public-ssr="true" data-classroompath-locale="es" data-product-locale="es"><main data-locale="es" data-origin="https:\/\/classroompath\.test"><h1>Guide<\/h1><\/main><\/div>/
  );
  assert.match(html, /window\.__CLASSROOMPATH_PRODUCT_LOCALE__="es"/);
  assert.equal(findMetaTags(html, 'property', 'og:type').length, 1);
  assert.match(findMetaTags(html, 'property', 'og:type')[0]!, /content="article"/);
  assert.equal(findMetaTags(html, 'property', 'article:published_time').length, 1);
  assert.match(
    findMetaTags(html, 'property', 'article:published_time')[0]!,
    /content="2027-01-02"/
  );
  assert.equal(findMetaTags(html, 'property', 'article:modified_time').length, 1);
  assert.match(findMetaTags(html, 'property', 'article:modified_time')[0]!, /content="2027-01-02"/);
  assert.match(html, /<script type="application\/ld\+json">/);
  assert.doesNotMatch(html, /<\/script><script>alert\(1\)<\/script>/);
  assert.ok(
    html.includes('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e')
  );
  assert.ok(html.includes('\\u0026 \\u003ctag\\u003e'));
});

test('resolves product locale from Accept-Language with Spanish default', () => {
  assert.equal(resolveProductLocaleFromAcceptLanguage(undefined), 'es');
  assert.equal(resolveProductLocaleFromAcceptLanguage('fr-FR,es;q=0.8,en;q=0.4'), 'es');
  assert.equal(resolveProductLocaleFromAcceptLanguage('de-DE,en-US;q=0.9,es;q=0.7'), 'en');
  assert.equal(resolveProductLocaleFromAcceptLanguage('es-ES, en;q=0.8'), 'es');
  assert.equal(resolveProductLocaleFromAcceptLanguage('fr-FR,*;q=0.5'), 'es');
});
