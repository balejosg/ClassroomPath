import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { ResetPassword } from '../ResetPassword';
import { setClassroomPathTestLocale } from '../../test/locale';

const mockResetPasswordMutateAsync = vi.fn();
const mockReportError = vi.fn();
const resetMutationState = { isPending: false };

function trpcError(code: string, message: string) {
  return { data: { code }, message };
}

function fillResetForm() {
  fireEvent.change(document.getElementById('reset-password')!, {
    target: { value: 'StrongPass1' },
  });
  fireEvent.change(document.getElementById('reset-confirm-password')!, {
    target: { value: 'StrongPass1' },
  });
  fireEvent.click(document.querySelector('button[type="submit"]')!);
}

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    auth: {
      resetPassword: {
        useMutation: vi.fn(() => ({
          mutateAsync: mockResetPasswordMutateAsync,
          isPending: resetMutationState.isPending,
        })),
      },
    },
  },
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

describe('ResetPassword', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    resetMutationState.isPending = false;
    window.history.pushState({}, '', '/reset-password?email=user%40example.com&token=token-123');
  });

  it('prefills email and token from the recovery link', () => {
    render(<ResetPassword onLoginClick={vi.fn()} />);

    expect(screen.getByLabelText('Correo electrónico')).toHaveValue('user@example.com');
    expect(screen.getByLabelText('Código de recuperación')).toHaveValue('token-123');
  });

  it('renders the reset form without the old support copy when there is no prefilled link', () => {
    window.history.pushState({}, '', '/reset-password');

    render(<ResetPassword onLoginClick={vi.fn()} />);

    expect(screen.getByText('Restablecer contraseña')).toBeInTheDocument();
    expect(
      screen.queryByText(
        'Solicita el enlace a tu administrador y luego pega aquí el correo y el token.'
      )
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        'ClassroomPath no te pide una contraseña temporal. El enlace de recuperación se emite desde tu organización y se envía por correo.'
      )
    ).not.toBeInTheDocument();
  });

  it('validates the minimum password length before submitting', async () => {
    render(<ResetPassword onLoginClick={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'Short1' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'Short1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar contraseña' }));

    expect(
      await screen.findByText(/La contraseña debe tener al menos 8 caracteres/)
    ).toBeInTheDocument();
    expect(mockResetPasswordMutateAsync).not.toHaveBeenCalled();
  });

  it('validates password confirmation before submitting', async () => {
    render(<ResetPassword onLoginClick={vi.fn()} />);

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'StrongPass1' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'WrongPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar contraseña' }));

    expect(await screen.findByText('Las contraseñas no coinciden')).toBeInTheDocument();
    expect(mockResetPasswordMutateAsync).not.toHaveBeenCalled();
  });

  it('shows a localized error and reports it without secrets when reset fails', async () => {
    mockResetPasswordMutateAsync.mockRejectedValue(
      trpcError('BAD_REQUEST', 'Token inválido o vencido')
    );

    render(<ResetPassword onLoginClick={vi.fn()} />);
    fillResetForm();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Comprueba el correo y el código de recuperación. Puede que el código haya caducado.'
    );
    expect(screen.queryByText('Token inválido o vencido')).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledTimes(1);
    const reportCall = mockReportError.mock.calls[0];
    expect(reportCall?.[2]).toEqual({ action: 'reset-password', userRole: 'anonymous' });
    expect(JSON.stringify(reportCall)).not.toContain('StrongPass1');
    expect(JSON.stringify(reportCall)).not.toContain('token-123');
    expect(JSON.stringify(reportCall)).not.toContain('user@example.com');
  });

  it.each([
    [
      'UNAUTHORIZED',
      'Comprueba el correo y el código de recuperación. Puede que el código haya caducado.',
    ],
    [
      'NOT_FOUND',
      'Comprueba el correo y el código de recuperación. Puede que el código haya caducado.',
    ],
    [
      'BAD_REQUEST',
      'Comprueba el correo y el código de recuperación. Puede que el código haya caducado.',
    ],
    ['INTERNAL_SERVER_ERROR', 'No se pudo restablecer la contraseña'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
  ])('shows the localized password reset error for %s', async (code, expected) => {
    const serverMessage = `server reset ${code}`;
    mockResetPasswordMutateAsync.mockRejectedValue(trpcError(code, serverMessage));

    render(<ResetPassword onLoginClick={vi.fn()} />);
    fillResetForm();

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('uses the English password reset error when the locale is English', async () => {
    setClassroomPathTestLocale('en');
    const serverMessage = 'server reset not found';
    mockResetPasswordMutateAsync.mockRejectedValue(trpcError('NOT_FOUND', serverMessage));

    render(<ResetPassword onLoginClick={vi.fn()} />);
    fillResetForm();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Check the email and the recovery code. The code may have expired.'
    );
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('toggles password visibility for both password fields', () => {
    const { container } = render(<ResetPassword onLoginClick={vi.fn()} />);

    const passwordInput = screen.getByLabelText('Nueva contraseña');
    const confirmInput = screen.getByLabelText('Confirmar contraseña');
    const toggleButtons = container.querySelectorAll('button[type="button"]');

    expect(passwordInput).toHaveAttribute('type', 'password');
    expect(confirmInput).toHaveAttribute('type', 'password');

    fireEvent.click(toggleButtons[1] as HTMLButtonElement);
    fireEvent.click(toggleButtons[2] as HTMLButtonElement);

    expect(passwordInput).toHaveAttribute('type', 'text');
    expect(confirmInput).toHaveAttribute('type', 'text');
  });

  it('disables the form while the reset mutation is pending', () => {
    resetMutationState.isPending = true;

    render(<ResetPassword onLoginClick={vi.fn()} />);

    expect(screen.getByLabelText('Correo electrónico')).toBeDisabled();
    expect(screen.getByLabelText('Código de recuperación')).toBeDisabled();
    expect(screen.getByLabelText('Nueva contraseña')).toBeDisabled();
    expect(screen.getByLabelText('Confirmar contraseña')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Actualizando...' })).toBeDisabled();
  });

  it('calls onLoginClick from the back button in the reset form', () => {
    const onLoginClick = vi.fn();

    render(<ResetPassword onLoginClick={onLoginClick} />);

    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }));

    expect(onLoginClick).toHaveBeenCalledTimes(1);
  });

  it('shows the success state after resetting the password', async () => {
    const onLoginClick = vi.fn();
    mockResetPasswordMutateAsync.mockResolvedValue({ success: true });

    render(<ResetPassword onLoginClick={onLoginClick} />);

    fireEvent.change(screen.getByLabelText('Nueva contraseña'), {
      target: { value: 'StrongPass1' },
    });
    fireEvent.change(screen.getByLabelText('Confirmar contraseña'), {
      target: { value: 'StrongPass1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar contraseña' }));

    await waitFor(() => {
      expect(mockResetPasswordMutateAsync).toHaveBeenCalledWith({
        email: 'user@example.com',
        token: 'token-123',
        newPassword: 'StrongPass1',
      });
    });

    expect(await screen.findByText('Contraseña actualizada')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Volver al inicio' }));
    expect(onLoginClick).toHaveBeenCalledTimes(1);
  });
});
