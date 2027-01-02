import { PUBLIC_GUIDE_SLUGS } from '@classroompath/contracts';
import { describe, expect, it } from 'vitest';

import { GUIDES_BY_SLUG } from '../data/guides';
import { renderPublicPage } from '../ssr-entry';

describe('renderPublicPage', () => {
  it('renders open metadata and HTML for landing by default', () => {
    const rendered = renderPublicPage({ pathname: '/', locale: 'en-US' });

    expect(rendered).not.toBeNull();
    expect(rendered?.canonicalPath).toBe('/');
    expect(rendered?.lang).toBe('en');
    expect(rendered?.hydrationLocale).toBe('en');
    expect(rendered?.title).toBe('Classroom web filtering | ClassroomPath');
    expect(rendered?.description).toBe(
      'Control what opens and what gets blocked in each classroom. Managed service on OpenPath, one price per school, and the first classroom free.'
    );
    expect(rendered?.appHtml).toContain('Decide what Internet reaches each classroom');
  });

  it('renders open metadata and HTML for pricing by default', () => {
    const rendered = renderPublicPage({ pathname: '/pricing', locale: 'es-ES' });

    expect(rendered).not.toBeNull();
    expect(rendered?.canonicalPath).toBe('/pricing');
    expect(rendered?.lang).toBe('es');
    expect(rendered?.title).toBe('Precios para centros educativos | ClassroomPath');
    expect(rendered?.description).toBe(
      'Un precio por centro y la primera aula gratis. Sin puesta en marcha ni permanencia.'
    );
    expect(rendered?.appHtml).toContain('Un precio por centro. La primera aula, gratis.');
    expect(rendered?.appHtml).toContain('Solicitar plan');
    expect(rendered?.appHtml).not.toContain('Sesión remota');
    expect(rendered?.appHtml).not.toContain('149');
  });

  it('renders the open paid plans metadata and HTML when paidPlansOpen is true', () => {
    const pricing = renderPublicPage({ pathname: '/pricing', locale: 'es', paidPlansOpen: true });
    expect(pricing?.description).toBe(
      'Un precio por centro y la primera aula gratis. Sin puesta en marcha ni permanencia.'
    );
    expect(pricing?.appHtml).toContain('Un precio por centro. La primera aula, gratis.');
    expect(pricing?.appHtml).not.toContain('Sesión remota');

    const landing = renderPublicPage({ pathname: '/', locale: 'en', paidPlansOpen: true });
    expect(landing?.description).toBe(
      'Control what opens and what gets blocked in each classroom. Managed service on OpenPath, one price per school, and the first classroom free.'
    );
    expect(landing?.appHtml).toContain('One price per school');
  });

  it('renders the closed fallback metadata and HTML when paidPlansOpen is false', () => {
    const pricing = renderPublicPage({ pathname: '/pricing', locale: 'es', paidPlansOpen: false });
    expect(pricing?.description).toBe(
      'Un aula gratis por centro, hasta 30 equipos, sin coste y sin fecha de fin.'
    );
    expect(pricing?.appHtml).toContain('La primera aula, gratis.');
    expect(pricing?.appHtml).not.toContain('Solicitar plan');
    expect(pricing?.appHtml).not.toContain('Sesión remota');

    const landing = renderPublicPage({ pathname: '/', locale: 'en', paidPlansOpen: false });
    expect(landing?.description).toBe(
      'Control what opens and what gets blocked in each classroom. Managed service on OpenPath, with a free classroom for up to 30 computers and no end date.'
    );
  });

  it('uses the Spanish product screens in the served landing HTML', () => {
    const rendered = renderPublicPage({ pathname: '/', locale: 'es' });

    expect(rendered?.appHtml).toContain('/brand/screens/es/');
    expect(rendered?.appHtml).not.toContain('/brand/screens/en/');
  });

  it('uses the English product screens in the served landing HTML', () => {
    const rendered = renderPublicPage({ pathname: '/', locale: 'en' });

    expect(rendered?.appHtml).toContain('/brand/screens/en/');
    expect(rendered?.appHtml).not.toContain('/brand/screens/es/');
  });

  it('returns null for non-public SSR routes', () => {
    expect(renderPublicPage({ pathname: '/login', locale: 'en' })).toBeNull();
  });

  it('renders the Spanish guides hub with CollectionPage and breadcrumb JSON-LD even for English requests', () => {
    const rendered = renderPublicPage({
      pathname: '/guias',
      locale: 'en-US',
      origin: 'https://classroompath.test',
    });

    expect(rendered).not.toBeNull();
    expect(rendered?.lang).toBe('es');
    expect(rendered?.hydrationLocale).toBe('es');
    expect(rendered?.canonicalPath).toBe('/guias');
    expect(rendered?.ogType).toBe('website');
    expect(rendered?.title).toBe('Guías de filtrado web escolar | ClassroomPath');
    expect(rendered?.description).toBe(
      'Guías prácticas en español sobre listas blancas, aulas Windows y Linux, prevención de evasión y evaluación escolar con ClassroomPath y OpenPath.'
    );
    expect(rendered?.appHtml).toContain('Guías prácticas de filtrado web escolar');
    expect(rendered?.jsonLd?.map((schema) => schema['@type'])).toEqual([
      'CollectionPage',
      'BreadcrumbList',
    ]);
    expect(rendered?.jsonLd?.[0]?.['url']).toBe('https://classroompath.test/guias');
    expect(rendered?.jsonLd?.[1]).toMatchObject({
      '@type': 'BreadcrumbList',
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: 'Inicio',
          item: 'https://classroompath.test/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: 'Guías',
          item: 'https://classroompath.test/guias',
        },
      ],
    });
  });

  it.each(PUBLIC_GUIDE_SLUGS)(
    'renders /guias/%s in Spanish with Article, FAQPage and BreadcrumbList JSON-LD',
    (slug) => {
      const guide = GUIDES_BY_SLUG[slug];
      const rendered = renderPublicPage({
        pathname: `/guias/${slug}`,
        locale: 'en-US',
        origin: 'https://classroompath.test/',
      });

      expect(rendered).not.toBeNull();
      expect(rendered?.lang).toBe('es');
      expect(rendered?.hydrationLocale).toBe('es');
      expect(rendered?.canonicalPath).toBe(`/guias/${slug}`);
      expect(rendered?.ogType).toBe('article');
      expect(rendered?.publishedTime).toBe('2027-01-02');
      expect(rendered?.modifiedTime).toBe('2027-01-02');
      expect(rendered?.title).toBe(guide.title);
      expect(rendered?.description).toBe(guide.description);
      expect(rendered?.appHtml).toContain(guide.h1);
      expect(rendered?.appHtml).toContain('Respuesta directa');

      const jsonLd = rendered?.jsonLd ?? [];
      expect(jsonLd.map((schema) => schema['@type'])).toEqual([
        'Article',
        'FAQPage',
        'BreadcrumbList',
      ]);

      const canonicalUrl = `https://classroompath.test/guias/${slug}`;
      expect(jsonLd[0]).toMatchObject({
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: guide.h1,
        description: guide.description,
        inLanguage: 'es',
        mainEntityOfPage: {
          '@type': 'WebPage',
          '@id': canonicalUrl,
        },
        datePublished: '2027-01-02',
        dateModified: '2027-01-02',
        author: {
          '@type': 'Organization',
          name: 'ClassroomPath',
          url: 'https://classroompath.test/',
        },
        publisher: {
          '@type': 'Organization',
          name: 'ClassroomPath',
          url: 'https://classroompath.test/',
        },
        image: 'https://classroompath.test/brand/classroompath-og-cover.png',
      });

      expect(jsonLd[1]).toMatchObject({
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
      });

      expect(jsonLd[2]).toMatchObject({
        '@type': 'BreadcrumbList',
        itemListElement: [
          { position: 1, name: 'Inicio', item: 'https://classroompath.test/' },
          { position: 2, name: 'Guías', item: 'https://classroompath.test/guias' },
          { position: 3, name: guide.h1, item: canonicalUrl },
        ],
      });
    }
  );

  it('returns null for unknown or nested guide paths', () => {
    expect(renderPublicPage({ pathname: '/guias/no-existe', locale: 'es' })).toBeNull();
    expect(renderPublicPage({ pathname: '/guias/a/b', locale: 'es' })).toBeNull();
  });
});
