import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const originalLocalStorage = Object.getOwnPropertyDescriptor(window, 'localStorage');

function installStoredLocale(initial: string) {
  const store = new Map<string, string>([['openpath.locale', initial]]);
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  return store;
}

describe('cp-trpc', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    if (originalLocalStorage) {
      Object.defineProperty(window, 'localStorage', originalLocalStorage);
    }
  });

  it('configures the ClassroomPath client boundary with cookie credentials', async () => {
    installStoredLocale('es');
    const createTRPCClient = vi.fn((options) => options);
    const httpBatchLink = vi.fn((options) => options);
    const fetchSpy = vi.fn().mockResolvedValue(new Response('{}'));

    vi.stubGlobal('fetch', fetchSpy);
    vi.doMock('@trpc/client', () => ({
      createTRPCClient,
      httpBatchLink,
    }));

    const { cpTrpc } = await import('../cp-trpc');

    expect(createTRPCClient).toHaveBeenCalledTimes(1);
    expect(httpBatchLink).toHaveBeenCalledWith(
      expect.objectContaining({
        url: '/cp/trpc',
        fetch: expect.any(Function),
      })
    );

    const linkOptions = httpBatchLink.mock.calls[0]?.[0];
    expect(linkOptions.headers()).toEqual({ 'Accept-Language': 'es' });

    await linkOptions.fetch('/cp/trpc/users.list', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/cp/trpc/users.list',
      expect.objectContaining({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
        credentials: 'include',
      })
    );
    expect(cpTrpc).toBe(createTRPCClient.mock.results[0]?.value);
  });

  it('computes the Accept-Language header for each request from the selected locale', async () => {
    const store = installStoredLocale('es');
    const httpBatchLink = vi.fn((options) => options);

    vi.doMock('@trpc/client', () => ({
      createTRPCClient: vi.fn((options) => options),
      httpBatchLink,
    }));

    await import('../cp-trpc');

    const linkOptions = httpBatchLink.mock.calls[0]?.[0];
    expect(linkOptions.headers()).toEqual({ 'Accept-Language': 'es' });

    store.set('openpath.locale', 'en');
    expect(linkOptions.headers()).toEqual({ 'Accept-Language': 'en' });
  });
});
