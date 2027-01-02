import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ClassroomPathLandingPage } from '../Landing';
import { CLASSROOMPATH_PRODUCT_SCREENS } from '../../brand-assets';
import { setClassroomPathTestLocale } from '../../test/locale';

describe('ClassroomPathLandingPage', () => {
  it('renders the free-classroom hero, trust line, and CTA hierarchy when paid plans are closed', () => {
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} paidPlansOpen={false} />);

    expect(
      screen.getByRole('heading', {
        name: 'Decide what Internet reaches each classroom, without adding more work for the IT team.',
      })
    ).toBeInTheDocument();
    expect(
      screen.getByText('Web filtering by classroom · managed service on OpenPath')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Up to 30 computers per classroom · free classroom with no end date · auditable open source'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Start with the free classroom')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The free classroom includes up to 30 computers, at no cost and with no end date.'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'See pricing' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Get my free classroom' }).length).toBeGreaterThan(
      0
    );
    for (const link of screen.getAllByRole('link', { name: 'Get my free classroom' })) {
      expect(link).toHaveAttribute('href', '/register');
    }
    expect(screen.queryByRole('link', { name: 'Request demo' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Initial access for public schools/)).not.toBeInTheDocument();

    expect(
      screen.getByText('Your school installs it, with a step-by-step guide')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'One installer for each computer and a guide in Spanish. No changes are needed on the school network.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'We maintain the service. You can audit the code and migrate if you ever need to.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Your IT team installs the first computer')).toBeInTheDocument();
    expect(
      screen.getByText(
        'With the guide, create the classroom, install a test computer, and check that everything works before continuing with the rest.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Install it with your own resources, without depending on a heavy provider-led implementation.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'The school installs it with the guide. Start with one computer and continue with the rest when you check that it works.'
      )
    ).toBeInTheDocument();
  });

  it('renders the full price-per-school landing copy by default', () => {
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

    expect(
      screen.getByText(
        'Up to 30 computers per classroom · one price per school · auditable open source'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('One price per school, not loose licenses')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The school pays one yearly price per school, with the first classroom free.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Ask for a plan, quote, or demo')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'School plan or quote' })).toHaveValue('quote');
    expect(screen.queryByRole('option', { name: 'Remote session' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Your school installs it, with a step-by-step guide')
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'One installer for each computer and a guide in Spanish. No changes are needed on the school network.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Your IT team installs the first computer')).toBeInTheDocument();
  });

  it('does not keep the old public campaign section or anchors', () => {
    const { container } = render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

    expect(container.querySelector('#centros-publicos')).toBeNull();
    expect(container.querySelector('a[href*="centros-publicos"]')).toBeNull();
    expect(screen.queryByText(/Campaña activa/)).not.toBeInTheDocument();
  });

  it('keeps landing copy free of paid-plan promises while paid plans are closed', () => {
    setClassroomPathTestLocale('es');
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} paidPlansOpen={false} />);

    expect(screen.getByText('Empieza con el aula gratis')).toBeInTheDocument();
    expect(
      screen.getByText('El aula gratis incluye hasta 30 equipos, sin coste y sin fecha de fin.')
    ).toBeInTheDocument();
    expect(screen.getByText('Solicitar más aulas o una demo')).toBeInTheDocument();
    expect(screen.getByText('Lo instala tu centro, con una guía paso a paso')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Un instalador para cada equipo y una guía en español. No hay que montar nada en la red del centro.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Nosotros mantenemos el servicio. Tú puedes auditar el código y migrar si algún día lo necesitas.'
      )
    ).toBeInTheDocument();
    expect(screen.getByText('Tu equipo TIC instala el primer equipo')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Con la guía crea el aula, instala un equipo de prueba y comprueba que todo va bien antes de seguir con el resto.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Instalarlo con tus propios medios, sin depender de una implantación pesada por parte del proveedor.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Lo instala el centro con la guía. Empieza por un equipo y sigue con el resto cuando compruebes que va bien.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sesión remota/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/factura/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/149\s*€/)).not.toBeInTheDocument();
  });

  it('renders the new positioning, practical flow, and fit sections', () => {
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

    expect(
      screen.getByRole('heading', { name: 'We do not sell more screen time.' })
    ).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'How it works in practice' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'What each profile gains' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'ClassroomPath fits if your school needs...' })
    ).toBeInTheDocument();
    expect(screen.queryByText('Ruta recomendada')).not.toBeInTheDocument();
    expect(screen.queryByText(/No añadimos otra capa de ruido/i)).not.toBeInTheDocument();
  });

  it('renders the broadened final request section', () => {
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

    expect(screen.getByText('Ask for a plan, quote, or demo')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: 'Coordinate the next step with your IT team' })
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    expect(screen.getByLabelText('School')).toBeInTheDocument();
    expect(screen.getByLabelText('Contact email')).toBeInTheDocument();
    expect(screen.getByLabelText('Technical owner (optional)')).toBeInTheDocument();
  });

  it('shows the brand mark in the header instead of the old blue shield box', () => {
    const { container } = render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

    const header = container.querySelector('header');
    const logo = header?.querySelector('img[src="/brand/classroompath-logo-mark.svg"]');
    expect(logo).not.toBeNull();
    expect(logo).toHaveAttribute('alt', '');
    expect(logo).toHaveAttribute('width');
    expect(logo).toHaveAttribute('height');
    expect(header?.querySelector('svg.lucide-shield-check')).toBeNull();
  });

  it.each([
    [
      'es',
      {
        studentLabel: 'El alumno',
        studentTitle: 'Lo que ve cuando una web no está permitida',
        studentBody:
          'Un aviso claro y un botón para pedirla. La petición te llega al panel y decides tú.',
        oldCardLabel: 'Servicio gestionado sobre OpenPath',
      },
    ],
    [
      'en',
      {
        studentLabel: 'The student',
        studentTitle: 'What they see when a site is not allowed',
        studentBody:
          'A clear notice and a button to ask for it. The request reaches your dashboard and you decide.',
        oldCardLabel: 'Managed service on OpenPath',
      },
    ],
  ] as const)(
    'renders the localized hero scene, practical steps and student section in %s',
    (locale, expected) => {
      setClassroomPathTestLocale(locale);
      const { container } = render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);
      const screens = CLASSROOMPATH_PRODUCT_SCREENS[locale];
      const localizedImages = [...container.querySelectorAll('img')].filter((image) =>
        (image.getAttribute('src') ?? '').startsWith('/brand/screens/')
      );
      const sources = localizedImages.map((image) => image.getAttribute('src'));

      expect(sources).toContain(screens.teacherPanel.src);
      expect(sources).toContain(screens.request.src);
      expect(sources).toContain(screens.allowedSites.src);
      expect(sources).toContain(screens.classrooms.src);
      expect(sources).toContain(screens.blockedPageNarrow.src);
      const pictureSource = container.querySelector('picture source');
      expect(pictureSource).toHaveAttribute('srcset', screens.blockedPage.src);
      expect(pictureSource).toHaveAttribute('width', String(screens.blockedPage.width));
      expect(pictureSource).toHaveAttribute('height', String(screens.blockedPage.height));
      expect(
        localizedImages.find((image) => image.getAttribute('src') === screens.teacherPanel.src)
      ).toHaveAttribute('loading', 'eager');
      for (const image of localizedImages) {
        expect(image).toHaveAttribute('alt');
        expect(image.getAttribute('alt')).not.toBe('');
        expect(image).toHaveAttribute('width');
        expect(image).toHaveAttribute('height');
      }
      for (const image of localizedImages.filter(
        (image) =>
          image.getAttribute('src') !== screens.teacherPanel.src &&
          image.getAttribute('src') !== screens.request.src
      )) {
        expect(image).toHaveAttribute('loading', 'lazy');
      }
      expect(
        localizedImages
          .filter((image) => image.getAttribute('src') === screens.request.src)
          .map((image) => image.getAttribute('loading'))
          .sort()
      ).toEqual(['eager', 'lazy']);

      expect(screen.getByText(expected.studentLabel)).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: expected.studentTitle })).toBeInTheDocument();
      expect(screen.getByText(expected.studentBody)).toBeInTheDocument();
      expect(screen.queryByText(expected.oldCardLabel, { exact: true })).toBeNull();
    }
  );

  it('navigates to login when the access CTA is clicked', () => {
    const onNavigateToLogin = vi.fn();

    render(<ClassroomPathLandingPage onNavigateToLogin={onNavigateToLogin} />);

    fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));

    expect(onNavigateToLogin).toHaveBeenCalledTimes(1);
  });
});
