import { describe, expect, it } from 'vitest';

import {
  getClassroomDetailTabFromSearch,
  getClassroomIdFromPathname,
  getGroupIdFromPathname,
  getPathForClassroom,
  getPathForGroup,
  getPathForTab,
  getTabFromPathname,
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
