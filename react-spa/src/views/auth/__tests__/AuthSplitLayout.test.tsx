import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { CLASSROOMPATH_BRAND_ASSETS, CLASSROOMPATH_PRODUCT_SCREENS } from '../../../brand-assets';
import { setClassroomPathTestLocale } from '../../../test/locale';
import { AuthSplitLayout } from '../AuthSplitLayout';

describe('AuthSplitLayout', () => {
  it('renders the shared hero, decorative product scene, and injected content', () => {
    setClassroomPathTestLocale('es');
    const { container } = render(
      <AuthSplitLayout heroTitle="Iniciar sesión">
        <div>Contenido de prueba</div>
      </AuthSplitLayout>
    );

    expect(screen.getByRole('img', { name: 'ClassroomPath' })).toHaveAttribute(
      'src',
      CLASSROOMPATH_BRAND_ASSETS.logoHorizontal
    );
    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument();
    expect(screen.getByText('Contenido de prueba')).toBeInTheDocument();

    expect(container.querySelector('img[src*="auth-hero"]')).toBeNull();
    const screens = CLASSROOMPATH_PRODUCT_SCREENS.es;
    const sceneImages = [...container.querySelectorAll('img')].filter((image) =>
      [screens.teacherPanel.src, screens.request.src].includes(image.getAttribute('src') ?? '')
    );
    expect(sceneImages.map((image) => image.getAttribute('src'))).toEqual([
      screens.teacherPanel.src,
      screens.request.src,
    ]);
    for (const image of sceneImages) {
      expect(image).toHaveAttribute('alt', '');
      expect(image).toHaveAttribute('width');
      expect(image).toHaveAttribute('height');
      expect(image).toHaveAttribute('loading', 'lazy');
    }
  });
});
