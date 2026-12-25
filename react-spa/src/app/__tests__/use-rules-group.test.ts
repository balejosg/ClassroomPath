import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useRulesGroup } from '../use-rules-group';

type Query = { data?: unknown[]; isSuccess: boolean; isError: boolean; refetch: () => void };

const refetchOwn = vi.fn();
const refetchShared = vi.fn();
const listQuery = vi.fn();
const libraryQuery = vi.fn();

vi.mock('../../lib/dual-trpc-provider', () => ({
  cpTrpcReact: {
    groups: {
      list: { useQuery: (...args: unknown[]) => listQuery(...args) },
      libraryList: { useQuery: (...args: unknown[]) => libraryQuery(...args) },
    },
  },
}));

const pending = (refetch: () => void): Query => ({ isSuccess: false, isError: false, refetch });
const loaded = (data: unknown[], refetch: () => void): Query => ({
  data,
  isSuccess: true,
  isError: false,
  refetch,
});
const failed = (refetch: () => void): Query => ({ isSuccess: false, isError: true, refetch });

function resolve(groupId: string | null, known: Parameters<typeof useRulesGroup>[1] = null) {
  return renderHook(() => useRulesGroup(groupId, known)).result.current;
}

describe('useRulesGroup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listQuery.mockReturnValue(pending(refetchOwn));
    libraryQuery.mockReturnValue(pending(refetchShared));
  });

  it('does not query without a group or when navigation already carries it', () => {
    expect(resolve(null)).toEqual({ kind: 'idle' });
    expect(resolve('g1', { id: 'g1', name: 'Uno' })).toEqual({
      kind: 'ready',
      group: { id: 'g1', name: 'Uno' },
    });
    for (const query of [listQuery, libraryQuery]) {
      expect(query.mock.calls.every(([, options]) => options.enabled === false)).toBe(true);
    }
  });

  it('ignores a carried group that is not the one in the URL', () => {
    expect(resolve('g2', { id: 'g1', name: 'Uno' })).toEqual({ kind: 'loading' });
  });

  it('prefers a manageable group and only then asks for the shared ones', () => {
    listQuery.mockReturnValue(loaded([{ id: 'g1', name: 'uno', displayName: 'Uno' }], refetchOwn));
    expect(resolve('g1')).toEqual({ kind: 'ready', group: { id: 'g1', name: 'Uno' } });
    expect(libraryQuery).toHaveBeenLastCalledWith(undefined, { enabled: false });

    expect(resolve('g2')).toEqual({ kind: 'loading' });
    expect(libraryQuery).toHaveBeenLastCalledWith(undefined, { enabled: true });
  });

  it('opens shared groups read only and reports unknown ones', () => {
    listQuery.mockReturnValue(loaded([], refetchOwn));
    libraryQuery.mockReturnValue(
      loaded([{ id: 'g2', name: 'dos', displayName: null }], refetchShared)
    );

    expect(resolve('g2')).toEqual({
      kind: 'ready',
      group: { id: 'g2', name: 'dos', readOnly: true },
    });
    expect(resolve('g3')).toEqual({ kind: 'missing' });
  });

  it('offers a retry of the query that failed', () => {
    listQuery.mockReturnValue(failed(refetchOwn));
    const ownError = resolve('g1');
    if (ownError.kind === 'error') ownError.retry();
    expect(refetchOwn).toHaveBeenCalledTimes(1);

    listQuery.mockReturnValue(loaded([], refetchOwn));
    libraryQuery.mockReturnValue(failed(refetchShared));
    const sharedError = resolve('g1');
    if (sharedError.kind === 'error') sharedError.retry();
    expect(refetchShared).toHaveBeenCalledTimes(1);
  });
});
