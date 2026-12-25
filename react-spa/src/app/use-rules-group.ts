import { cpTrpcReact } from '../lib/dual-trpc-provider';
import type { SelectedGroupState } from './classroom-path-shell-state';

export type RulesGroupState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; group: SelectedGroupState }
  | { kind: 'missing' }
  | { kind: 'error'; retry: () => void };

type GroupSummary = { id: string; name: string; displayName?: string | null };

function toSelectedGroup(group: GroupSummary, readOnly: boolean): SelectedGroupState {
  return {
    id: group.id,
    name: group.displayName || group.name,
    ...(readOnly ? { readOnly: true } : {}),
  };
}

/**
 * Resolves the group named by a `/policies/:groupId` URL. Navigation inside the app already
 * knows the group; a reload or a shared link does not, so it is looked up among the groups
 * the user can manage first and then among the ones shared in the library (read only).
 */
export function useRulesGroup(
  groupId: string | null,
  known: SelectedGroupState | null
): RulesGroupState {
  const knownGroup = known !== null && known.id === groupId ? known : null;
  const needsLookup = groupId !== null && knownGroup === null;

  const ownQuery = cpTrpcReact.groups.list.useQuery(undefined, { enabled: needsLookup });
  const ownGroup = ownQuery.data?.find((group) => group.id === groupId);
  const needsLibrary = needsLookup && ownQuery.isSuccess && ownGroup === undefined;
  const libraryQuery = cpTrpcReact.groups.libraryList.useQuery(undefined, {
    enabled: needsLibrary,
  });
  const sharedGroup = libraryQuery.data?.find((group) => group.id === groupId);

  if (groupId === null) return { kind: 'idle' };
  if (knownGroup) return { kind: 'ready', group: knownGroup };
  if (ownGroup) return { kind: 'ready', group: toSelectedGroup(ownGroup, false) };
  if (ownQuery.isError) return { kind: 'error', retry: () => void ownQuery.refetch() };
  if (!ownQuery.isSuccess) return { kind: 'loading' };
  if (sharedGroup) return { kind: 'ready', group: toSelectedGroup(sharedGroup, true) };
  if (libraryQuery.isError) return { kind: 'error', retry: () => void libraryQuery.refetch() };
  if (!libraryQuery.isSuccess) return { kind: 'loading' };
  return { kind: 'missing' };
}
