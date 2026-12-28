import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { setClassroomPathTestLocale } from '../../test/locale';

const pushMocks = vi.hoisted(() => ({
  getVapidPublicKey: vi.fn(),
  getStatus: vi.fn(),
  subscribe: vi.fn(),
  updateScope: vi.fn(),
}));

const isAdminMock = vi.hoisted(() => vi.fn(() => false));
const mockReportError = vi.hoisted(() => vi.fn());

function trpcError(code: string, message: string) {
  const error = new Error(message) as Error & { data?: { code: string } };
  error.data = { code };
  return error;
}

vi.mock('../../openpath/public-auth', () => ({
  isAdmin: () => isAdminMock(),
}));

vi.mock('../../lib/reportError', () => ({
  reportError: (...args: unknown[]) => mockReportError(...args),
}));

vi.mock('../../lib/cp-trpc', () => ({
  cpTrpc: {
    push: {
      getVapidPublicKey: {
        query: pushMocks.getVapidPublicKey,
      },
      getStatus: {
        query: pushMocks.getStatus,
      },
      subscribe: {
        mutate: pushMocks.subscribe,
      },
      updateScope: {
        mutate: pushMocks.updateScope,
      },
    },
  },
}));

import { PushNotificationControl } from '../PushNotificationControl';

function installPushBrowserMocks(
  options: { permission?: NotificationPermission; localSubscription?: boolean } = {}
) {
  const pushSubscription = {
    endpoint: 'https://push.example.test/device',
    toJSON: () => ({
      endpoint: 'https://push.example.test/device',
      expirationTime: null,
      keys: {
        p256dh: 'p256dh',
        auth: 'auth',
      },
    }),
  };
  const pushManager = {
    subscribe: vi.fn().mockResolvedValue(pushSubscription),
    getSubscription: vi.fn().mockResolvedValue(options.localSubscription ? pushSubscription : null),
  };
  const registration = {
    pushManager,
  };
  const serviceWorker = {
    register: vi.fn().mockResolvedValue(registration),
    getRegistration: vi.fn().mockResolvedValue(registration),
    ready: Promise.resolve(registration),
  };

  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: {
      permission: 'default',
      requestPermission: vi.fn().mockResolvedValue(options.permission ?? 'granted'),
    },
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: serviceWorker,
  });
  Object.defineProperty(window, 'PushManager', {
    configurable: true,
    value: function PushManager() {},
  });

  return { pushManager, serviceWorker };
}

