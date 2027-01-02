import { fireEvent, render, screen, within } from '@testing-library/react';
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

  it('renders the header without a pricing self-link and with a visible free classroom button', () => {
    const onNavigateToLogin = vi.fn();

    render(
      <div>
        <PricingPageHeader onNavigateToLogin={onNavigateToLogin} />
        <PricingContactSection onNavigateToLogin={onNavigateToLogin} />
      </div>
    );

    const header = document.querySelector('header') as HTMLElement;
    expect(within(header).getByRole('link', { name: 'Inicio' })).toHaveAttribute('href', '/');
    fireEvent.click(within(header).getByText('Iniciar sesión'));
    expect(onNavigateToLogin).toHaveBeenCalledTimes(1);
    expect(within(header).queryByRole('link', { name: 'Ver precios' })).not.toBeInTheDocument();
    const freeClassroom = within(header).getByRole('link', { name: 'Pedir mi aula gratis' });
    expect(freeClassroom).toHaveAttribute('href', '/register');
    expect(freeClassroom.className).not.toMatch(/\bhidden\b/);
    expect(freeClassroom.className).toContain('whitespace-nowrap');

    expect(screen.getByText('Solicitar plan, presupuesto o demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Plan de centro o presupuesto' })).toHaveValue(
      'quote'
    );
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();

    const headerLogo = document.querySelector(
      'header img[src="/brand/classroompath-logo-mark.svg"]'
    );
    expect(headerLogo).not.toBeNull();
    expect(headerLogo).toHaveAttribute('alt', '');
    expect(document.querySelector('header svg.lucide-shield-check')).toBeNull();
  });

  it('renders the open hero, plans, FAQ and contact call to action in Spanish', () => {
    render(
      <div>
        <PricingHero />
        <PricingTiersSection />
        <PricingFaqSection />
        <PricingContactSection onNavigateToLogin={vi.fn()} />
      </div>
    );

    expect(
      screen.getByRole('heading', {
        name: 'Un precio por centro. La primera aula, gratis.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Sin puesta en marcha ni permanencia. Empieza gratis con 1 aula (hasta 30 equipos) y amplía por centro cuando lo necesites.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Ver planes' })).toHaveAttribute('href', '#pricing');
    expect(screen.queryByText('Más adelante')).not.toBeInTheDocument();

    for (const amount of ['0', '190', '350', '590']) {
      expect(
        screen.getAllByText(new RegExp(`${amount}\\s*€|€\\s*${amount}`)).length
      ).toBeGreaterThan(0);
    }
    expect(screen.getByText('Hasta 3 aulas')).toBeInTheDocument();
    expect(screen.getByText('Hasta 10 aulas')).toBeInTheDocument();
    expect(screen.getByText('Hasta 25 aulas')).toBeInTheDocument();
    expect(screen.getAllByText('Guía y soporte por correo')).toHaveLength(3);
    expect(screen.getAllByRole('link', { name: 'Solicitar plan' })).toHaveLength(3);
    for (const link of screen.getAllByRole('link', { name: 'Guía de instalación' })) {
      expect(link).toHaveAttribute('href', '/guia-instalacion.html');
    }
    expect(
      screen.getByText(/Precios sin IVA\. Un aula son hasta 30 equipos\./)
    ).toBeInTheDocument();
    expect(screen.getByText(/¿Más de 25 aulas o varios centros\?/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pide presupuesto' })).toHaveAttribute(
      'href',
      '#request'
    );
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/149\s*€/)).not.toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Dudas habituales antes de empezar' })
    ).toBeInTheDocument();
    expect(screen.getByText('¿Cómo se contrata y cómo se paga?')).toBeInTheDocument();
    expect(screen.getByText('¿Qué pasa si necesito más aulas?')).toBeInTheDocument();
    expect(screen.getByText('Solicitar plan, presupuesto o demo')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Solicita un plan, presupuesto o una demo' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Una factura al año. Sin tarjeta.')).not.toBeInTheDocument();
  });

  it('renders the open hero and plans in English', () => {
    setClassroomPathTestLocale('en');
    render(
      <div>
        <PricingHero />
        <PricingTiersSection onSelectPaidPlan={vi.fn()} />
      </div>
    );

    expect(
      screen.getByRole('heading', {
        name: 'One price per school. The first classroom is free.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'No setup fee or commitment. Start free with 1 classroom (up to 30 computers) and expand per school whenever you need.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '#pricing');
    expect(screen.getByRole('link', { name: 'Installation guide (in Spanish)' })).toHaveAttribute(
      'href',
      '/guia-instalacion.html'
    );
    expect(screen.getAllByText(/per year, per school/)).toHaveLength(3);
    expect(screen.getByText('forever')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Request plan' })).toHaveLength(3);
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'write to us' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Prices exclude VAT\./)).toBeInTheDocument();
    expect(screen.getByText(/More than 25 classrooms or several schools\?/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Request a quote' })).toHaveAttribute(
      'href',
      '#request'
    );
  });

  it('calls onSelectPaidPlan from each paid plan link without removing the #request anchor', () => {
    const onSelectPaidPlan = vi.fn();
    render(<PricingTiersSection onSelectPaidPlan={onSelectPaidPlan} />);

    const mediumPlan = screen.getByTestId('pricing-plan-medium');
    const link = within(mediumPlan).getByRole('link', { name: 'Solicitar plan' });
    expect(link).toHaveAttribute('href', '#request');
    fireEvent.click(link);

    expect(onSelectPaidPlan).toHaveBeenCalledTimes(1);
    expect(onSelectPaidPlan.mock.calls[0]?.[0]).toMatchObject({
      id: 'medium',
      maxClassrooms: 10,
      annualPrice: 350,
    });
  });

  it('renders the closed hero and plans fallback in Spanish', () => {
    render(
      <div>
        <PricingHero paidPlansOpen={false} />
        <PricingTiersSection paidPlansOpen={false} />
      </div>
    );

    expect(screen.getByRole('heading', { name: 'La primera aula, gratis.' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Un aula gratis ahora. Más aulas, próximamente.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes ofrecerán el mismo filtrado y panel de gestión. Los planes con más aulas añadirán soporte por correo.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText('Un aula por centro, hasta 30 equipos, sin coste y sin fecha de fin.')
    ).toBeInTheDocument();
    expect(screen.getAllByText('Próximamente')).toHaveLength(3);
    for (const amount of ['0', '190', '350', '590']) {
      expect(
        screen.getAllByText(new RegExp(`${amount}\\s*€|€\\s*${amount}`)).length
      ).toBeGreaterThan(0);
    }
    expect(screen.queryByRole('link', { name: 'Crear cuenta' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Solicitar plan' })).not.toBeInTheDocument();
    expect(screen.getByText(/Precios orientativos sin IVA\./)).toBeInTheDocument();
    expect(screen.getByText(/¿Más de 25 aulas o varios centros\?/)).toBeInTheDocument();
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(document.querySelector('a[href="#calculator"]')).toBeNull();
    expect(document.querySelector('a[href="#activation"]')).toBeNull();
    expect(document.querySelector('a[href="/#centros-publicos"]')).toBeNull();
  });

  it('renders the closed plans fallback in English', () => {
    setClassroomPathTestLocale('en');
    render(<PricingTiersSection paidPlansOpen={false} />);

    expect(screen.getByText('Free classroom')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'One free classroom now. More classrooms soon.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'All plans will offer the same filtering and management panel. Plans with more classrooms will add email support.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText('Coming soon')).toHaveLength(3);
    expect(screen.queryByText('Later')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.getByText(/Indicative prices exclude VAT\./)).toBeInTheDocument();
    expect(screen.getByText(/More than 25 classrooms or several schools\?/)).toBeInTheDocument();
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
  });
});
