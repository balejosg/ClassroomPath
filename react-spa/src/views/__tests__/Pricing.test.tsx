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

  it('shows open request-based plans with the new prices and copy in Spanish by default', () => {
    const { container } = render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    const header = container.querySelector('header') as HTMLElement;
    expect(within(header).queryByRole('link', { name: 'Ver precios' })).not.toBeInTheDocument();
    expect(within(header).getByRole('link', { name: 'Inicio' })).toHaveAttribute('href', '/');
    expect(within(header).getByRole('link', { name: 'Iniciar sesión' })).toBeInTheDocument();
    expect(within(header).getByRole('link', { name: 'Pedir mi aula gratis' })).toHaveAttribute(
      'href',
      '/register'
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
    expect(screen.queryByText('Próximamente')).not.toBeInTheDocument();
    expect(screen.queryByText('Más adelante')).not.toBeInTheDocument();

    const freePlan = screen.getByTestId('pricing-plan-free');
    const smallPlan = screen.getByTestId('pricing-plan-small');
    const mediumPlan = screen.getByTestId('pricing-plan-medium');
    const largePlan = screen.getByTestId('pricing-plan-large');
    expect(freePlan).toHaveTextContent(/0\s*€/);
    expect(freePlan).toHaveTextContent('1 aula');
    expect(freePlan).toHaveTextContent('para siempre');
    expect(smallPlan).toHaveTextContent(/190\s*€/);
    expect(mediumPlan).toHaveTextContent(/350\s*€/);
    expect(largePlan).toHaveTextContent(/590\s*€/);
    expect(smallPlan).toHaveTextContent('Hasta 3 aulas');
    expect(mediumPlan).toHaveTextContent('Hasta 10 aulas');
    expect(largePlan).toHaveTextContent('Hasta 25 aulas');
    expect(screen.getAllByText('Guía y soporte por correo')).toHaveLength(3);
    expect(within(freePlan).getByRole('link', { name: 'Guía de instalación' })).toHaveAttribute(
      'href',
      '/guia-instalacion.html'
    );
    expect(within(freePlan).getByRole('link', { name: 'Pedir mi aula gratis' })).toHaveAttribute(
      'href',
      '/register'
    );
    for (const plan of [smallPlan, mediumPlan, largePlan]) {
      const link = within(plan).getByRole('link', { name: 'Solicitar plan' });
      expect(link).toHaveAttribute('href', '#request');
    }

    expect(
      screen.getByRole('heading', {
        name: 'Empieza con el aula gratis. Amplía por centro cuando quieras.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes incluyen el mismo filtrado y panel de gestión. Los planes de pago amplían el límite de aulas y añaden soporte por correo para incidencias del servicio.'
      )
    ).toBeInTheDocument();
    const tiersNote = screen.getByRole('link', { name: 'Pide presupuesto' }).closest('p');
    expect(tiersNote).toHaveTextContent(
      'Precios sin IVA. Un aula son hasta 30 equipos. Los planes con más aulas se confirman por correo y se abonan con una factura anual, sin tarjeta. ¿Más de 25 aulas o varios centros? Pide presupuesto.'
    );
    expect(screen.getByRole('link', { name: 'Pide presupuesto' })).toHaveAttribute(
      'href',
      '#request'
    );
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/149\s*€/)).not.toBeInTheDocument();
    expect(screen.queryByText(/290\s*€/)).not.toBeInTheDocument();
    expect(screen.queryByText(/490\s*€/)).not.toBeInTheDocument();

    expect(screen.getByText('Hasta 30 equipos por aula')).toBeInTheDocument();
    expect(screen.getByText('Listas de webs permitidas por aula y horarios')).toBeInTheDocument();
    expect(
      screen.getByText('Solicitudes de desbloqueo desde Firefox aprobadas al momento')
    ).toBeInTheDocument();
    expect(screen.getByText('Panel web para docentes y equipo TIC')).toBeInTheDocument();
    expect(
      screen.getByText('Servicio alojado en la Unión Europea, sin montar servidores')
    ).toBeInTheDocument();
    expect(screen.getByText('Guía de instalación paso a paso')).toBeInTheDocument();
    expect(
      screen.getByText('Soporte por correo para incidencias del servicio en planes de pago')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Motor OpenPath de código abierto (puedes migrar cuando quieras)')
    ).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'Lo que no incluye' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Para mantener un precio simple y asequible, ClassroomPath no incluye estos servicios.'
      )
    ).toBeInTheDocument();
    for (const item of [
      'Ver ni grabar las pantallas del alumnado',
      'Móviles, tabletas ni Chromebooks (solo ordenadores Windows y Linux)',
      'Instalación por nuestra parte ni formación presencial',
      'Soporte telefónico ni atención 24/7 (SLA)',
      'Integración con Active Directory, SAML o sistemas del centro',
      'Desarrollos a medida ni gestión multi-sede compleja',
    ]) {
      expect(screen.getByText(item)).toBeInTheDocument();
    }
    expect(
      screen.queryByText('Políticas muy personalizadas por sede o etapa')
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Se puede presupuestar aparte.')).not.toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Dudas habituales antes de empezar' })
    ).toBeInTheDocument();
    expect(screen.getByText('¿Cómo se contrata y cómo se paga?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'El aula gratis se solicita tras crear la cuenta y la activamos manualmente en 24–48 h laborables. Los planes con más aulas se confirman por correo y se pagan con una única factura anual, sin tarjeta.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Puedes solicitar la ampliación desde el panel, en Configuración, o desde el formulario de esta página. Lo confirmamos contigo por correo y las aulas que ya tienes siguen funcionando igual.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'El aula gratis incluye la guía de instalación paso a paso. Los planes de pago añaden soporte por correo para incidencias del servicio y del agente (no soporte general de la red del centro).'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Un filtro habitual intenta bloquear lo malo y siempre llega tarde. ClassroomPath funciona al revés: bloquea todo salvo las webs permitidas para cada clase, el alumno puede pedir una web desde Firefox y el profesor la aprueba en segundos desde el panel.'
      )
    ).toBeInTheDocument();

    expect(screen.getByText('Solicitar plan, presupuesto o demo')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Solicita un plan, presupuesto o una demo' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Indícanos cuántas aulas tiene tu centro y qué necesitas. Te respondemos en 24–48 h laborables.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Plan de centro o presupuesto' })).toHaveValue(
      'quote'
    );
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/crear cuenta/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Nombre')).toBeInTheDocument();
    expect(screen.getByLabelText('Centro educativo')).toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico de contacto')).toBeInTheDocument();
    expect(screen.getByLabelText('Responsable técnico (opcional)')).toBeInTheDocument();

    expectNoRemovedAnchors(container);
    expect(screen.queryByText('Calculadora')).not.toBeInTheDocument();
    expect(screen.queryByText('Campaña activa')).not.toBeInTheDocument();
    expect(screen.queryByText('Qué paso te conviene ahora')).not.toBeInTheDocument();
    expect(screen.queryByText(/Modelo comercial/i)).not.toBeInTheDocument();
  });

  it('shows the open plans and contact copy in English', () => {
    setClassroomPathTestLocale('en');
    const { container } = render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    const header = container.querySelector('header') as HTMLElement;
    expect(within(header).queryByRole('link', { name: 'See pricing' })).not.toBeInTheDocument();
    expect(within(header).getByRole('link', { name: 'Get my free classroom' })).toHaveAttribute(
      'href',
      '/register'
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
    expect(screen.queryByText('Coming soon')).not.toBeInTheDocument();
    expect(screen.queryByText('Later')).not.toBeInTheDocument();

    expect(screen.getByTestId('pricing-plan-small')).toHaveTextContent(/€\s*190|190\s*€/);
    expect(screen.getByTestId('pricing-plan-medium')).toHaveTextContent(/€\s*350|350\s*€/);
    expect(screen.getByTestId('pricing-plan-large')).toHaveTextContent(/€\s*590|590\s*€/);
    expect(screen.getAllByRole('link', { name: 'Request plan' })).toHaveLength(3);
    expect(screen.getAllByRole('link', { name: 'Get my free classroom' }).length).toBeGreaterThan(
      0
    );
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/149\s*€|€\s*149/)).not.toBeInTheDocument();

    expect(
      screen.getByRole('heading', {
        name: 'Start with the free classroom. Expand per school whenever you want.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'All plans include the same filtering and management panel. Paid plans increase the classroom limit and add email support for service issues.'
      )
    ).toBeInTheDocument();
    const tiersNote = screen.getByRole('link', { name: 'Request a quote' }).closest('p');
    expect(tiersNote).toHaveTextContent(
      'Prices exclude VAT. A classroom is up to 30 computers. Plans with more classrooms are confirmed by email and billed with one annual invoice, no card needed. More than 25 classrooms or several schools? Request a quote.'
    );
    expect(
      screen.getByText('Allowed website lists by classroom and schedules')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Unblock requests from Firefox approved right away')
    ).toBeInTheDocument();
    expect(screen.getByText('Web panel for teachers and IT staff')).toBeInTheDocument();
    expect(
      screen.getByText('Hosted in the European Union, with no servers to run')
    ).toBeInTheDocument();
    expect(screen.getByText('Email support for service issues on paid plans')).toBeInTheDocument();
    expect(
      screen.getByText('Open-source OpenPath engine (migrate whenever you want)')
    ).toBeInTheDocument();

    expect(screen.getByRole('heading', { name: 'What is not included' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'To keep pricing simple and affordable, ClassroomPath does not include these services.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Viewing or recording student screens')).toBeInTheDocument();
    expect(
      screen.getByText('Phones, tablets, or Chromebooks (Windows and Linux computers only)')
    ).toBeInTheDocument();
    expect(screen.getByText('Hands-on installation or onsite training')).toBeInTheDocument();
    expect(screen.getByText('Phone support or 24/7 SLA')).toBeInTheDocument();
    expect(
      screen.getByText('Active Directory, SAML, or school directory integration')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Custom development or complex multi-campus management')
    ).toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Common questions before getting started' })
    ).toBeInTheDocument();
    expect(screen.getByText('How do I sign up and pay?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The free classroom is requested after creating an account and activated manually within 24–48 business hours. Plans with more classrooms are confirmed by email and paid with one annual invoice, with no card.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The free classroom includes the step-by-step installation guide. Paid plans add email support for service and agent issues (not general school network IT support).'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'A typical filter tries to block bad sites and is always behind. ClassroomPath works the other way around: everything is blocked except the websites allowed for that class, students can request a site from Firefox, and the teacher approves it in seconds from the panel.'
      )
    ).toBeInTheDocument();

    expect(screen.getAllByText('Ask for a plan, quote, or demo')).toHaveLength(2);
    expect(
      screen.getByText(
        'Tell us how many classrooms your school has and what you need. We respond within 24–48 business hours.'
      )
    ).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'School plan or quote' })).toHaveValue('quote');
    expect(screen.getByRole('option', { name: 'Demo' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
  });

  it('preselects the plan classrooms and quote intent in #request when a paid plan is requested', () => {
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} />);

    for (const [planId, classrooms] of [
      ['small', 3],
      ['medium', 10],
      ['large', 25],
    ] as const) {
      const plan = screen.getByTestId(`pricing-plan-${planId}`);
      const link = within(plan).getByRole('link', { name: 'Solicitar plan' });
      expect(link).toHaveAttribute('href', '#request');
      fireEvent.click(link);

      expect(screen.getByLabelText('N.º de aulas (opcional)')).toHaveValue(classrooms);
      expect(screen.getByLabelText('¿Qué necesitas?')).toHaveValue('quote');
    }

    const classroomsInput = screen.getByLabelText('N.º de aulas (opcional)');
    fireEvent.change(classroomsInput, { target: { value: '4' } });
    expect(classroomsInput).toHaveValue(4);

    fireEvent.click(
      within(screen.getByTestId('pricing-plan-medium')).getByRole('link', {
        name: 'Solicitar plan',
      })
    );
    expect(screen.getByLabelText('N.º de aulas (opcional)')).toHaveValue(10);
    expect(screen.getByLabelText('¿Qué necesitas?')).toHaveValue('quote');
  });

  it('shows the closed paid plans fallback copy in Spanish when paid plans are closed', () => {
    const { container } = render(
      <ClassroomPathPricingPage onNavigateToLogin={vi.fn()} paidPlansOpen={false} />
    );

    expect(screen.getByRole('heading', { name: 'La primera aula, gratis.' })).toBeInTheDocument();
    expect(
      screen.getByText('Un aula por centro, hasta 30 equipos, sin coste y sin fecha de fin.')
    ).toBeInTheDocument();
    expect(screen.getAllByText('Próximamente')).toHaveLength(3);
    expect(screen.getByTestId('pricing-plan-small')).toHaveTextContent(/190\s*€/);
    expect(screen.getByTestId('pricing-plan-medium')).toHaveTextContent(/350\s*€/);
    expect(screen.getByTestId('pricing-plan-large')).toHaveTextContent(/590\s*€/);
    expect(screen.queryByRole('link', { name: 'Solicitar plan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Crear cuenta' })).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link', { name: 'Pedir mi aula gratis' })) {
      expect(link).toHaveAttribute('href', '/register');
    }

    const closedNotice = screen.getByText(/De momento solo se puede usar el aula gratis/);
    expect(closedNotice).toHaveTextContent(
      'De momento solo se puede usar el aula gratis. Los planes con más aulas todavía no están disponibles. Precios orientativos sin IVA. Si te interesan, escríbenos.'
    );
    expect(screen.getByRole('link', { name: 'escríbenos' })).toHaveAttribute('href', '#request');
    expect(screen.getByText(/¿Más de 25 aulas o varios centros\?/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pide presupuesto' })).toHaveAttribute(
      'href',
      '#request'
    );
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Un aula gratis ahora. Más aulas, próximamente.' })
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Todos los planes ofrecerán el mismo filtrado y panel de gestión. Los planes con más aulas añadirán soporte por correo.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Lo que no ofrecemos')).toBeInTheDocument();
    expect(screen.getByText('¿Cómo se contrata y cómo se paga?')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ahora no se cobra nada. Cuando se puedan contratar más aulas, será con una factura al año.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Todavía no están disponibles; escríbenos.')).toBeInTheDocument();
    expect(
      screen.getByText('El aula gratis incluye la guía de instalación paso a paso.')
    ).toBeInTheDocument();
    expect(screen.getByText('Solicitar más aulas o una demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Más aulas' })).toHaveValue('quote');
    expect(screen.queryByRole('option', { name: 'Sesión remota' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Lo que no entra en el precio/)).not.toBeInTheDocument();

    expectNoRemovedAnchors(container);
  });

  it('shows the closed paid plans fallback copy in English when paid plans are closed', () => {
    setClassroomPathTestLocale('en');
    render(<ClassroomPathPricingPage onNavigateToLogin={vi.fn()} paidPlansOpen={false} />);

    expect(
      screen.getByRole('heading', { name: 'The first classroom is free.' })
    ).toBeInTheDocument();
    expect(screen.getAllByText('Coming soon')).toHaveLength(3);
    expect(screen.queryByText('Later')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Create account' })).not.toBeInTheDocument();
    const closedNotice = screen.getByText(/For now only the free classroom can be used\./);
    expect(closedNotice).toHaveTextContent(
      'For now only the free classroom can be used. Plans with more classrooms are not available yet. Indicative prices exclude VAT. If you are interested, write to us.'
    );
    expect(screen.getByRole('link', { name: 'write to us' })).toHaveAttribute('href', '#request');
    expect(screen.getByText(/More than 25 classrooms or several schools\?/)).toBeInTheDocument();
    expect(screen.queryByText(/Remote session/i)).not.toBeInTheDocument();
    expect(screen.getByText('Ask for more classrooms or a demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'More classrooms' })).toHaveValue('quote');
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        'Nothing is charged right now. When more classrooms can be contracted, it will be with one invoice a year.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('They are not available yet; write to us.')).toBeInTheDocument();
    expect(
      screen.getByText('The free classroom includes the step-by-step installation guide.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'One free classroom now. More classrooms soon.' })
    ).toBeInTheDocument();
    expect(screen.getByText('What we do not offer')).toBeInTheDocument();
  });

  it('navigates to login when the access CTA is clicked', () => {
    const onNavigateToLogin = vi.fn();

    render(<ClassroomPathPricingPage onNavigateToLogin={onNavigateToLogin} />);

    fireEvent.click(screen.getByRole('link', { name: 'Iniciar sesión' }));

    expect(onNavigateToLogin).toHaveBeenCalledTimes(1);
  });
});
