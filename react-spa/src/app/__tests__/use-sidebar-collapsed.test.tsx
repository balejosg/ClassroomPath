import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useSidebarCollapsed } from '../use-sidebar-collapsed';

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
});

afterEach(() => vi.restoreAllMocks());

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
