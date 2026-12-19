import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AuthSplitLayout } from '../AuthSplitLayout';

describe('AuthSplitLayout', () => {
  it('renders the shared hero and injected content', () => {
    render(
      <AuthSplitLayout heroTitle="Iniciar sesión">
        <div>Contenido de prueba</div>
      </AuthSplitLayout>
    );

    expect(screen.getByRole('img', { name: 'ClassroomPath' })).toHaveAttribute(
      'src',
      '/brand/classroompath-logo-horizontal.svg'
    );
    expect(screen.getByRole('heading', { name: 'Iniciar sesión' })).toBeInTheDocument();
    expect(screen.getByText('Contenido de prueba')).toBeInTheDocument();
  });
});
