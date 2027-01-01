import type { ReactNode } from 'react';

import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DualTRPCProvider } from '../dual-trpc-provider';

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

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('@trpc/react-query');
  if (originalLocalStorage) {
    Object.defineProperty(window, 'localStorage', originalLocalStorage);
  }
});

beforeEach(() => {
  vi.resetModules();
});

describe('DualTRPCProvider', () => {
  it('renders children through the real provider stack', () => {
    render(
      <DualTRPCProvider>
        <div>provider child</div>
      </DualTRPCProvider>
    );

    expect(screen.getByText('provider child')).toBeInTheDocument();
  });

  it('sends the selected panel locale as Accept-Language on every request', async () => {
    const store = installStoredLocale('es');
    const httpBatchLink = vi.fn((options) => options);
    const createClient = vi.fn((options) => options);

    vi.doMock('@trpc/react-query', () => ({
      createTRPCReact: () => ({
        Provider: ({ children }: { children: ReactNode }) => children,
        createClient,
      }),
      httpBatchLink,
    }));

    const { DualTRPCProvider: Provider } = await import('../dual-trpc-provider');
    render(
      <Provider>
        <div>provider child</div>
      </Provider>
    );

    const linkOptions = httpBatchLink.mock.calls[0]?.[0];
    expect(linkOptions.headers()).toEqual({ 'Accept-Language': 'es' });

    store.set('openpath.locale', 'en');
    expect(linkOptions.headers()).toEqual({ 'Accept-Language': 'en' });
  });
});
