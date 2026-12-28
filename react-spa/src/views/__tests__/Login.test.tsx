import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { Login } from '../Login';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockLoginMutateAsync = vi.fn();
const mockGoogleLoginMutateAsync = vi.fn();
const mockResendVerificationMutateAsync = vi.fn();
const mockVerifyEmailMutateAsync = vi.fn();
const mockPersistSession = vi.fn();
const mockReportError = vi.fn();
const mockShouldShowManualVerificationLink = vi.fn();

vi.mock('../../components/GoogleLoginButton', () => ({
  default: ({
    disabled,
    onSuccess,
  }: {
    disabled?: boolean;
    onSuccess: (idToken: string) => void;
  }) => (
    <button type="button" disabled={disabled} onClick={() => onSuccess('google-id-token')}>
      Iniciar sesión con Google
    </button>
  ),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    auth: {
      login: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockLoginMutateAsync,
          isPending: false,
        })),
      },
      googleLogin: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockGoogleLoginMutateAsync,
          isPending: false,
        })),
      },
      generateEmailVerificationToken: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockResendVerificationMutateAsync,
          isPending: false,
        })),
      },
      verifyEmail: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockVerifyEmailMutateAsync,
          isPending: false,
        })),
      },
    },
  },
}));

vi.mock('../../lib/auth-storage', () => ({
  persistSession: (...args: unknown[]) => mockPersistSession(...args),
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

vi.mock('../auth-helpers', async () => {
  const actual = await vi.importActual<typeof import('../auth-helpers')>('../auth-helpers');

  return {
    ...actual,
    shouldShowManualVerificationLink: (
      ...args: Parameters<typeof actual.shouldShowManualVerificationLink>
    ) => mockShouldShowManualVerificationLink(...args),
  };
});

function trpcError(code: string, message: string) {
  return { data: { code }, message };
}

describe('Login View', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    window.history.pushState({}, '', '/login');
    mockShouldShowManualVerificationLink.mockReturnValue(false);
    mockResendVerificationMutateAsync.mockResolvedValue({
      email: 'teacher@example.com',
      emailSent: true,
      verificationRequired: true,
      verificationUrl: 'https://classroompath.local/login?email=teacher%40example.com&token=abc',
    });
    mockVerifyEmailMutateAsync.mockResolvedValue({ success: true });
  });

  it('uses recommended autocomplete attributes for auth fields', () => {
    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    const emailInput = screen.getByTestId('login-email');
    const passwordInput = screen.getByTestId('login-password');

    expect(emailInput).toHaveAttribute('autocomplete', 'email');
    expect(passwordInput).toHaveAttribute('autocomplete', 'current-password');
  });

  it('calls register navigation callback when CTA is clicked', () => {
    const onNavigateToRegister = vi.fn();
    render(<Login onLogin={vi.fn()} onNavigateToRegister={onNavigateToRegister} />);

    fireEvent.click(screen.getByTestId('navigate-to-register'));
    expect(onNavigateToRegister).toHaveBeenCalledTimes(1);
  });

  it('calls reset-password navigation callback when the recovery CTA is clicked', () => {
    const onNavigateToResetPassword = vi.fn();
    render(
      <Login
        onLogin={vi.fn()}
        onNavigateToRegister={vi.fn()}
        onNavigateToResetPassword={onNavigateToResetPassword}
      />
    );

    fireEvent.click(screen.getByTestId('navigate-to-reset-password'));
    expect(onNavigateToResetPassword).toHaveBeenCalledTimes(1);
  });

  it('persists the authenticated user and calls onLogin after a successful login', async () => {
    const onLogin = vi.fn();
    mockLoginMutateAsync.mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'teacher@example.com',
      },
    });

    render(<Login onLogin={onLogin} onNavigateToRegister={vi.fn()} />);

    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: ' Teacher@Example.com ' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));

    await waitFor(() => {
      expect(mockLoginMutateAsync).toHaveBeenCalledWith({
        email: 'teacher@example.com',
        password: 'password123',
        clientMode: 'web',
      });
    });
    expect(mockPersistSession).toHaveBeenCalledWith({
      user: {
        id: 'user-1',
        email: 'teacher@example.com',
      },
    });
    expect(onLogin).toHaveBeenCalledTimes(1);
  });

  it('shows a generic error when email/password login fails', async () => {
    mockLoginMutateAsync.mockRejectedValue(new Error('invalid credentials'));

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: 'teacher@example.com' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'wrong-password' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));

    expect(
      await screen.findByText('Credenciales inválidas o error de conexión')
    ).toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalled();
  });

  it('surfaces the verification gate and allows resending the link', async () => {
    mockLoginMutateAsync.mockRejectedValue(
      new Error('Email verification required before signing in')
    );

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: 'teacher@example.com' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));

    expect(
      await screen.findByText('Debes verificar tu correo antes de iniciar sesión.')
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('login-resend-verification'));

    await waitFor(() => {
      expect(mockResendVerificationMutateAsync).toHaveBeenCalledWith({
        email: 'teacher@example.com',
      });
    });
    expect(
      await screen.findByText('Te hemos enviado un nuevo enlace de verificación.')
    ).toBeVisible();
    expect(screen.queryByText('Enlace manual de verificación')).not.toBeInTheDocument();
  });

  it('shows a manual verification link when resend delivery cannot be confirmed', async () => {
    mockLoginMutateAsync.mockRejectedValue(
      new Error('Email verification required before signing in')
    );
    mockShouldShowManualVerificationLink.mockReturnValue(true);
    mockResendVerificationMutateAsync.mockResolvedValue({
      email: 'teacher@example.com',
      emailSent: false,
      verificationRequired: true,
      verificationUrl: 'https://classroompath.local/login?email=teacher%40example.com&token=abc',
    });

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: 'teacher@example.com' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));
    fireEvent.click(await screen.findByTestId('login-resend-verification'));

    expect(
      await screen.findByText(
        'No hemos podido confirmar la entrega del correo. Usa el enlace manual.'
      )
    ).toBeVisible();
    expect(await screen.findByText('Enlace manual de verificación')).toBeVisible();
  });

  it('verifies the email automatically when the login route receives a token', async () => {
    window.history.pushState({}, '', '/login?email=teacher%40example.com&token=verify-token-123');

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    await waitFor(() => {
      expect(mockVerifyEmailMutateAsync).toHaveBeenCalledWith({
        email: 'teacher@example.com',
        token: 'verify-token-123',
      });
    });

    expect(await screen.findByText('Correo verificado. Ya puedes iniciar sesión.')).toBeVisible();
  });

  it.each([
    ['BAD_REQUEST', 'El enlace de verificación no es válido o ha caducado. Pide uno nuevo.'],
    ['UNAUTHORIZED', 'El enlace de verificación no es válido o ha caducado. Pide uno nuevo.'],
    ['NOT_FOUND', 'El enlace de verificación no es válido o ha caducado. Pide uno nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo verificar tu correo'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized email verification error for %s', async (code, expected) => {
    const serverMessage = `server verify ${code}`;
    mockVerifyEmailMutateAsync.mockRejectedValue(trpcError(code, serverMessage));
    window.history.pushState({}, '', '/login?email=teacher%40example.com&token=verify-token-123');

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English email verification error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server verify not found';
    mockVerifyEmailMutateAsync.mockRejectedValue(trpcError('NOT_FOUND', serverMessage));
    window.history.pushState({}, '', '/login?email=teacher%40example.com&token=verify-token-123');

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    expect(
      await screen.findByText(
        'The verification link is not valid or has expired. Request a new one.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    ['CONFLICT', 'Este correo ya está verificado. Ya puedes iniciar sesión.'],
    ['NOT_FOUND', 'No se pudo reenviar la verificación'],
    ['INTERNAL_SERVER_ERROR', 'No se pudo reenviar la verificación'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized resend verification error for %s', async (code, expected) => {
    const serverMessage = `server resend ${code}`;
    mockLoginMutateAsync.mockRejectedValue(
      new Error('Email verification required before signing in')
    );
    mockResendVerificationMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.change(screen.getByTestId('login-email'), {
      target: { value: 'teacher@example.com' },
    });
    fireEvent.change(screen.getByTestId('login-password'), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByTestId('login-submit'));
    fireEvent.click(await screen.findByTestId('login-resend-verification'));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    [
      'FORBIDDEN',
      'No puedes entrar con esta cuenta de Google. Regístrate primero o pide a tu administrador que la revise.',
    ],
    ['INTERNAL_SERVER_ERROR', 'No se pudo iniciar sesión con Google'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized Google login error for %s', async (code, expected) => {
    const serverMessage = `server google ${code}`;
    mockGoogleLoginMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con Google' }));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('does not show the server message on Google login failure', async () => {
    mockGoogleLoginMutateAsync.mockRejectedValue(
      trpcError('FORBIDDEN', 'Google blocked by policy')
    );

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con Google' }));

    expect(
      await screen.findByText(
        'No puedes entrar con esta cuenta de Google. Regístrate primero o pide a tu administrador que la revise.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('Google blocked by policy')).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalled();
  });

  it('uses the English Google login error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    mockGoogleLoginMutateAsync.mockRejectedValue(trpcError('FORBIDDEN', 'server google forbidden'));

    render(<Login onLogin={vi.fn()} onNavigateToRegister={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Iniciar sesión con Google' }));

    expect(
      await screen.findByText(
        'You cannot sign in with this Google account. Sign up first or ask your administrator to review it.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText('server google forbidden')).not.toBeInTheDocument();
  });
});