describe('PushNotificationControl', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isAdminMock.mockReturnValue(false);
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
    });
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 0,
    });
    pushMocks.getStatus.mockResolvedValue({
      pushEnabled: true,
      subscriptionCount: 0,
      subscriptions: [],
    });
    pushMocks.getVapidPublicKey.mockResolvedValue({
      enabled: true,
      publicKey:
        'BEl6lN9W6N5eEGm35S8iA2BMXrXKbB6d5U61gGfLL2v9H0aNPLyGlvTBZ6xGtpiU0nVx4wV9mCwmdpQ2uNmykVU',
    });
    pushMocks.subscribe.mockResolvedValue({
      success: true,
      subscriptionId: 'push_123',
      groupIds: ['grp-1'],
    });
    pushMocks.updateScope.mockResolvedValue({
      success: true,
      scope: 'all',
      groupIds: ['grp-1'],
    });
    installPushBrowserMocks();
  });

  it('guides iOS Safari users to install the home screen app before enabling push', async () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 Version/17.2 Mobile/15E148 Safari/604.1',
    });
    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      value: undefined,
    });

    render(<PushNotificationControl />);

    expect(screen.getByText('Install ClassroomPath on this iPhone')).toBeInTheDocument();
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument();
    expect(pushMocks.getVapidPublicKey).not.toHaveBeenCalled();
    expect(pushMocks.subscribe).not.toHaveBeenCalled();
  });

  it('shows active state when this browser already has a stored push subscription', async () => {
    installPushBrowserMocks({ localSubscription: true });
    pushMocks.getStatus.mockResolvedValue({
      pushEnabled: true,
      subscriptionCount: 1,
      subscriptions: [
        {
          id: 'push_123',
          userId: 'teacher_1',
          groupIds: ['grp-1'],
          endpoint: 'https://push.example.test/device',
          userAgent: 'Test Browser',
          createdAt: '2026-01-02T03:04:05.000Z',
        },
      ],
    });

    render(<PushNotificationControl />);

    expect(await screen.findByRole('button', { name: 'Notifications active' })).toBeDisabled();
  });

  it('keeps the enable button available when only another device is subscribed', async () => {
    pushMocks.getStatus.mockResolvedValue({
      pushEnabled: true,
      subscriptionCount: 1,
      subscriptions: [
        {
          id: 'push_other',
          userId: 'teacher_1',
          groupIds: ['grp-1'],
          endpoint: 'https://push.example.test/other-phone',
          userAgent: 'Phone Browser',
          createdAt: '2026-01-02T03:04:05.000Z',
        },
      ],
    });

    render(<PushNotificationControl />);

    await waitFor(() => {
      expect(pushMocks.getStatus).toHaveBeenCalled();
    });
    expect(screen.getByRole('button', { name: 'Enable notifications' })).toBeEnabled();
  });

  it('explains an unreachable browser push service instead of the raw error', async () => {
    const { pushManager } = installPushBrowserMocks();
    pushManager.subscribe.mockRejectedValue(
      new DOMException('Registration failed - push service error', 'AbortError')
    );

    render(<PushNotificationControl />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    expect(
      await screen.findByText(/could not reach its push notification service/)
    ).toBeInTheDocument();
    expect(pushMocks.subscribe).not.toHaveBeenCalled();
    expect(mockReportError).not.toHaveBeenCalled();
  });

  it.each([
    ['BAD_REQUEST', 'Necesitas al menos un grupo para recibir notificaciones.'],
    ['TOO_MANY_REQUESTS', 'Demasiados intentos. Espera unos minutos e inténtalo de nuevo.'],
    ['INTERNAL_SERVER_ERROR', 'No se pudieron activar las notificaciones'],
  ])('shows the localized push activation error for %s', async (code, expected) => {
    setClassroomPathTestLocale('es');
    const serverMessage = `server push ${code}`;
    const error = trpcError(code, serverMessage);
    pushMocks.subscribe.mockRejectedValue(error);

    render(<PushNotificationControl />);
    fireEvent.click(screen.getByRole('button', { name: 'Activar notificaciones' }));

    expect(await screen.findByText(expected)).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
    expect(mockReportError).toHaveBeenCalledWith(
      'Failed to enable push notifications',
      error,
      expect.objectContaining({ action: 'enable-push-notifications' })
    );
    expect(JSON.stringify(mockReportError.mock.calls[0])).not.toContain('push.example.test');
  });

  it('uses the English push activation error when the locale is English', async () => {
    const serverMessage = 'server push bad request';
    pushMocks.subscribe.mockRejectedValue(trpcError('BAD_REQUEST', serverMessage));

    render(<PushNotificationControl />);
    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    expect(
      await screen.findByText('You need at least one group to receive notifications.')
    ).toBeInTheDocument();
    expect(screen.queryByText(serverMessage)).not.toBeInTheDocument();
  });

  it('subscribes the current browser with the ClassroomPath push router', async () => {
    render(<PushNotificationControl />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    await waitFor(() => {
      expect(pushMocks.subscribe).toHaveBeenCalledWith({
        subscription: {
          endpoint: 'https://push.example.test/device',
          expirationTime: null,
          keys: {
            p256dh: 'p256dh',
            auth: 'auth',
          },
        },
      });
    });

    expect(screen.getByRole('button', { name: 'Notifications active' })).toBeDisabled();
  });

  it('shows a denied state when the browser rejects notification permission', async () => {
    installPushBrowserMocks({ permission: 'denied' });

    render(<PushNotificationControl />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    expect(await screen.findByText('Notification permission denied')).toBeInTheDocument();
    expect(pushMocks.getVapidPublicKey).not.toHaveBeenCalled();
    expect(pushMocks.subscribe).not.toHaveBeenCalled();
  });

  it('shows a disabled state when VAPID is not configured', async () => {
    pushMocks.getVapidPublicKey.mockResolvedValue({
      enabled: false,
      publicKey: '',
    });

    render(<PushNotificationControl />);

    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    expect(await screen.findByText('Notifications are not configured')).toBeInTheDocument();
    expect(pushMocks.subscribe).not.toHaveBeenCalled();
  });

  it('shows the scope selector to admins, defaults to own, and updates it after enabling', async () => {
    isAdminMock.mockReturnValue(true);

    render(<PushNotificationControl />);

    const scopeSelect = await screen.findByLabelText('Notification scope');
    expect(scopeSelect).toHaveValue('own');
    expect(screen.getByRole('option', { name: 'My groups only' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Whole school' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Enable notifications' }));

    await waitFor(() => {
      expect(pushMocks.subscribe).toHaveBeenCalledWith({
        subscription: {
          endpoint: 'https://push.example.test/device',
          expirationTime: null,
          keys: {
            p256dh: 'p256dh',
            auth: 'auth',
          },
        },
        scope: 'own',
      });
    });

    expect(scopeSelect).toBeEnabled();
    fireEvent.change(scopeSelect, { target: { value: 'all' } });

    await waitFor(() => {
      expect(pushMocks.updateScope).toHaveBeenCalledWith({
        endpoint: 'https://push.example.test/device',
        scope: 'all',
      });
    });
    expect(await screen.findByText('Notification scope updated')).toBeInTheDocument();
  });

  it('syncs the displayed admin scope from the stored browser subscription', async () => {
    isAdminMock.mockReturnValue(true);
    installPushBrowserMocks({ localSubscription: true });
    pushMocks.getStatus.mockResolvedValue({
      pushEnabled: true,
      subscriptionCount: 1,
      subscriptions: [
        {
          id: 'push_123',
          userId: 'admin_1',
          groupIds: ['grp-1'],
          scope: 'all',
          endpoint: 'https://push.example.test/device',
          userAgent: 'Test Browser',
          createdAt: '2026-01-02T03:04:05.000Z',
        },
      ],
    });

    render(<PushNotificationControl />);

    expect(await screen.findByRole('button', { name: 'Notifications active' })).toBeDisabled();
    await waitFor(() => {
      expect(screen.getByLabelText('Notification scope')).toHaveValue('all');
    });
  });

  it('does not show the scope selector to teachers', async () => {
    render(<PushNotificationControl />);

    await waitFor(() => {
      expect(pushMocks.getStatus).toHaveBeenCalled();
    });
    expect(screen.queryByLabelText('Notification scope')).not.toBeInTheDocument();
  });
});
