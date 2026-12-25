import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

function renderBadges(admin: boolean) {
  return renderHook(() => useShellBadges(admin));
}

beforeEach(() => {
  mockUsePendingUsers.mockReset();
  mockUsePendingUsers.mockReturnValue({ data: undefined });
  mockUseRequestsList.mockReset();
  mockUseRequestsList.mockReturnValue({ data: undefined });
});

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
