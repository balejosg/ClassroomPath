import { describe, it } from 'node:test';
import assert from 'node:assert';

import {
  groupMachinesByClassroomIdForList,
  presentClassroomBase,
  presentClassroomListItem,
  presentMachineForClassroomList,
  toPublicClassroomName,
  type ClassroomMachineListItem,
} from '../src/services/classrooms/classroom-presenter.js';

describe('classroom-presenter', () => {
  describe('toPublicClassroomName', () => {
    it('prefers displayName when present', () => {
      assert.strictEqual(
        toPublicClassroomName({ name: 'cp-deadbeef00-room-0123abcd', displayName: 'Room A' }),
        'Room A'
      );
    });

    it('extracts name from scoped classroom name when no displayName', () => {
      assert.strictEqual(
        toPublicClassroomName({ name: 'cp-0123456789-lab-abcdef12', displayName: null }),
        'lab'
      );
    });
  });

  describe('presentMachineForClassroomList', () => {
    it('returns null when machine is not assigned to a classroom', () => {
      const now = new Date('2025-01-01T00:00:00.000Z');
      const item = presentMachineForClassroomList(
        {
          id: 'm1',
          hostname: 'pc-1',
          classroomId: null,
          version: '1.0.0',
          lastSeen: now,
        },
        now
      );
      assert.strictEqual(item, null);
    });

    it('computes status and serializes lastSeen', () => {
      const now = new Date('2025-01-01T00:00:00.000Z');
      const lastSeen = new Date(now.getTime() - 10 * 60 * 1000);
      const item = presentMachineForClassroomList(
        {
          id: 'm2',
          hostname: 'pc-2',
          classroomId: 'c1',
          version: null,
          lastSeen,
        },
        now
      );

      assert.ok(item);
      assert.strictEqual(item.classroomId, 'c1');
      assert.strictEqual(item.lastSeen, lastSeen.toISOString());
      assert.strictEqual(item.status, 'stale');
    });
  });

  describe('presentMachineForClassroomList decommission', () => {
    const now = new Date('2025-01-01T00:00:00.000Z');
    const base = { id: 'm3', hostname: 'pc-3', classroomId: 'c1', version: null, lastSeen: now };

    it('exposes null when no decommission is requested', () => {
      assert.strictEqual(presentMachineForClassroomList(base, now)?.decommission, null);
    });

    it('exposes pending, started and failed states with the shared status shape', () => {
      const requestedAt = new Date('2025-01-01T08:00:00.000Z');
      const startedAt = new Date('2025-01-01T08:05:00.000Z');
      const failedAt = new Date('2025-01-01T09:00:00.000Z');
      const row = {
        ...base,
        decommissionCommandId: '44444444-4444-4444-8444-444444444444',
        decommissionRequestedAt: requestedAt,
        decommissionStartedAt: null,
        decommissionAttempt: null,
        decommissionFailedAt: null,
        decommissionLastError: null,
      };
      assert.deepStrictEqual(presentMachineForClassroomList(row, now)?.decommission, {
        state: 'pending',
        requestedAt: requestedAt.toISOString(),
        startedAt: null,
        attempt: null,
        failedAt: null,
        lastError: null,
      });
      assert.strictEqual(
        presentMachineForClassroomList({ ...row, decommissionStartedAt: startedAt }, now)
          ?.decommission?.state,
        'started'
      );
      assert.deepStrictEqual(
        presentMachineForClassroomList(
          {
            ...row,
            decommissionStartedAt: startedAt,
            decommissionAttempt: 5,
            decommissionFailedAt: failedAt,
            decommissionLastError: 'boom',
          },
          now
        )?.decommission,
        {
          state: 'failed',
          requestedAt: requestedAt.toISOString(),
          startedAt: startedAt.toISOString(),
          attempt: 5,
          failedAt: failedAt.toISOString(),
          lastError: 'boom',
        }
      );
    });

    it('never leaks the command id', () => {
      const item = presentMachineForClassroomList(
        {
          ...base,
          decommissionCommandId: '44444444-4444-4444-8444-444444444444',
          decommissionRequestedAt: now,
        },
        now
      );
      assert.ok(!JSON.stringify(item).includes('44444444'));
    });
  });

  describe('groupMachinesByClassroomIdForList', () => {
    it('groups machines by classroomId and skips unassigned machines', () => {
      const now = new Date('2025-01-01T00:00:00.000Z');
      const rows = [
        {
          id: 'm1',
          hostname: 'pc-1',
          classroomId: 'c1',
          version: null,
          lastSeen: now,
        },
        {
          id: 'm2',
          hostname: 'pc-2',
          classroomId: 'c1',
          version: null,
          lastSeen: now,
        },
        {
          id: 'm3',
          hostname: 'pc-3',
          classroomId: null,
          version: null,
          lastSeen: now,
        },
      ];

      const map = groupMachinesByClassroomIdForList(rows, now);
      assert.strictEqual(map.size, 1);
      assert.strictEqual(map.get('c1')?.length, 2);
    });
  });

  describe('presentClassroomBase', () => {
    it('computes currentGroupId/currentGroupSource using schedule fallback', () => {
      const classroom = {
        id: 'c1',
        name: 'cp-0123456789-lab-abcdef12',
        displayName: null,
        defaultGroupId: null,
        activeGroupId: null,
        captivePortalDomains: ['wifi.example'],
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        updatedAt: new Date('2025-01-02T00:00:00.000Z'),
      };

      const presented = presentClassroomBase({ classroom, scheduleGroupId: 'g-schedule' });
      assert.strictEqual(presented.currentGroupId, 'g-schedule');
      assert.strictEqual(presented.currentGroupSource, 'schedule');
      assert.deepStrictEqual(presented.captivePortalDomains, ['wifi.example']);
      assert.strictEqual(presented.activeGroupUnrestricted, false);
    });

    it('resolves manual free browsing before schedule and default groups', () => {
      const presented = presentClassroomBase({
        classroom: {
          id: 'c2',
          name: 'cp-0123456789-free-abcdef12',
          displayName: 'Free Lab',
          defaultGroupId: 'g-default',
          activeGroupId: null,
          activeUnrestricted: true,
          captivePortalDomains: [],
          createdAt: null,
          updatedAt: null,
        },
        scheduleGroupId: 'g-schedule',
      });

      assert.strictEqual(presented.activeGroupUnrestricted, true);
      assert.strictEqual(presented.currentGroupId, null);
      assert.strictEqual(presented.currentGroupSource, 'manual');
    });
  });

  describe('presentClassroomListItem', () => {
    it('computes classroom status and counts', () => {
      const classroom = {
        id: 'c1',
        name: 'cp-0123456789-lab-abcdef12',
        displayName: 'Lab',
        defaultGroupId: null,
        activeGroupId: null,
        captivePortalDomains: ['portal.school.example'],
        createdAt: null,
        updatedAt: null,
      };

      const machines: ClassroomMachineListItem[] = [
        {
          id: 'm1',
          hostname: 'pc-1',
          classroomId: 'c1',
          version: null,
          lastSeen: null,
          status: 'online',
        },
        {
          id: 'm2',
          hostname: 'pc-2',
          classroomId: 'c1',
          version: null,
          lastSeen: null,
          status: 'offline',
        },
      ];

      const presented = presentClassroomListItem({
        classroom,
        scheduleGroupId: null,
        machines,
      });

      assert.strictEqual(presented.machineCount, 2);
      assert.strictEqual(presented.onlineMachineCount, 1);
      assert.strictEqual(presented.status, 'degraded');
      assert.deepStrictEqual(presented.captivePortalDomains, ['portal.school.example']);
    });

    it('adds currentClass only when the presenter receives it', () => {
      const classroom = {
        id: 'c1',
        name: 'cp-0123456789-lab-abcdef12',
        displayName: 'Lab',
        defaultGroupId: null,
        activeGroupId: null,
        captivePortalDomains: [],
        createdAt: null,
        updatedAt: null,
      };
      const currentClass = { teacherName: 'Ana', endsAt: '2026-12-04T10:25:00.000Z' };

      assert.strictEqual(
        'currentClass' in
          presentClassroomListItem({ classroom, scheduleGroupId: null, machines: [] }),
        false
      );
      const nullClass = presentClassroomListItem({
        classroom,
        scheduleGroupId: null,
        machines: [],
        currentClass: null,
      });
      assert.strictEqual('currentClass' in nullClass, true);
      assert.strictEqual(nullClass.currentClass, null);
      const withClass = presentClassroomListItem({
        classroom,
        scheduleGroupId: null,
        machines: [],
        currentClass,
      });
      assert.deepStrictEqual(withClass.currentClass, currentClass);
    });
  });

  describe('machine health presentation', () => {
    const now = new Date('2026-12-04T09:42:00.000Z');
    const base = {
      id: 'm1',
      hostname: 'pc-1',
      classroomId: 'c1',
      version: null,
      lastSeen: new Date(now.getTime() - 60_000),
    };
    const snapshot = {
      status: 'DEGRADED',
      reasonCodes: ['watchdog_stale'],
      firewallActive: true,
      dnsResolving: null,
      reportedAt: new Date('2026-12-04T09:41:00.000Z'),
    };

    it('omits health when no health map is supplied', () => {
      const item = presentMachineForClassroomList(base, now);
      assert.ok(item);
      assert.strictEqual('health' in item, false);
    });

    it('formats health for connected machines without decommission', () => {
      const item = presentMachineForClassroomList(base, now, new Map([['pc-1', snapshot]]));
      assert.deepStrictEqual(item?.health, {
        status: 'DEGRADED',
        reasonCodes: ['watchdog_stale'],
        firewallActive: true,
        dnsResolving: null,
        reportedAt: '2026-12-04T09:41:00.000Z',
      });
    });

    it('sets health to null when connected without a useful report', () => {
      const item = presentMachineForClassroomList(base, now, new Map());
      assert.strictEqual('health' in (item ?? {}), true);
      assert.strictEqual(item?.health, null);
    });

    it('sets health to null for offline and decommissioning machines', () => {
      const offline = presentMachineForClassroomList(
        { ...base, lastSeen: new Date(now.getTime() - 10 * 60_000) },
        now,
        new Map([['pc-1', snapshot]])
      );
      assert.strictEqual(offline?.health, null);

      const decommissioning = presentMachineForClassroomList(
        {
          ...base,
          decommissionCommandId: 'cmd-1',
          decommissionRequestedAt: now,
        },
        now,
        new Map([['pc-1', snapshot]])
      );
      assert.strictEqual(decommissioning?.health, null);
    });
  });
});
