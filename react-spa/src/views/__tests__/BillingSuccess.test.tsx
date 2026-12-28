import { StrictMode } from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setClassroomPathTestLocale } from '../../test/locale';
import { ClassroomPathI18nProvider } from '../../i18n/classroompath-i18n';

const { mockMutateAsync, mockRefetch, mockMeQuery, mockPersistSession, mockReportError } =
  vi.hoisted(() => ({
    mockMutateAsync: vi.fn(),
    mockRefetch: vi.fn(),
    mockMeQuery: vi.fn(),
    mockPersistSession: vi.fn(),
    mockReportError: vi.fn(),
  }));

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

vi.mock('../../lib/hooks', () => ({
  useRefreshSession: () => ({
    mutateAsync: mockMutateAsync,
  }),
  useOnboardingStatus: () => ({
    refetch: mockRefetch,
  }),
}));

vi.mock('../../lib/cp-trpc', () => ({
  cpTrpc: {
    auth: {
      me: {
        query: mockMeQuery,
      },
    },
  },
}));

vi.mock('../../lib/auth-storage', () => ({
  persistSession: mockPersistSession,
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

import { BillingSuccess } from '../BillingSuccess';

/** Keeps the payment unconfirmed until the returned function is called. */
function holdConfirmation(): () => void {
  let confirm = (): void => undefined;
  mockRefetch.mockReturnValue(
    new Promise((resolve) => {
      confirm = () => {
        resolve({ data: { hasMembership: true, billing: { hasActiveEntitlement: true } } });
      };
    })
  );
  return confirm;
}

/** As the development build mounts it, with every effect run twice. */
const screenInLocale = (locale: 'en' | 'es', onComplete: () => void) => (
  <StrictMode>
    <ClassroomPathI18nProvider locale={locale}>
      <BillingSuccess onComplete={onComplete} onLogout={vi.fn()} />
    </ClassroomPathI18nProvider>
  </StrictMode>
);

describe('BillingSuccess', () => {
  beforeEach(() => {
    setClassroomPathTestLocale('es');
    vi.clearAllMocks();
    vi.useRealTimers();
    mockMutateAsync.mockResolvedValue({});
    mockRefetch.mockResolvedValue({
      data: {
        hasMembership: true,
        billing: { hasActiveEntitlement: true },
      },
    });
    mockMeQuery.mockResolvedValue({
      user: { id: 'persisted-user' },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refreshes the session and completes when billing is active', async () => {
    const onComplete = vi.fn();

    render(<BillingSuccess onComplete={onComplete} onLogout={vi.fn()} />);

    expect(screen.getByText('Activando el centro')).toBeInTheDocument();

    await waitFor(() => {
      expect(mockMutateAsync).toHaveBeenCalledWith({});
      expect(mockRefetch).toHaveBeenCalled();
      expect(mockMeQuery).toHaveBeenCalled();
      expect(mockPersistSession).toHaveBeenCalledWith({ user: { id: 'persisted-user' } });
      expect(onComplete).toHaveBeenCalledTimes(1);
    });
  });

  it('refreshes the session once, however often the screen renders again', async () => {
    const onComplete = vi.fn();
    const onLogout = vi.fn();
    const screenUnderTest = (
      <ClassroomPathI18nProvider locale="es">
        <BillingSuccess onComplete={onComplete} onLogout={onLogout} />
      </ClassroomPathI18nProvider>
    );

    const view = render(screenUnderTest);
    view.rerender(screenUnderTest);
    view.rerender(
      <ClassroomPathI18nProvider locale="es">
        <BillingSuccess onComplete={onComplete} onLogout={vi.fn()} />
      </ClassroomPathI18nProvider>
    );

    await waitFor(() => {
      expect(onComplete).toHaveBeenCalled();
    });
    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('calls only the latest onComplete when it changes during the confirmation', async () => {
    const confirm = holdConfirmation();
    const first = vi.fn();
    const latest = vi.fn();
    const view = render(screenInLocale('es', first));
    await waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });

    view.rerender(screenInLocale('es', latest));
    await act(async () => {
      confirm();
    });

    await waitFor(() => {
      expect(latest).toHaveBeenCalledTimes(1);
    });
    expect(first).not.toHaveBeenCalled();
    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
  });

  it('keeps one confirmation running when the language changes', async () => {
    const confirm = holdConfirmation();
    const first = vi.fn();
    const latest = vi.fn();
    const view = render(screenInLocale('es', first));
    await waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });

    view.rerender(screenInLocale('en', latest));
    expect(screen.getByText('Waiting for payment confirmation...')).toBeInTheDocument();
    await act(async () => {
      confirm();
    });

    await waitFor(() => {
      expect(latest).toHaveBeenCalledTimes(1);
    });
    expect(first).not.toHaveBeenCalled();
    expect(mockMutateAsync).toHaveBeenCalledTimes(1);
  });

  it('does not complete once the screen is gone', async () => {
    const confirm = holdConfirmation();
    const onComplete = vi.fn();
    const view = render(screenInLocale('es', onComplete));
    await waitFor(() => {
      expect(mockRefetch).toHaveBeenCalled();
    });

    view.unmount();
    await act(async () => {
      confirm();
    });

    expect(mockMeQuery).not.toHaveBeenCalled();
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('shows a retry message when billing confirmation does not arrive in time', async () => {
    vi.useFakeTimers();
    mockRefetch.mockResolvedValue({
      data: {
        hasMembership: false,
        billing: { hasActiveEntitlement: false },
      },
    });

    render(<BillingSuccess onComplete={vi.fn()} onLogout={vi.fn()} />);

    await act(async () => {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        await Promise.resolve();
        await vi.advanceTimersByTimeAsync(3000);
      }
    });

    expect(
      screen.getByText('La activación todavía no aparece. Reintenta en unos segundos.')
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  }, 10000);

  it('shows manual review state when checkout is not available in this environment', async () => {
    const onComplete = vi.fn();
    mockRefetch.mockResolvedValue({
      data: {
        hasMembership: false,
        billing: { hasActiveEntitlement: false },
        policy: {
          billingMode: 'manual_only',
          allowSelfServiceOrgs: false,
          allowOrgDirectory: false,
        },
      },
    });

    render(<BillingSuccess onComplete={onComplete} onLogout={vi.fn()} />);

    await waitFor(() => {
      expect(
        screen.getByText('La activación del centro está en revisión manual.')
      ).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Volver al alta del centro' }));
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('shows the localized refresh error and lets the user log out', async () => {
    const onLogout = vi.fn();
    const serverMessage = 'Refresh rejected';
    const error = trpcError('INTERNAL_SERVER_ERROR', serverMessage);
    mockMutateAsync.mockRejectedValue(error);

    render(<BillingSuccess onComplete={vi.fn()} onLogout={onLogout} />);

    await waitFor(() => {
      expect(screen.getByText('No se pudo actualizar la sesión')).toBeInTheDocument();
    });
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to confirm billing activation',
      error,
      expect.objectContaining({ action: 'billing-success-confirm' })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cerrar sesión' }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows the English refresh error when the locale is English', async () => {
    const serverMessage = 'Refresh rejected';
    mockMutateAsync.mockRejectedValue(new Error(serverMessage));

    render(screenInLocale('en', vi.fn()));

    await waitFor(() => {
      expect(screen.getByText('Could not refresh the session')).toBeInTheDocument();
    });
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });
});
