import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ClassroomPathPricingPage } from '../Pricing';
import { setClassroomPathTestLocale } from '../../test/locale';

function expectNoRemovedAnchors(container: HTMLElement) {
  for (const selector of [
    'a[href="#calculator"]',
    'a[href="#activation"]',
    'a[href="/#centros-publicos"]',
    'a[href*="centros-publicos"]',
    '#calculator',
    '#activation',
  ]) {
    expect(container.querySelector(selector)).toBeNull();
  }
}

describe('ClassroomPathPricingPage', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
  });

  it('shows only the free classroom as available while paid plans are closed in Spanish', () => {
    const { container } = render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'La primera aula, gratis.' })).toBeInTheDocument();
    expect(
      screen.getByText('Un aula por centro, hasta 30 equipos, sin coste y sin fecha de fin.')
    ).toBeInTheDocument();
    expect(screen.getByText('Aula gratis')).toBeInTheDocument();
    expect(screen.getByText('Centro pequeño')).toBeInTheDocument();
    expect(screen.getByText('Centro mediano')).toBeInTheDocument();
    expect(screen.getByText('Centro grande')).toBeInTheDocument();
    expect(screen.getAllByText('Más adelante')).toHaveLength(3);

    const smallPlan = screen.getByTestId('pricing-plan-small');
    expect(smallPlan).toHaveTextContent(/149\s*€/);
    expect(screen.getAllByText(/149\s*€/)).toHaveLength(1);
    expect(screen.getByTestId('pricing-plan-medium')).toHaveTextContent(/290\s*€/);
    expect(screen.getByTestId('pricing-plan-large')).toHaveTextContent(/490\s*€/);
    expect(screen.queryByRole('link', { name: 'Crear cuenta' })).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Pedir mi aula gratis' })) {
      expect(link).toHaveAttribute('href', '/register');
    }

    const closedNotice = screen.getByText(/De momento solo se puede usar el aula gratis/);
    expect(closedNotice).toHaveTextContent(
      'De momento solo se puede usar el aula gratis. Los planes con más aulas aún no se pueden contratar; los precios son orientativos. Si te interesan, escríbenos.'
    );
    expect(screen.getByRole('link', { name: 'escríbenos' })).toHaveAttribute('href', '#request');

    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/contratar cuota anual/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/890/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\b55\b/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\b45\b/)).not.toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Un aula gratis ahora. Más aulas, más adelante.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes tendrán el mismo servicio. Solo cambiará el número de aulas.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Lo que no ofrecemos')).toBeInTheDocument();
    expect(
      screen.getByText('De momento ClassroomPath no incluye nada de esto.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Cuéntanos qué necesitas y cuántas aulas tiene tu centro. Respondemos en 48 h.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Ayuda por correo en los planes de pago')).not.toBeInTheDocument();
    expect(screen.queryByText('Lo que no entra en el precio')).not.toBeInTheDocument();
    expect(screen.queryByText('Se puede presupuestar aparte.')).not.toBeInTheDocument();

    expect(screen.getByText('¿Cómo se paga?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ahora no se cobra nada. Cuando se puedan contratar más aulas, será con una factura al año.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText(/factura/i)).toHaveLength(1);
    expect(screen.getByText('Aún no se pueden contratar; escríbenos.')).toBeInTheDocument();
    expect(screen.getByText('Incluye la guía de instalación.')).toBeInTheDocument();

    for (const link of screen.getAllByRole('link', { name: 'Guía de instalación' })) {
      expect(link).toHaveAttribute('href', '/guia-instalacion.html');
    }
    expect(screen.getByText('Solicitar más aulas o una demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Más aulas' })).toHaveValue('quote');
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
    expect(screen.getByLabelText('Centro educativo')).toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico de contacto')).toBeInTheDocument();
    expect(screen.getByLabelText('Responsable técnico (opcional)')).toBeInTheDocument();
    expect(screen.queryByLabelText(/socio de implantación/i)).not.toBeInTheDocument();

    expectNoRemovedAnchors(container);
    expect(screen.queryByText('Calculadora')).not.toBeInTheDocument();
    expect(screen.queryByText('Campaña activa')).not.toBeInTheDocument();
    expect(screen.queryByText('Qué paso te conviene ahora')).not.toBeInTheDocument();
    expect(screen.queryByText(/Modelo comercial/i)).not.toBeInTheDocument();
  });

  it('shows the closed paid plans copy in English', () => {
    setClassroomPathTestLocale('en');
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    expect(
      screen.getByRole('heading', { name: 'The first classroom is free.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'One classroom per school, up to 30 computers, at no cost and with no end date.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByText('Later')).toHaveLength(3);
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.getByText(/For now only the free classroom can be used\./)).toHaveTextContent(
      'For now only the free classroom can be used. Plans with more classrooms cannot be contracted yet; prices are indicative. If you are interested, write to us.'
    );
    expect(screen.getByRole('link', { name: 'write to us' })).toHaveAttribute('href', '#request');
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
    expect(screen.getByText('Ask for more classrooms or a demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'More classrooms' })).toHaveValue('quote');
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Nothing is charged right now. When more classrooms can be contracted, it will be with one invoice a year.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('It includes the installation guide.')).toBeInTheDocument();
    expect(screen.getByText('They cannot be contracted yet; write to us.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'One free classroom now. More classrooms later.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'All plans will have the same service. Only the number of classrooms will change.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('What we do not offer')).toBeInTheDocument();
    expect(
      screen.getByText('For now ClassroomPath does not include any of this.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Tell us what you need and how many classrooms your school has. We respond within 48 h.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Email help on paid plans')).not.toBeInTheDocument();
    expect(screen.queryByText('What is not part of the price')).not.toBeInTheDocument();
    expect(screen.queryByText('It can be quoted separately.')).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('link', { name: 'Installation guide (in Spanish)' }).length
    ).toBeGreaterThan(0);
  });

  it('shows the full plans, remote session and paid CTAs when paid plans are open in Spanish', () => {
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} paidPlansOpen />);

    expect(
      screen.getByRole('heading', {
        name: 'Un precio por centro. La primera aula, gratis.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Sin puesta en marcha ni permanencia. Con 10 aulas pagas 290 € al año: menos de 1 € por equipo.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Más adelante')).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Crear cuenta' })) {
      expect(link).toHaveAttribute('href', '/register');
    }
    expect(
      screen.getByText(/¿Prefieres que te acompañemos\? Sesión remota con tu equipo TIC: 149\s*€\./)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/IVA no incluido\. Un aula son hasta 30 equipos\..*¿Más de 25 aulas/)
    ).toBeInTheDocument();
    expect(screen.getByText('Solicitar presupuesto, sesión remota o demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Sesión remota' })).toHaveValue('remoteActivation');
    expect(
      screen.getByText(
        'Puedes pedir la ampliación desde el panel, en Configuración. Las aulas que ya tienes siguen funcionando igual.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'La guía de instalación está incluida para todos. Los planes de pago incluyen además ayuda por correo. La sesión remota se paga aparte.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Una factura al año. Sin tarjeta.')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Elige cuántas aulas necesitas' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes incluyen el mismo servicio. Solo cambia el número de aulas que puedes crear.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Ayuda por correo en los planes de pago')).toBeInTheDocument();
    expect(screen.getByText('Lo que no entra en el precio')).toBeInTheDocument();
    expect(screen.getByText('Se puede presupuestar aparte.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Cuéntanos cuántas aulas necesitas, quién coordina la parte técnica y qué necesitas: presupuesto, sesión remota o una demo. Respondemos en 48 h.'
      )
    ).toBeInTheDocument();
  });

  it('shows the open-plans copy in English', () => {
    setClassroomPathTestLocale('en');
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} paidPlansOpen />);

    expect(
      screen.getByRole('heading', {
        name: 'One price per school. The first classroom is free.',
      })
    ).toBeInTheDocument();
    expect(screen.getByText(/No setup fee or commitment/)).toBeInTheDocument();
    expect(screen.queryByText('Later')).not.toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Create account' }).length).toBe(3);
    expect(
      screen.getByText(/Remote session with your IT team: (€149|149\s*€)/)
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Remote session' })).toHaveValue('remoteActivation');
    expect(screen.getByText('Ask for a quote, remote session, or demo')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Choose how many classrooms you need' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'All plans include the same service. Only the number of classrooms you can create changes.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Email help on paid plans')).toBeInTheDocument();
    expect(screen.getByText('What is not part of the price')).toBeInTheDocument();
    expect(screen.getByText('It can be quoted separately.')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Tell us how many classrooms you need, who coordinates the technical side, and whether you need a quote, a remote session, or a demo. We respond within 48 h.'
      )
    ).toBeInTheDocument();
  });

  it('navigates to login when the access CTA is clicked', () => {
    const onNavigateToLogin = vi.fn();

    render(<ClassroomPathPricingPage onNavigateToLogin={onNavigateToLogin} />);

    fireEvent.click(screen.getByRole('link', { name: 'Iniciar sesión' }));

    expect(onNavigateToLogin).toHaveBeenCalledTimes(1);
  });
});
