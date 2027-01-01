import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ClassroomPathLandingPage } from '../Landing';
import { CLASSROOMPATH_PRODUCT_SCREENS } from '../../brand-assets';
import { setClassroomPathTestLocale } from '../../test/locale';

describe('ClassroomPathLandingPage', () => {
  it('renders the new landing hero, trust line, and CTA hierarchy', () => {
    render(<ClassroomPathLandingPage onNavigateToLogin={vi.fn()} />);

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
        'Up to 30 computers per classroom · remote support for school IT · auditable open source'
      )
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Calculate price' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Request activation' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Request demo' })).not.toBeInTheDocument();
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

    expect(screen.getByText('Request a quote, activation, or demo')).toBeInTheDocument();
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
