import { act, renderHook, waitFor } from '@testing-library/react';
import { useQueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockUsePendingUsers = vi.fn();

vi.mock('../../lib/hooks', () => ({
  usePendingUsers: (options: unknown): unknown => mockUsePendingUsers(options),
}));

import { DualTRPCProvider } from '../../lib/dual-trpc-provider';
import { useShellBadges } from '../use-shell-badges';

let pendingRequests: { id: string }[] = [];
const askedUrls: string[] = [];

/** Answers the wrapper's tRPC batches with the rows that are pending right now. */
const answerTrpc = (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input);
  askedUrls.push(decodeURIComponent(url));
  return Promise.resolve(
    new Response(JSON.stringify([{ result: { data: pendingRequests } }]), {
      headers: { 'content-type': 'application/json' },
    })
  );
};

function renderBadges(admin: boolean) {
  return renderHook(() => ({ badges: useShellBadges(admin), client: useQueryClient() }), {
    wrapper: DualTRPCProvider,
  });
}

beforeEach(() => {
  pendingRequests = [{ id: 'r1' }, { id: 'r2' }];
  askedUrls.length = 0;
  vi.stubGlobal('fetch', vi.fn(answerTrpc));
  mockUsePendingUsers.mockReset();
  mockUsePendingUsers.mockReturnValue({ data: undefined });
});

afterEach(() => {
  const { result, unmount } = renderHook(() => useQueryClient(), { wrapper: DualTRPCProvider });
  result.current.clear();
  unmount();
  vi.unstubAllGlobals();
});

describe('useShellBadges', () => {
  it('counts my pending requests and, for admins, pending users', async () => {
    mockUsePendingUsers.mockReturnValue({ data: [{ id: 'u1' }] });

    const { result } = renderBadges(true);

    await waitFor(() => expect(result.current.badges).toEqual({ domains: 2, users: 1 }));
    expect(askedUrls).toEqual([expect.stringContaining('/cp/trpc/requests.list?')]);
    expect(askedUrls[0]).toContain('{"status":"pending","scope":"own"}');
  });

  it('asks again as soon as a review refreshes the requests', async () => {
    const { result } = renderBadges(false);
    await waitFor(() => expect(result.current.badges.domains).toBe(2));

    pendingRequests = [{ id: 'r2' }];
    await act(() =>
      result.current.client.invalidateQueries({ queryKey: ['domain-requests', 'requests'] })
    );

    await waitFor(() => expect(result.current.badges.domains).toBe(1));
  });

  it('does not share the entry of the header bell, which asks another endpoint', async () => {
    const { result } = renderBadges(false);
    await waitFor(() => expect(result.current.badges.domains).toBe(2));

    expect(
      result.current.client.getQueryData(['domain-requests', 'requests', 'pending', 'own'])
    ).toBeUndefined();
  });

  it('only asks for pending users when the viewer is an admin', () => {
    renderBadges(false);

    expect(mockUsePendingUsers).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
});
