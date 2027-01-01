import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  PricingContactSection,
  PricingFaqSection,
  PricingHero,
  PricingPageHeader,
  PricingTiersSection,
} from '../PricingPageSections';
import { setClassroomPathTestLocale } from '../../../test/locale';

describe('PricingPageSections', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
  });

  it('renders the header and closed contact CTA through extracted sections', () => {
    const onNavigateToLogin = vi.fn();

    render(
      <div>
        <PricingPageHeader onNavigateToLogin={onNavigateToLogin} />
        <PricingContactSection onNavigateToLogin={onNavigateToLogin} />
      </div>
    );

    fireEvent.click(screen.getAllByText('Iniciar sesión')[0] as HTMLElement);
    expect(onNavigateToLogin).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Solicitar más aulas o una demo')).toBeInTheDocument();
    expect(
      screen.queryByText('Solicitar presupuesto, sesión remota o demo')
    ).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Más aulas' })).toHaveValue('quote');
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver precios' })).toHaveAttribute('href', '/pricing');
    expect(screen.getByRole('link', { name: 'Pedir mi aula gratis' })).toHaveAttribute(
      'href',
      '/register'
    );

    const headerLogo = document.querySelector(
      'header img[src="/brand/classroompath-logo-mark.svg"]'
    );
    expect(headerLogo).not.toBeNull();
    expect(headerLogo).toHaveAttribute('alt', '');
    expect(document.querySelector('header svg.lucide-shield-check')).toBeNull();
  });

  it('renders the closed hero and plans in Spanish', () => {
    render(
      <div>
        <PricingHero />
        <PricingTiersSection />
      </div>
    );

    expect(screen.getByRole('heading', { name: 'La primera aula, gratis.' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Un aula gratis ahora. Más aulas, más adelante.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes tendrán el mismo servicio. Solo cambiará el número de aulas.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('Un aula por centro, hasta 30 equipos, sin coste y sin fecha de fin.')
    ).toBeInTheDocument();
    expect(screen.getByText('Aula gratis')).toBeInTheDocument();
    expect(screen.getByText('Centro pequeño')).toBeInTheDocument();
    expect(screen.getByText('Centro mediano')).toBeInTheDocument();
    expect(screen.getByText('Centro grande')).toBeInTheDocument();
    expect(screen.getAllByText('Más adelante')).toHaveLength(3);

    for (const amount of ['0', '149', '290', '490']) {
      expect(
        screen.getAllByText(new RegExp(`${amount}\\s*€|€\\s*${amount}`)).length
      ).toBeGreaterThan(0);
    }
    expect(screen.getByText('Hasta 3 aulas')).toBeInTheDocument();
    expect(screen.getByText('Hasta 10 aulas')).toBeInTheDocument();
    expect(screen.getByText('Hasta 25 aulas')).toBeInTheDocument();
    expect(screen.getAllByText('Guía y ayuda por correo')).toHaveLength(3);
    expect(screen.getByRole('link', { name: 'Guía de instalación' })).toHaveAttribute(
      'href',
      '/guia-instalacion.html'
    );
    expect(screen.getByRole('link', { name: 'escríbenos' })).toHaveAttribute('href', '#request');
    expect(screen.getByText(/De momento solo se puede usar el aula gratis/)).toHaveTextContent(
      'De momento solo se puede usar el aula gratis. Los planes con más aulas aún no se pueden contratar; los precios son orientativos. Si te interesan, escríbenos.'
    );
    expect(screen.queryByRole('link', { name: 'Crear cuenta' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(document.querySelector('a[href="#calculator"]')).toBeNull();
    expect(document.querySelector('a[href="#activation"]')).toBeNull();
    expect(document.querySelector('a[href="/#centros-publicos"]')).toBeNull();
  });

  it('renders closed plans in English with the Spanish-guide note', () => {
    setClassroomPathTestLocale('en');
    render(<PricingTiersSection />);

    expect(screen.getByText('Free classroom')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'One free classroom now. More classrooms later.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'All plans will have the same service. Only the number of classrooms will change.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Small school')).toBeInTheDocument();
    expect(screen.getByText('Medium school')).toBeInTheDocument();
    expect(screen.getByText('Large school')).toBeInTheDocument();
    expect(screen.getAllByText('Later')).toHaveLength(3);
    expect(screen.getByRole('link', { name: 'Installation guide (in Spanish)' })).toHaveAttribute(
      'href',
      '/guia-instalacion.html'
    );
    expect(screen.getAllByText(/per year, per school/)).toHaveLength(3);
    expect(screen.getByText('forever')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'write to us' })).toHaveAttribute('href', '#request');
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
  });

  it('renders the open hero, plans and remote session when paid plans are open', () => {
    render(
      <div>
        <PricingHero paidPlansOpen />
        <PricingTiersSection paidPlansOpen />
        <PricingFaqSection paidPlansOpen />
        <PricingContactSection onNavigateToLogin={vi.fn()} paidPlansOpen />
      </div>
    );

    expect(
      screen.getByRole('heading', {
        name: 'Un precio por centro. La primera aula, gratis.',
      })
    ).toBeInTheDocument();
    expect(screen.queryByText('Más adelante')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Crear cuenta' })).toHaveLength(3);
    expect(screen.getByText(/Sesión remota con tu equipo TIC: 149\s*€\./)).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Sesión remota' })).toHaveValue('remoteActivation');
    expect(screen.getByText('Solicitar presupuesto, sesión remota o demo')).toBeInTheDocument();
    expect(screen.getByText('Una factura al año. Sin tarjeta.')).toBeInTheDocument();
  });
});
