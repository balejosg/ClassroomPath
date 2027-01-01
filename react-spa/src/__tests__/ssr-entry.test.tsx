import { describe, expect, it } from 'vitest';

import { renderPublicPage } from '../ssr-entry';

describe('renderPublicPage', () => {
  it('renders metadata and HTML for landing', () => {
    const rendered = renderPublicPage({ pathname: '/', locale: 'en-US' });

    expect(rendered).not.toBeNull();
    expect(rendered?.canonicalPath).toBe('/');
    expect(rendered?.lang).toBe('en');
    expect(rendered?.hydrationLocale).toBe('en');
    expect(rendered?.title).toBe('Classroom web filtering | ClassroomPath');
    expect(rendered?.description).toBe(
      'Control what opens and what gets blocked in each classroom. Managed service on OpenPath, with a free classroom for up to 30 computers and no end date.'
    );
    expect(rendered?.appHtml).toContain('Decide what Internet reaches each classroom');
  });

  it('renders metadata and HTML for pricing', () => {
    const rendered = renderPublicPage({ pathname: '/pricing', locale: 'es-ES' });

    expect(rendered).not.toBeNull();
    expect(rendered?.canonicalPath).toBe('/pricing');
    expect(rendered?.lang).toBe('es');
    expect(rendered?.title).toBe('Precios para centros educativos | ClassroomPath');
    expect(rendered?.description).toBe(
      'Un aula gratis por centro, hasta 30 equipos, sin coste y sin fecha de fin.'
    );
    expect(rendered?.appHtml).toContain('La primera aula, gratis.');
    expect(rendered?.appHtml).not.toContain('Sesión remota');
  });

  it('renders the open paid plans metadata and HTML when paidPlansOpen is true', () => {
    const pricing = renderPublicPage({ pathname: '/pricing', locale: 'es', paidPlansOpen: true });
    expect(pricing?.description).toBe(
      'Un precio por centro y la primera aula gratis. Sin puesta en marcha ni permanencia.'
    );
    expect(pricing?.appHtml).toContain('Un precio por centro. La primera aula, gratis.');
    expect(pricing?.appHtml).toContain('Sesión remota');

    const landing = renderPublicPage({ pathname: '/', locale: 'en', paidPlansOpen: true });
    expect(landing?.description).toBe(
      'Control what opens and what gets blocked in each classroom. Managed service on OpenPath, one price per school, and the first classroom free.'
    );
    expect(landing?.appHtml).toContain('one price per school');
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
});
