import React from 'react';
import { PAID_PLANS_OPEN, isPublicGuideSlug } from '@classroompath/contracts';
import { renderToString } from 'react-dom/server';

import { normalizePathname } from './app/classroom-path-auth-routing';
import { GUIDES, getGuideBySlug } from './data/guides';
import { ClassroomPathGuideDetailPage } from './views/GuideDetail';
import { ClassroomPathGuidesIndexPage } from './views/GuidesIndex';
import { ClassroomPathLandingPage } from './views/Landing';
import { ClassroomPathPricingPage } from './views/Pricing';
import {
  ClassroomPathI18nProvider,
  resolveClassroomPathLocale,
  translateClassroomPathText,
} from './i18n/classroompath-i18n';
import type { ProductLocale } from './openpath/public-i18n';

type PublicPageMetadata = {
  appHtml: string;
  canonicalPath: string;
  description: string;
  hydrationLocale: ProductLocale;
  jsonLd?: readonly Record<string, unknown>[];
  lang: ProductLocale;
  modifiedTime?: string;
  ogType?: 'website' | 'article';
  publishedTime?: string;
  title: string;
};

type RenderPublicPageInput =
  | string
  | {
      pathname: string;
      locale?: string | readonly string[] | null;
      paidPlansOpen?: boolean;
      origin?: string;
    };

const NOOP = () => {};

const GUIDES_INDEX_TITLE = 'Guías de filtrado web escolar | ClassroomPath';
const GUIDES_INDEX_DESCRIPTION =
  'Guías prácticas en español sobre listas blancas, aulas Windows y Linux, prevención de evasión y evaluación escolar con ClassroomPath y OpenPath.';

function renderWithLocale(children: React.ReactNode, locale: ProductLocale): string {
  return renderToString(
    <ClassroomPathI18nProvider locale={locale}>{children}</ClassroomPathI18nProvider>
  );
}

function absoluteUrl(origin: string | undefined, path: string): string {
  if (origin && origin.length > 0) {
    return `${origin.replace(/\/+$/, '')}${path}`;
  }
  return path;
}

function buildBreadcrumbJsonLd(
  origin: string | undefined,
  items: readonly { name: string; path: string }[]
): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: item.name,
      item: absoluteUrl(origin, item.path),
    })),
  };
}

export function renderPublicPage(input: RenderPublicPageInput): PublicPageMetadata | null {
  const pathname = typeof input === 'string' ? input : input.pathname;
  const locale = resolveClassroomPathLocale(typeof input === 'string' ? null : input.locale);
  const paidPlansOpen =
    typeof input === 'string' ? PAID_PLANS_OPEN : (input.paidPlansOpen ?? PAID_PLANS_OPEN);
  const origin = typeof input === 'string' ? undefined : input.origin;
  const normalizedPathname = normalizePathname(pathname);

  if (normalizedPathname === '/') {
    return {
      appHtml: renderWithLocale(
        <ClassroomPathLandingPage onNavigateToLogin={NOOP} paidPlansOpen={paidPlansOpen} />,
        locale
      ),
      canonicalPath: '/',
      description: translateClassroomPathText(
        locale,
        paidPlansOpen ? 'public.landing.description' : 'public.landing.description.freeOnly'
      ),
      hydrationLocale: locale,
      lang: locale,
      title: translateClassroomPathText(locale, 'public.landing.title'),
    };
  }

  if (normalizedPathname === '/pricing') {
    return {
      appHtml: renderWithLocale(
        <ClassroomPathPricingPage onNavigateToLogin={NOOP} paidPlansOpen={paidPlansOpen} />,
        locale
      ),
      canonicalPath: '/pricing',
      description: translateClassroomPathText(
        locale,
        paidPlansOpen ? 'public.pricing.description' : 'public.pricing.description.freeOnly'
      ),
      hydrationLocale: locale,
      lang: locale,
      title: translateClassroomPathText(locale, 'public.pricing.title'),
    };
  }

  if (normalizedPathname === '/guias') {
    const collectionJsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: 'Guías prácticas de filtrado web escolar',
      description: GUIDES_INDEX_DESCRIPTION,
      inLanguage: 'es',
      url: absoluteUrl(origin, '/guias'),
      hasPart: GUIDES.map((guide) => ({
        '@type': 'Article',
        headline: guide.h1,
        url: absoluteUrl(origin, `/guias/${guide.slug}`),
      })),
    };

    return {
      appHtml: renderWithLocale(<ClassroomPathGuidesIndexPage onNavigateToLogin={NOOP} />, 'es'),
      canonicalPath: '/guias',
      description: GUIDES_INDEX_DESCRIPTION,
      hydrationLocale: 'es',
      jsonLd: [
        collectionJsonLd,
        buildBreadcrumbJsonLd(origin, [
          { name: 'Inicio', path: '/' },
          { name: 'Guías', path: '/guias' },
        ]),
      ],
      lang: 'es',
      ogType: 'website',
      title: GUIDES_INDEX_TITLE,
    };
  }

  if (normalizedPathname.startsWith('/guias/')) {
    const slug = normalizedPathname.slice('/guias/'.length);
    if (slug.includes('/') || !isPublicGuideSlug(slug)) {
      return null;
    }

    const guide = getGuideBySlug(slug);
    if (!guide) {
      return null;
    }

    const canonicalPath = `/guias/${guide.slug}`;
    const articleJsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: guide.h1,
      description: guide.description,
      inLanguage: 'es',
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': absoluteUrl(origin, canonicalPath),
      },
      datePublished: guide.publishedAt,
      dateModified: guide.modifiedAt,
      author: {
        '@type': 'Organization',
        name: 'ClassroomPath',
        url: absoluteUrl(origin, '/'),
      },
      publisher: {
        '@type': 'Organization',
        name: 'ClassroomPath',
        url: absoluteUrl(origin, '/'),
      },
      image: absoluteUrl(origin, '/brand/classroompath-og-cover.png'),
    };
    const faqJsonLd: Record<string, unknown> = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: guide.faqs.map((faq) => ({
        '@type': 'Question',
        name: faq.q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: faq.a,
        },
      })),
    };

    return {
      appHtml: renderWithLocale(
        <ClassroomPathGuideDetailPage slug={guide.slug} onNavigateToLogin={NOOP} />,
        'es'
      ),
      canonicalPath,
      description: guide.description,
      hydrationLocale: 'es',
      jsonLd: [
        articleJsonLd,
        faqJsonLd,
        buildBreadcrumbJsonLd(origin, [
          { name: 'Inicio', path: '/' },
          { name: 'Guías', path: '/guias' },
          { name: guide.h1, path: canonicalPath },
        ]),
      ],
      lang: 'es',
      modifiedTime: guide.modifiedAt,
      ogType: 'article',
      publishedTime: guide.publishedAt,
      title: guide.title,
    };
  }

  return null;
}
