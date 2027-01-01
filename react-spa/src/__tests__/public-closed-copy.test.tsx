import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setClassroomPathTestLocale } from '../test/locale';
import { ClassroomPathLandingPage } from '../views/Landing';
import { ClassroomPathPricingPage } from '../views/Pricing';

const FORBIDDEN_CLOSED_COPY = [
  /activaci[oó]n remota/i,
  /acompaña/i,
  /apoyo remoto/i,
  /soporte y acompa[iñ]amiento/i,
  /presupuest/i,
  /planes de pago/i,
  /sesi[oó]n remota/i,
  /puesta en marcha/i,
  /remote activation/i,
  /accompan/i,
  /remote support/i,
  /support and (guidance|accompan)/i,
  /quote/i,
  /paid plans/i,
  /remote session/i,
  /\bsetup\b/i,
];

describe.each(['es', 'en'] as const)('closed public copy in %s', (locale) => {
  beforeEach(() => {
    setClassroomPathTestLocale(locale);
  });

  it('landing does not promise activation, accompaniment, support, quotes or remote sessions', () => {
    const { container } = render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);
    const text = container.textContent ?? '';
    for (const pattern of FORBIDDEN_CLOSED_COPY) {
      expect(text).not.toMatch(pattern);
    }
  });

  it('pricing does not promise activation, accompaniment, support, quotes or remote sessions', () => {
    const { container } = render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);
    const text = container.textContent ?? '';
    for (const pattern of FORBIDDEN_CLOSED_COPY) {
      expect(text).not.toMatch(pattern);
    }
  });
});
