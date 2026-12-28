import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

import { Register } from '../Register';
import { ERROR_MESSAGES_EN, ERROR_MESSAGES_ES } from '../../utils/validation';
import { CURRENT_TERMS_VERSION } from '../../constants/legal';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockRegisterMutateAsync = vi.fn();
const mockGoogleSignupMutateAsync = vi.fn();
const mockPersistSession = vi.fn();
const mockReportError = vi.fn();

vi.mock('../../components/GoogleLoginButton', () => ({
  default: ({
    disabled,
    onSuccess,
  }: {
    disabled?: boolean;
    onSuccess: (idToken: string) => void;
  }) => (
    <button type="button" disabled={disabled} onClick={() => onSuccess('google-id-token')}>
      Continuar con Google
    </button>
  ),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    auth: {
      register: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockRegisterMutateAsync,
          isPending: false,
        })),
      },
      googleSignup: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockGoogleSignupMutateAsync,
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

function trpcError(code: string, message: string) {
  return { data: { code }, message };
}

function fillValidRegistrationForm() {
  fireEvent.change(screen.getByTestId('register-email'), {
    target: { value: 'test@example.com' },
  });
  fireEvent.change(screen.getByTestId('register-name'), {
    target: { value: 'Test User' },
  });
  fireEvent.change(screen.getByTestId('register-password'), {
    target: { value: 'StrongPassword1' },
  });
  fireEvent.change(screen.getByTestId('register-confirm-password'), {
    target: { value: 'StrongPassword1' },
  });
  fireEvent.click(screen.getByTestId('register-terms'));
}

