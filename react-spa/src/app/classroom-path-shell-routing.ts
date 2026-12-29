export type AppTab =
  | 'dashboard'
  | 'classrooms'
  | 'groups'
  | 'rules'
  | 'users'
  | 'domains'
  | 'settings';

export const CLASSROOM_DETAIL_TABS = ['settings', 'machines', 'schedule', 'apps'] as const;
export type ClassroomDetailTab = (typeof CLASSROOM_DETAIL_TABS)[number];

/** History state of a classroom entry pushed from the classroom list. */
export const CLASSROOM_FROM_LIST_STATE = { classroomFromList: true } as const;

export function normalizeShellPathname(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed.length === 0 ? '/' : trimmed;
}

export function getTabFromPathname(pathname: string): AppTab {
  const normalized = normalizeShellPathname(pathname);

  if (normalized === '/' || normalized.startsWith('/dashboard')) return 'dashboard';
  if (normalized.startsWith('/classrooms')) return 'classrooms';
  if (getGroupIdFromPathname(normalized) !== null) return 'rules';
  if (normalized.startsWith('/policies')) return 'groups';
  if (normalized.startsWith('/rules')) return 'rules';
  if (normalized.startsWith('/users')) return 'users';
  if (normalized.startsWith('/domain-requests')) return 'domains';
  if (normalized.startsWith('/settings')) return 'settings';

  return 'dashboard';
}

function getIdSegment(pathname: string, base: string): string | null {
  const [root, segment, ...rest] = normalizeShellPathname(pathname).slice(1).split('/');
  if (root !== base || !segment || rest.length > 0) return null;

  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export function getClassroomIdFromPathname(pathname: string): string | null {
  return getIdSegment(pathname, 'classrooms');
}

export function getGroupIdFromPathname(pathname: string): string | null {
  return getIdSegment(pathname, 'policies');
}

export function getClassroomDetailTabFromSearch(search: string): ClassroomDetailTab | null {
  const tab = new URLSearchParams(search).get('tab');
  return CLASSROOM_DETAIL_TABS.find((candidate) => candidate === tab) ?? null;
}

export function getDomainRequestsScopeFromSearch(search: string): 'all' | null {
  return new URLSearchParams(search).get('scope') === 'all' ? 'all' : null;
}

export function getPathForClassroom(classroomId: string, tab?: ClassroomDetailTab): string {
  const path = `/classrooms/${encodeURIComponent(classroomId)}`;
  return tab ? `${path}?tab=${tab}` : path;
}

/**
 * How to navigate to a classroom from `location`. From another classroom the entry is replaced
 * and keeps its state; otherwise one is pushed, marked when it comes from the list.
 */
export function getClassroomNavigationOptions(location: { pathname: string; state: unknown }): {
  replace: boolean;
  state: unknown;
} {
  if (getClassroomIdFromPathname(location.pathname) !== null) {
    return { replace: true, state: location.state };
  }

  const fromList = getTabFromPathname(location.pathname) === 'classrooms';
  return { replace: false, state: fromList ? CLASSROOM_FROM_LIST_STATE : null };
}

export function isFromClassroomList(state: unknown): boolean {
  return typeof state === 'object' && state !== null && 'classroomFromList' in state;
}

export function getPathForGroup(groupId: string): string {
  return `/policies/${encodeURIComponent(groupId)}`;
}

export function getPathForTab(tab: AppTab): string {
  switch (tab) {
    case 'dashboard':
      return '/';
    case 'classrooms':
      return '/classrooms';
    case 'groups':
      return '/policies';
    case 'rules':
      return '/rules';
    case 'users':
      return '/users';
    case 'domains':
      return '/domain-requests';
    case 'settings':
      return '/settings';
    default:
      return '/';
  }
}
