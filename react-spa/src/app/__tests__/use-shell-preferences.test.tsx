import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockUsePendingUsers = vi.fn();
const mockUseRequestsList = vi.fn();

vi.mock('../../lib/hooks', () => ({
  usePendingUsers: (options: unknown): unknown => mockUsePendingUsers(options),
}));

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    requests: {
      list: {
        useQuery: (input: unknown, options: unknown): unknown =>
          mockUseRequestsList(input, options),
      },
    },
  },
}));

import { useShellBadges } from '../use-shell-badges';
import { useSidebarCollapsed } from '../use-sidebar-collapsed';

function renderBadges(admin: boolean) {
  return renderHook(() => useShellBadges(admin));
}

const storage = new Map<string, string>();
const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
};

beforeEach(() => {
  storage.clear();
  Object.defineProperty(window, 'localStorage', { value: localStorageMock, configurable: true });
  mockUsePendingUsers.mockReset();
  mockUsePendingUsers.mockReturnValue({ data: undefined });
  mockUseRequestsList.mockReset();
  mockUseRequestsList.mockReturnValue({ data: undefined });
});

afterEach(() => vi.restoreAllMocks());

describe('useShellBadges', () => {
  it('counts my pending requests and, for admins, pending users', () => {
    mockUsePendingUsers.mockReturnValue({ data: [{ id: 'u1' }] });
    mockUseRequestsList.mockReturnValue({ data: [{ id: 'r1' }, { id: 'r2' }] });

    const { result } = renderBadges(true);

    expect(result.current).toEqual({ domains: 2, users: 1 });
    expect(mockUseRequestsList).toHaveBeenCalledWith(
      { status: 'pending', scope: 'own' },
      { refetchInterval: false }
    );
  });

  it('only asks for pending users when the viewer is an admin', () => {
    renderBadges(false);

    expect(mockUsePendingUsers).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
});

describe('useSidebarCollapsed', () => {
  it('persists the collapsed sidebar', () => {
    const first = renderHook(() => useSidebarCollapsed());
    act(() => first.result.current.toggleCollapsed());
    first.unmount();

    expect(renderHook(() => useSidebarCollapsed()).result.current.collapsed).toBe(true);
  });

  it('keeps toggling when storage is unavailable', () => {
    vi.spyOn(window.localStorage, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    const { result } = renderHook(() => useSidebarCollapsed());

    act(() => result.current.toggleCollapsed());

    expect(result.current.collapsed).toBe(true);
  });
});