describe('Register View', () => {
  const mockOnLoginClick = vi.fn();
  const mockOnAuthenticated = vi.fn();

  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    mockRegisterMutateAsync.mockResolvedValue({
      email: 'test@example.com',
      emailSent: true,
      verificationRequired: true,
      verificationUrl: 'https://classroompath.local/login?email=test%40example.com&token=abc123',
    });
    mockGoogleSignupMutateAsync.mockResolvedValue({
      user: {
        id: 'google-user',
        email: 'test@example.com',
        name: 'Test User',
      },
    });
  });

  it('should render the registration form', () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    expect(screen.getByRole('img', { name: 'ClassroomPath' })).toHaveAttribute(
      'src',
      '/brand/classroompath-logo-horizontal.svg'
    );
    expect(screen.getByText('Crear cuenta')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /continuar con google/i })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('usuario@dominio.com')).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Tu nombre completo')).toBeInTheDocument();
    expect(screen.getAllByPlaceholderText('••••••••')).toHaveLength(2);
    expect(screen.getByText('Registrarse')).toBeInTheDocument();
  });

  it('should show error if email is invalid', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'invalid-email' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText(ERROR_MESSAGES_ES.invalidEmail)).toBeInTheDocument();
  });

  it('uses English validation errors when the resolved locale is English', async () => {
    setClassroomPathTestLocale('en');

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByTestId('register-email'), {
      target: { value: 'invalid-email' },
    });
    fireEvent.change(screen.getByTestId('register-name'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getByTestId('register-password'), {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getByTestId('register-confirm-password'), {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.click(screen.getByTestId('register-terms'));
    fireEvent.click(screen.getByTestId('register-submit'));

    expect(await screen.findByText(ERROR_MESSAGES_EN.invalidEmail)).toBeInTheDocument();
    expect(screen.queryByText(ERROR_MESSAGES_ES.invalidEmail)).not.toBeInTheDocument();
  });

  it('should show error if password is weak', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], { target: { value: '123' } });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], { target: { value: '123' } });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText(ERROR_MESSAGES_ES.weakPassword)).toBeInTheDocument();
  });

  it('should show error if passwords do not match', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'DifferentPassword1' },
    });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText(ERROR_MESSAGES_ES.passwordMismatch)).toBeInTheDocument();
  });

  it('should disable submit button when terms are not accepted', () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'StrongPassword1' },
    });

    expect(screen.getByRole('button', { name: /registrarse/i })).toBeDisabled();
  });

  it('submits normalized email plus terms metadata when the form is valid', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: ' Test@Example.COM ' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: '  Test User  ' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    await waitFor(() => {
      expect(mockRegisterMutateAsync).toHaveBeenCalledWith({
        email: 'test@example.com',
        name: 'Test User',
        password: 'StrongPassword1',
        termsAccepted: true,
        termsVersion: CURRENT_TERMS_VERSION,
      });
    });
  });

  it('shows a verification success state after registration', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText('Revisa tu correo')).toBeInTheDocument();
    expect(
      screen.getByText('Enviamos un enlace de verificación a test@example.com.')
    ).toBeInTheDocument();
  });

  it('shows the manual verification link when delivery could not be confirmed', async () => {
    mockRegisterMutateAsync.mockResolvedValue({
      email: 'test@example.com',
      emailSent: false,
      verificationRequired: true,
      verificationUrl: 'https://classroompath.local/login?email=test%40example.com&token=abc123',
    });

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.change(screen.getByPlaceholderText('usuario@dominio.com'), {
      target: { value: 'test@example.com' },
    });
    fireEvent.change(screen.getByPlaceholderText('Tu nombre completo'), {
      target: { value: 'Test User' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[0], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.change(screen.getAllByPlaceholderText('••••••••')[1], {
      target: { value: 'StrongPassword1' },
    });
    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText('Enlace manual de verificación')).toBeInTheDocument();
    expect(
      screen.getByText(
        'No pudimos confirmar la entrega del correo a test@example.com. Usa el enlace manual de abajo.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('link', {
        name: 'https://classroompath.local/login?email=test%40example.com&token=abc123',
      })
    ).toBeInTheDocument();
  });

  it('reports registration failures without showing the server message', async () => {
    mockRegisterMutateAsync.mockRejectedValue(
      trpcError('INTERNAL_SERVER_ERROR', 'No se pudo registrar')
    );

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);
    fillValidRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(
      await screen.findByText('No se pudo crear la cuenta. Inténtalo de nuevo.')
    ).toBeInTheDocument();
    expect(screen.queryByText('No se pudo registrar')).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalled();
  });

  it.each([
    ['CONFLICT', 'Ya existe una cuenta con este correo. Inicia sesión o recupera la contraseña.'],
    [
      'BAD_REQUEST',
      'Revisa los datos. Si el problema sigue, recarga la página y vuelve a aceptar los términos.',
    ],
    ['INTERNAL_SERVER_ERROR', 'No se pudo crear la cuenta. Inténtalo de nuevo.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized registration error for %s', async (code, expected) => {
    const serverMessage = `server register ${code}`;
    mockRegisterMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);
    fillValidRegistrationForm();
    fireEvent.click(screen.getByRole('button', { name: /registrarse/i }));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English registration error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server register conflict';
    mockRegisterMutateAsync.mockRejectedValue(trpcError('CONFLICT', serverMessage));

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);
    fillValidRegistrationForm();
    fireEvent.click(screen.getByTestId('register-submit'));

    expect(
      await screen.findByText(
        'An account with this email already exists. Sign in or recover your password.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it.each([
    ['FORBIDDEN', 'No puedes usar esta cuenta de Google. Pide a tu administrador que la revise.'],
    [
      'BAD_REQUEST',
      'Revisa los datos. Si el problema sigue, recarga la página y vuelve a aceptar los términos.',
    ],
    ['INTERNAL_SERVER_ERROR', 'No se pudo continuar con Google'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized Google signup error for %s', async (code, expected) => {
    const serverMessage = `server google signup ${code}`;
    mockGoogleSignupMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.click(screen.getByTestId('register-terms'));
    fireEvent.click(screen.getByRole('button', { name: /continuar con google/i }));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English Google signup error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server google signup forbidden';
    mockGoogleSignupMutateAsync.mockRejectedValue(trpcError('FORBIDDEN', serverMessage));

    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.click(screen.getByTestId('register-terms'));
    fireEvent.click(screen.getByRole('button', { name: /continuar con google/i }));

    expect(
      await screen.findByText(
        'You cannot use this Google account. Ask your administrator to review it.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('blocks Google signup until terms are accepted', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.click(screen.getByRole('button', { name: /continuar con google/i }));

    expect(await screen.findByText(ERROR_MESSAGES_ES.termsRequired)).toBeInTheDocument();
    expect(mockGoogleSignupMutateAsync).not.toHaveBeenCalled();
  });

  it('authenticates immediately after a successful Google signup', async () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);

    fireEvent.click(screen.getByLabelText(/Acepto los/));
    fireEvent.click(screen.getByRole('button', { name: /continuar con google/i }));

    await waitFor(() => {
      expect(mockGoogleSignupMutateAsync).toHaveBeenCalledWith({
        idToken: 'google-id-token',
        termsAccepted: true,
        termsVersion: CURRENT_TERMS_VERSION,
        clientMode: 'web',
      });
    });

    expect(mockPersistSession).toHaveBeenCalledWith({
      user: {
        id: 'google-user',
        email: 'test@example.com',
        name: 'Test User',
      },
    });
    expect(mockOnAuthenticated).toHaveBeenCalledTimes(1);
  });

  it('calls onLoginClick when login button is clicked', () => {
    render(<Register onLoginClick={mockOnLoginClick} onAuthenticated={mockOnAuthenticated} />);
    fireEvent.click(screen.getByText('Iniciar sesión'));
    expect(mockOnLoginClick).toHaveBeenCalled();
  });
});
