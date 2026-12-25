import { describe, expect, it } from 'vitest';

import { getShellTitle, readSelectedGroupFromHistory } from '../classroom-path-shell-state';

describe('classroom-path-shell-state', () => {
  it('builds admin and teacher titles from shell state', () => {
    expect(
      getShellTitle({
        activeTab: 'dashboard',
        admin: true,
        selectedGroup: null,
      })
    ).toBe('Overview');
    expect(
      getShellTitle({
        activeTab: 'users',
        admin: false,
        selectedGroup: null,
      })
    ).toBe('My dashboard');
  });

  it('uses the selected group name for rules titles', () => {
    expect(
      getShellTitle({
        activeTab: 'rules',
        admin: true,
        selectedGroup: { id: 'grp-1', name: 'Grupo Demo' },
      })
    ).toBe('Rules: Grupo Demo');
  });
});

describe('readSelectedGroupFromHistory', () => {
  it('reads the group carried by in-app navigation', () => {
    expect(
      readSelectedGroupFromHistory({ selectedGroup: { id: 'g1', name: 'Grupo 1', readOnly: true } })
    ).toEqual({ id: 'g1', name: 'Grupo 1', readOnly: true });
  });

  it.each([null, 'x', {}, { selectedGroup: null }, { selectedGroup: { id: 1, name: 'x' } }])(
    'ignores unrelated history state %j',
    (state) => {
      expect(readSelectedGroupFromHistory(state)).toBeNull();
    }
  );
});
