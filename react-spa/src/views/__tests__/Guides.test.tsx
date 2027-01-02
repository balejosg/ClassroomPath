import { PUBLIC_GUIDE_SLUGS } from '@classroompath/contracts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { GUIDES, GUIDES_BY_SLUG, getGuideBySlug, getGuideShortTitle } from '../../data/guides';
import { ClassroomPathGuideDetailPage } from '../GuideDetail';
import { ClassroomPathGuidesIndexPage } from '../GuidesIndex';

const RETIRED_PRICES_OR_FORBIDDEN_CLAIMS = [
  /149\s*€/,
  /290\s*€/,
  /490\s*€/,
  /Sesión remota/i,
  /Activación remota/i,
  /acompañamiento/i,
];

describe('public guides data', () => {
  it('exposes the 5 guides in contract order with tight SEO metadata', () => {
    expect(GUIDES.map((guide) => guide.slug)).toEqual([...PUBLIC_GUIDE_SLUGS]);
    expect(Object.keys(GUIDES_BY_SLUG).sort()).toEqual([...PUBLIC_GUIDE_SLUGS].sort());

    for (const slug of PUBLIC_GUIDE_SLUGS) {
      const guide = getGuideBySlug(slug);
      expect(guide).not.toBeNull();
      expect(guide?.slug).toBe(slug);
      expect(guide?.title.length).toBeLessThanOrEqual(60);
      expect(guide?.description.length).toBeLessThanOrEqual(155);
      expect(guide?.publishedAt).toBe('2027-01-02');
      expect(guide?.modifiedAt).toBe('2027-01-02');
      expect(getGuideShortTitle(guide!)).toBe(guide?.title.replace(/\s*\|\s*ClassroomPath$/, ''));
      expect(getGuideShortTitle(guide!)).not.toContain('ClassroomPath');
      expect(guide?.faqs.length).toBeGreaterThan(0);
      expect(guide?.sections.length).toBeGreaterThan(0);
    }

    expect(getGuideBySlug('no-existe')).toBeNull();
  });
});

describe('ClassroomPathGuidesIndexPage', () => {
  it('renders the hub hero, all five guide cards and secondary links', () => {
    const { container } = render(<ClassroomPathGuidesIndexPage onNavigateToLogin={vi.fn()} />);

    expect(
      screen.getByRole('heading', { level: 1, name: 'Guías prácticas de filtrado web escolar' })
    ).toBeInTheDocument();

    for (const guide of GUIDES) {
      expect(
        screen.getByRole('heading', { level: 2, name: getGuideShortTitle(guide) })
      ).toBeInTheDocument();
      expect(container.querySelector(`a[href="/guias/${guide.slug}"]`)).not.toBeNull();
      expect(screen.getAllByText(guide.description).length).toBeGreaterThan(0);
    }

    expect(screen.getAllByRole('link', { name: 'Leer guía →' })).toHaveLength(5);
    const guidesNavLink = container.querySelector('header a[href="/guias"]');
    expect(guidesNavLink).toHaveAttribute('aria-current', 'page');
    expect(guidesNavLink?.className).toContain('text-white');
    expect(container.querySelector('a[href="/guia-instalacion.html"]')).not.toBeNull();
    expect(container.querySelector('a[href="/pricing"]')).not.toBeNull();
    expect(container.querySelector('footer')).not.toBeNull();
  });
});

describe('ClassroomPathGuideDetailPage', () => {
  it.each(PUBLIC_GUIDE_SLUGS)(
    'renders the full article, FAQs, related guides and CTA for %s',
    (slug) => {
      const guide = GUIDES_BY_SLUG[slug];
      const { container } = render(
        <ClassroomPathGuideDetailPage slug={slug} onNavigateToLogin={vi.fn()} />
      );

      expect(screen.getByRole('heading', { level: 1, name: guide.h1 })).toBeInTheDocument();
      expect(screen.getByText('Respuesta directa')).toBeInTheDocument();
      expect(screen.getByText(guide.directAnswer)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Preguntas frecuentes' })).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Guías relacionadas' })).toBeInTheDocument();
      const breadcrumbs = container.querySelector('nav[aria-label="Migas de pan"]');
      expect(breadcrumbs).not.toBeNull();
      expect(breadcrumbs?.textContent).toContain(getGuideShortTitle(guide));
      const guidesNavLink = container.querySelector('header a[href="/guias"]');
      expect(guidesNavLink).not.toHaveAttribute('aria-current');
      expect(guidesNavLink?.className).toContain('text-slate-300');

      for (const faq of guide.faqs) {
        expect(screen.getByRole('heading', { level: 3, name: faq.q })).toBeInTheDocument();
        expect(screen.getByText(faq.a)).toBeInTheDocument();
      }
      for (const relatedSlug of guide.relatedSlugs) {
        expect(container.querySelector(`a[href="/guias/${relatedSlug}"]`)).not.toBeNull();
        expect(container.textContent).toContain(getGuideShortTitle(GUIDES_BY_SLUG[relatedSlug]));
      }
      expect(container.querySelector(`a[href="${guide.cta.primaryHref}"]`)).not.toBeNull();
      expect(container.querySelector(`a[href="${guide.cta.secondaryHref}"]`)).not.toBeNull();
      expect(container.querySelector('footer')).not.toBeNull();

      const text = container.textContent ?? '';
      for (const pattern of RETIRED_PRICES_OR_FORBIDDEN_CLAIMS) {
        expect(text).not.toMatch(pattern);
      }
    }
  );

  it('uses a light link tone for the mailto link in the dark CTA box', () => {
    const { container } = render(
      <ClassroomPathGuideDetailPage
        slug="alternativa-open-source-europea-filtro-web-escolar"
        onNavigateToLogin={vi.fn()}
      />
    );

    const ctaMailto = container.querySelector('section.mt-16.rounded-2xl a[href^="mailto:"]');
    expect(ctaMailto).not.toBeNull();
    expect(ctaMailto?.className).toContain('text-sky-300');
    expect(ctaMailto?.className).not.toContain('text-sky-700');
  });

  it('renders a sober not-found view for an unknown slug', () => {
    const { container } = render(
      <ClassroomPathGuideDetailPage slug="no-existe" onNavigateToLogin={vi.fn()} />
    );

    expect(screen.getByRole('heading', { name: 'Guía no encontrada' })).toBeInTheDocument();
    expect(container.querySelector('a[href="/guias"]')).not.toBeNull();
    expect(container.querySelector('a[href="/"]')).not.toBeNull();
  });
});
