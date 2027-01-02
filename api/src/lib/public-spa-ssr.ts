import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { escapeHtml } from './html.js';

type RenderedPublicPage = {
  appHtml: string;
  canonicalPath: '/' | '/pricing';
  description: string;
  title: string;
};

export type ProductLocale = 'en' | 'es';

type PublicRendererModule = {
  renderPublicPage: (options: {
    pathname: string;
    locale: ProductLocale;
  }) => RenderedPublicPage | null;
};

type RenderPublicSpaOptions = {
  locale: ProductLocale;
  origin: string;
  pathname: string;
};

export interface PublicSpaRenderer {
  canRender: boolean;
  render(options: RenderPublicSpaOptions): Promise<string | null>;
}

const OG_IMAGE_PATH = '/brand/classroompath-og-cover.png';

type HeadMetadataContext = {
  page: RenderedPublicPage;
  origin: string;
  canonicalUrl: string;
};

type ManagedMetaTag = {
  attribute: 'name' | 'property';
  key: string;
  value: (context: HeadMetadataContext) => string;
};

const MANAGED_META_TAGS: readonly ManagedMetaTag[] = [
  { attribute: 'name', key: 'description', value: ({ page }) => page.description },
  { attribute: 'property', key: 'og:type', value: () => 'website' },
  { attribute: 'property', key: 'og:title', value: ({ page }) => page.title },
  { attribute: 'property', key: 'og:description', value: ({ page }) => page.description },
  { attribute: 'property', key: 'og:url', value: ({ canonicalUrl }) => canonicalUrl },
  { attribute: 'property', key: 'og:image', value: ({ origin }) => `${origin}${OG_IMAGE_PATH}` },
  { attribute: 'name', key: 'twitter:title', value: ({ page }) => page.title },
  { attribute: 'name', key: 'twitter:description', value: ({ page }) => page.description },
  { attribute: 'name', key: 'twitter:image', value: ({ origin }) => `${origin}${OG_IMAGE_PATH}` },
];

const MANAGED_META_KEYS_PATTERN = MANAGED_META_TAGS.map(({ key }) =>
  key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
).join('|');
const MANAGED_META_TAG_PATTERN = new RegExp(
  `<meta\\b[^>]*?(?:^|\\s)(?:name|property)\\s*=\\s*(?:"(?:${MANAGED_META_KEYS_PATTERN})"|'(?:${MANAGED_META_KEYS_PATTERN})')[^>]*?>`,
  'gi'
);

function injectHeadMetadata(indexHtml: string, page: RenderedPublicPage, origin: string): string {
  const titleTag = `<title>${escapeHtml(page.title)}</title>`;
  const canonicalUrl = `${origin}${page.canonicalPath}`;
  const context: HeadMetadataContext = { page, origin, canonicalUrl };
  const metadata = [
    `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`,
    ...MANAGED_META_TAGS.map(
      ({ attribute, key, value }) =>
        `<meta ${attribute}="${escapeHtml(key)}" content="${escapeHtml(value(context))}" />`
    ),
  ].join('');

  const withoutManagedMetaTags = indexHtml.replace(MANAGED_META_TAG_PATTERN, '');
  const withTitle = withoutManagedMetaTags.replace(/<title>[\s\S]*?<\/title>/i, () => titleTag);
  return withTitle.replace('</head>', (headClose) => `${metadata}${headClose}`);
}

function injectLocale(indexHtml: string, locale: ProductLocale): string {
  return indexHtml.replace(/<html([^>]*)>/i, (_match, attributes: string) => {
    const withoutLang = attributes.replace(/\s+lang=(?:"[^"]*"|'[^']*'|[^\s>]*)/i, '');
    return `<html${withoutLang} lang="${locale}">`;
  });
}

function injectAppHtml(indexHtml: string, appHtml: string, locale: ProductLocale): string {
  const hydrationState = `<script>window.__CLASSROOMPATH_PRODUCT_LOCALE__=${JSON.stringify(locale)};</script>`;
  return indexHtml.replace(
    '<div id="root"></div>',
    `<div id="root" data-classroompath-public-ssr="true" data-classroompath-locale="${locale}" data-product-locale="${locale}">${appHtml}</div>${hydrationState}`
  );
}

export function resolveProductLocaleFromAcceptLanguage(
  acceptLanguage: string | string[] | undefined,
  fallbackLocale: ProductLocale = 'es'
): ProductLocale {
  const headerValue = Array.isArray(acceptLanguage) ? acceptLanguage.join(',') : acceptLanguage;
  if (!headerValue) return fallbackLocale;

  const candidates = headerValue
    .split(',')
    .map((entry) => {
      const [language = '', ...params] = entry.trim().split(';');
      const qParam = params.find((param) => param.trim().toLowerCase().startsWith('q='));
      const parsedQ = qParam ? Number.parseFloat(qParam.split('=')[1] ?? '') : 1;
      return {
        language: language.trim().toLowerCase(),
        q: Number.isFinite(parsedQ) ? parsedQ : 0,
      };
    })
    .filter((candidate) => candidate.language.length > 0 && candidate.q > 0)
    .sort((left, right) => right.q - left.q);

  for (const candidate of candidates) {
    const [baseLocale = ''] = candidate.language.split('-');
    if (baseLocale === 'en' || baseLocale === 'es') {
      return baseLocale;
    }
  }

  return fallbackLocale;
}

export function createPublicSpaRenderer(reactSpaPath: string): PublicSpaRenderer {
  const indexHtmlPath = path.join(reactSpaPath, 'index.html');
  const ssrEntryPath = path.join(reactSpaPath, '../dist-ssr/ssr-entry.js');

  if (!fs.existsSync(indexHtmlPath) || !fs.existsSync(ssrEntryPath)) {
    return {
      canRender: false,
      async render() {
        return null;
      },
    };
  }

  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  let rendererPromise: Promise<PublicRendererModule> | null = null;

  const loadRenderer = () => {
    rendererPromise ??= import(pathToFileURL(ssrEntryPath).href) as Promise<PublicRendererModule>;
    return rendererPromise;
  };

  return {
    canRender: true,
    async render(options) {
      const renderer = await loadRenderer();
      const page = renderer.renderPublicPage({
        pathname: options.pathname,
        locale: options.locale,
      });
      if (!page) return null;

      const htmlWithLocale = injectLocale(indexHtml, options.locale);
      const htmlWithHead = injectHeadMetadata(htmlWithLocale, page, options.origin);
      return injectAppHtml(htmlWithHead, page.appHtml, options.locale);
    },
  };
}
