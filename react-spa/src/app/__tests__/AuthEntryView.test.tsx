import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { AuthEntryView } from '../AuthEntryView';

vi.mock('../../views/Login', () => ({
  Login: ({
    onLogin,
    onNavigateToRegister,
    onNavigateToResetPassword,
  }: {
    onLogin: () => void;
    onNavigateToRegister: () => void;
    onNavigateToResetPassword: () => void;
  }) => (
    <div>
      <div>Login View</div>
      <button onClick={onLogin}>Loguear</button>
      <button onClick={onNavigateToRegister}>Ir a registro</button>
      <button onClick={onNavigateToResetPassword}>Ir a recovery</button>
    </div>
  ),
}));

vi.mock('../../views/Register', () => ({
  Register: ({ onLoginClick }: { onLoginClick: () => void }) => (
    <button onClick={onLoginClick}>Volver desde registro</button>
  ),
}));

vi.mock('../../views/ResetPassword', () => ({
  ResetPassword: ({ onLoginClick }: { onLoginClick: () => void }) => (
    <button onClick={onLoginClick}>Volver desde reset</button>
  ),
}));

vi.mock('../../views/AcceptInvitation', () => ({
  AcceptInvitation: ({
    onLoginClick,
    onSuccess,
  }: {
    onLoginClick: () => void;
    onSuccess: () => void;
  }) => (
    <div>
      <button onClick={onLoginClick}>Volver desde invitacion</button>
      <button onClick={onSuccess}>Aceptar invitacion</button>
    </div>
  ),
}));

vi.mock('../../views/Landing', () => ({
  ClassroomPathLandingPage: ({ onNavigateToLogin }: { onNavigateToLogin: () => void }) => (
    <button onClick={onNavigateToLogin}>Acceder desde landing</button>
  ),
}));

vi.mock('../../views/Pricing', () => ({
  ClassroomPathPricingPage: ({ onNavigateToLogin }: { onNavigateToLogin: () => void }) => (
    <button onClick={onNavigateToLogin}>Acceder desde pricing</button>
  ),
}));

describe('AuthEntryView', () => {
  it('renders login and forwards navigation callbacks', () => {
    const onAuthenticated = vi.fn();
    const onSetAuthView = vi.fn();

    render(
      <AuthEntryView
        authView="login"
        isAuthenticated={false}
        onAuthenticated={onAuthenticated}
        onSetAuthView={onSetAuthView}
      />
    );

    expect(screen.getByText('Login View')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Loguear' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ir a registro' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ir a recovery' }));

    expect(onAuthenticated).toHaveBeenCalledTimes(1);
    expect(onSetAuthView).toHaveBeenNthCalledWith(1, 'register');
    expect(onSetAuthView).toHaveBeenNthCalledWith(2, 'reset-password');
  });

  it('returns to login from register and reset-password views', () => {
    const onSetAuthView = vi.fn();

    const { rerender } = render(
      <AuthEntryView
        authView="register"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Volver desde registro' }));

    rerender(
      <AuthEntryView
        authView="reset-password"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Volver desde reset' }));

    expect(onSetAuthView).toHaveBeenNthCalledWith(1, 'login');
    expect(onSetAuthView).toHaveBeenNthCalledWith(2, 'login');
  });

  it('handles invitation success and login navigation', () => {
    const onAuthenticated = vi.fn();
    const onSetAuthView = vi.fn();

    render(
      <AuthEntryView
        authView="accept-invitation"
        isAuthenticated={true}
        onAuthenticated={onAuthenticated}
        onSetAuthView={onSetAuthView}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Volver desde invitacion' }));
    fireEvent.click(screen.getByRole('button', { name: 'Aceptar invitacion' }));

    expect(onSetAuthView).toHaveBeenCalledWith('login');
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });

  it('renders landing and pricing views with login navigation', () => {
    const onSetAuthView = vi.fn();

    const { rerender } = render(
      <AuthEntryView
        authView="landing"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Acceder desde landing' }));

    rerender(
      <AuthEntryView
        authView="pricing"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Acceder desde pricing' }));

    expect(onSetAuthView).toHaveBeenNthCalledWith(1, 'login');
    expect(onSetAuthView).toHaveBeenNthCalledWith(2, 'login');
  });

  it('renders the guides index and detail without a Router and propagates login navigation', () => {
    const onSetAuthView = vi.fn();

    const indexRender = render(
      <AuthEntryView
        authView="guides"
        pathname="/guias"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'Guías prácticas de filtrado web escolar' })
    ).toBeInTheDocument();
    const indexLoginLink = indexRender.container.querySelector('header a[href="/login"]');
    expect(indexLoginLink).not.toBeNull();
    fireEvent.click(indexLoginLink as HTMLAnchorElement);
    expect(onSetAuthView).toHaveBeenCalledWith('login');

    indexRender.unmount();

    const detailRender = render(
      <AuthEntryView
        authView="guides"
        pathname="/guias/lista-blanca-vs-lista-negra-aula"
        isAuthenticated={false}
        onAuthenticated={() => undefined}
        onSetAuthView={onSetAuthView}
      />
    );

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Lista blanca frente a lista negra en el aula de informática: por qué bloquear webs siempre llega tarde',
      })
    ).toBeInTheDocument();
    const detailLoginLink = detailRender.container.querySelector('header a[href="/login"]');
    expect(detailLoginLink).not.toBeNull();
    fireEvent.click(detailLoginLink as HTMLAnchorElement);
    expect(onSetAuthView).toHaveBeenCalledTimes(2);
    expect(onSetAuthView).toHaveBeenLastCalledWith('login');
  });
});
