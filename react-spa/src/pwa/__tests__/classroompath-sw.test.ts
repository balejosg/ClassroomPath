import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Script, createContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

type ListenerMap = Record<string, (event: Record<string, unknown>) => void>;

function loadServiceWorker(params: { fetch?: typeof fetch } = {}) {
  const listeners: ListenerMap = {};
  const openWindow = vi.fn().mockResolvedValue(undefined);
  const matchAll = vi.fn().mockResolvedValue([]);
  const showNotification = vi.fn().mockResolvedValue(undefined);
  const context = createContext({
    self: {
      addEventListener: (eventName: string, listener: ListenerMap[string]) => {
        listeners[eventName] = listener;
      },
      registration: {
        showNotification,
      },
    },
    clients: {
      matchAll,
      openWindow,
    },
    fetch: params.fetch ?? vi.fn(),
    URL,
    Promise,
    encodeURIComponent,
  });
  const source = readFileSync(resolve(__dirname, '../../../public/classroompath-sw.js'), 'utf8');

  new Script(source).runInContext(context);

  return { listeners, openWindow, matchAll, showNotification };
}

describe('classroompath service worker', () => {
  it('opens the focused approval page when a push notification is clicked on iOS', async () => {
    const { listeners, openWindow } = loadServiceWorker();
    const waitUntil = vi.fn((promise: Promise<unknown>) => promise);

    listeners.notificationclick({
      action: '',
      notification: {
        close: vi.fn(),
        data: {
          requestId: 'req_123',
          approvalUrl: '/domain-requests/approve/req_123',
          url: '/domain-requests?highlight=req_123',
        },
      },
      waitUntil,
    });

    await waitUntil.mock.results[0]?.value;

    expect(openWindow).toHaveBeenCalledWith('/domain-requests/approve/req_123');
  });

  it('opens the login screen once when refresh fails for an invalid session', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: false, status: 401 });
    const { listeners, openWindow } = loadServiceWorker({
      fetch: fetchMock as unknown as typeof fetch,
    });
    const waitUntil = vi.fn((promise: Promise<unknown>) => promise);

    listeners.notificationclick({
      action: 'approve',
      notification: {
        close: vi.fn(),
        data: {
          requestId: 'req_expired',
          approvalUrl: '/domain-requests/approve/req_expired',
        },
      },
      waitUntil,
    });

    await waitUntil.mock.results[0]?.value;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/cp/trpc/auth.refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ clientMode: 'app' }),
    });
    expect(openWindow).toHaveBeenCalledWith(
      '/login?next=%2Fdomain-requests%2Fapprove%2Freq_expired'
    );
  });

  it('shares one session refresh across concurrent approval clicks', async () => {
    let resolveRefresh!: (value: { ok: boolean; status: number }) => void;
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRefresh = resolve;
          })
      )
      .mockResolvedValue({ ok: true, status: 200 });
    const { listeners } = loadServiceWorker({
      fetch: fetchMock as unknown as typeof fetch,
    });
    const waitUntil = vi.fn((promise: Promise<unknown>) => promise);
    const click = (requestId: string) =>
      listeners.notificationclick({
        action: 'approve',
        notification: {
          close: vi.fn(),
          data: {
            requestId,
            approvalUrl: `/domain-requests/approve/${requestId}`,
          },
        },
        waitUntil,
      });

    click('req_one');
    click('req_two');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolveRefresh({ ok: true, status: 200 });
    await Promise.all(waitUntil.mock.results.map((result) => result?.value));

    expect(fetchMock.mock.calls.filter(([url]) => url === '/cp/trpc/auth.refresh')).toHaveLength(1);
    expect(
      fetchMock.mock.calls.filter(
        ([url]) => url === '/cp/notification-actions/domain-request/approve'
      )
    ).toHaveLength(2);
  });

  it('falls back to login with next approval URL when direct approval loses authentication', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({ ok: false, status: 401 });
    const { listeners, openWindow } = loadServiceWorker({
      fetch: fetchMock as unknown as typeof fetch,
    });
    const waitUntil = vi.fn((promise: Promise<unknown>) => promise);

    listeners.notificationclick({
      action: 'approve',
      notification: {
        close: vi.fn(),
        data: {
          requestId: 'req_123',
          approvalUrl: '/domain-requests/approve/req_123',
        },
      },
      waitUntil,
    });

    await waitUntil.mock.results[0]?.value;

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/cp/trpc/auth.refresh', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ clientMode: 'app' }),
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/cp/notification-actions/domain-request/approve',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ requestId: 'req_123' }),
      }
    );
    expect(openWindow).toHaveBeenCalledWith('/login?next=%2Fdomain-requests%2Fapprove%2Freq_123');
  });

  it('sends clientMode at the top level of the refresh request body', async () => {
    const refreshBodies: unknown[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/cp/trpc/auth.refresh') {
        refreshBodies.push(JSON.parse(String(init?.body)));
      }
      return { ok: true, status: 200 };
    });
    const { listeners } = loadServiceWorker({
      fetch: fetchMock as unknown as typeof fetch,
    });
    const waitUntil = vi.fn((promise: Promise<unknown>) => promise);

    listeners.notificationclick({
      action: 'approve',
      notification: {
        close: vi.fn(),
        data: {
          requestId: 'req_body',
          approvalUrl: '/domain-requests/approve/req_body',
        },
      },
      waitUntil,
    });

    await waitUntil.mock.results[0]?.value;

    expect(refreshBodies).toEqual([{ clientMode: 'app' }]);
  });
});
