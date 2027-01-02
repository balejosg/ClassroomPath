import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setClassroomPathTestLocale } from '../test/locale';
import { ClassroomPathLandingPage } from '../views/Landing';
import { ClassroomPathPricingPage } from '../views/Pricing';

const FORBIDDEN_PUBLIC_COPY = [
  /activaci[oó]n remota/i,
  /acompa(?:ñ|n)/i,
  /apoyo remoto/i,
  /soporte y acompa/i,
  /puesta en marcha/i,
  /sesi[oó]n remota/i,
  /m[aá]s adelante/i,
  /a[uú]n no se pueden contratar/i,
  /pol[ií]ticas muy personalizadas/i,
  /evaluaci[oó]n institucional/i,
  /remote activation/i,
  /accompan/i,
  /remote support/i,
  /\bsetup\b/i,
  /remote session/i,
  /\blater\b/i,
  /cannot be contracted/i,
  /highly customized policies/i,
  /institutional evaluation/i,
];

function expectPublicCopyGuardrails(container: HTMLElement) {
  const text = (container.textContent ?? '')
    .replace(/sin puesta en marcha/gi, '')
    .replace(/\bno setup fee\b/gi, '');
  for (const pattern of FORBIDDEN_PUBLIC_COPY) {
    expect(text).not.toMatch(pattern);
  }
}

describe.each(['es', 'en'] as const)('public copy guardrails in %s', (locale) => {
  beforeEach(() => {
    setClassroomPathTestLocale(locale);
  });

  it('landing never shows obsolete activation, accompaniment, support or closed-plan copy', () => {
    const { container } = render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);
    expectPublicCopyGuardrails(container);
  });

  it('pricing never shows obsolete activation, accompaniment, support or closed-plan copy', () => {
    const { container } = render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);
    expectPublicCopyGuardrails(container);
  });
});

describe('pricing open-plan guardrails', () => {
  it('shows VAT and the more-than-25 classrooms exit in Spanish', () => {
    setClassroomPathTestLocale('es');
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    const text = document.body.textContent ?? '';
    expect(text).toMatch(/Precios sin IVA/);
    expect(text).toContain('¿Más de 25 aulas o varios centros?');
    expect(screen.getByRole('link', { name: 'Pide presupuesto' })).toHaveAttribute(
      'href',
      '#request'
    );
  });

  it('shows VAT and the more-than-25 classrooms exit in English', () => {
    setClassroomPathTestLocale('en');
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    const text = document.body.textContent ?? '';
    expect(text).toMatch(/VAT/);
    expect(text).toContain('More than 25 classrooms or several schools?');
    expect(screen.getByRole('link', { name: 'Request a quote' })).toHaveAttribute(
      'href',
      '#request'
    );
  });
});
