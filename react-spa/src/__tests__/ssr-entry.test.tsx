import { describe, expect, it } from 'vitest';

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
});
