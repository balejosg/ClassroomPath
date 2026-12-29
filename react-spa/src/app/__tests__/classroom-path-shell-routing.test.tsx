import { describe, expect, it } from 'vitest';

import {
  CLASSROOM_FROM_LIST_STATE,
  getClassroomDetailTabFromSearch,
  getClassroomIdFromPathname,
  getClassroomNavigationOptions,
  getDomainRequestsScopeFromSearch,
  getGroupIdFromPathname,
  getPathForClassroom,
  getPathForGroup,
  getPathForTab,
  getTabFromPathname,
  isFromClassroomList,
  normalizeShellPathname,
} from '../classroom-path-shell-routing';

describe('classroom-path-shell-routing', () => {
  it('maps shell paths to tabs and normalizes trailing slashes', () => {
    expect(normalizeShellPathname('/users/')).toBe('/users');
    expect(getTabFromPathname('/policies')).toBe('groups');
    expect(getTabFromPathname('/settings')).toBe('settings');
    expect(getTabFromPathname('/configuracion')).toBe('dashboard');
    expect(getTabFromPathname('/desconocido')).toBe('dashboard');
  });

  it('round-trips classroom and group ids through the URL', () => {
    expect(getPathForClassroom('a b/c')).toBe('/classrooms/a%20b%2Fc');
    expect(getPathForClassroom('room-1', 'apps')).toBe('/classrooms/room-1?tab=apps');
    expect(getClassroomIdFromPathname('/classrooms/a%20b%2Fc')).toBe('a b/c');
    expect(getGroupIdFromPathname(`${getPathForGroup('grp 1')}/`)).toBe('grp 1');
    expect(getTabFromPathname('/classrooms/room-1')).toBe('classrooms');
    expect(getTabFromPathname('/policies/grp-1')).toBe('rules');
  });

  it('ignores paths and tabs that name nothing', () => {
    expect(getClassroomIdFromPathname('/classrooms')).toBeNull();
    expect(getClassroomIdFromPathname('/classrooms/a/b')).toBeNull();
    expect(getClassroomIdFromPathname('/classrooms/%E0%A4%A')).toBeNull();
    expect(getGroupIdFromPathname('/classrooms/room-1')).toBeNull();
    expect(getClassroomDetailTabFromSearch('?tab=schedule')).toBe('schedule');
    expect(getClassroomDetailTabFromSearch('?tab=other')).toBeNull();
    expect(getClassroomDetailTabFromSearch('')).toBeNull();
  });

  it('reads only the exact all scope from the requests URL', () => {
    expect(getDomainRequestsScopeFromSearch('?scope=all')).toBe('all');
    expect(getDomainRequestsScopeFromSearch('?scope=otro')).toBeNull();
    expect(getDomainRequestsScopeFromSearch('?scope=ALL')).toBeNull();
    expect(getDomainRequestsScopeFromSearch('')).toBeNull();
  });

  it('marks the entry of a classroom opened from the list', () => {
    expect(getClassroomNavigationOptions({ pathname: '/classrooms', state: null })).toEqual({
      replace: false,
      state: CLASSROOM_FROM_LIST_STATE,
    });
    expect(getClassroomNavigationOptions({ pathname: '/', state: null })).toEqual({
      replace: false,
      state: null,
    });
    expect(isFromClassroomList(CLASSROOM_FROM_LIST_STATE)).toBe(true);
    expect(isFromClassroomList(null)).toBe(false);
    expect(isFromClassroomList({ selectedGroup: null })).toBe(false);
  });

  it('replaces the entry of one classroom with the next, keeping where it came from', () => {
    for (const state of [CLASSROOM_FROM_LIST_STATE, null]) {
      expect(getClassroomNavigationOptions({ pathname: '/classrooms/room-1', state })).toEqual({
        replace: true,
        state,
      });
    }
  });

  it('returns stable canonical paths for shell tabs', () => {
    expect(getPathForTab('dashboard')).toBe('/');
    expect(getPathForTab('classrooms')).toBe('/classrooms');
    expect(getPathForTab('groups')).toBe('/policies');
    expect(getPathForTab('rules')).toBe('/rules');
    expect(getPathForTab('users')).toBe('/users');
    expect(getPathForTab('domains')).toBe('/domain-requests');
    expect(getPathForTab('settings')).toBe('/settings');
  });
});
