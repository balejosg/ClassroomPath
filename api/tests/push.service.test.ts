import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import webPush from 'web-push';

import { openpathDb, whitelistGroups } from '../src/db/openpath.js';
import {
  deleteTenantPushSubscription,
  getTenantPushStatus,
  getTenantVapidPublicKey,
  notifyTenantTeachersOfNewRequest,
} from '../src/services/push.service.js';
import type { TenantProcedureContext } from '../src/trpc/tenant-procedure-helpers.js';

const ORIGINAL_ENV = {
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  VAPID_CONTACT: process.env.VAPID_CONTACT,
};

afterEach(() => {
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
});

describe('push service', () => {
  it('reports VAPID availability from runtime configuration', () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    assert.deepStrictEqual(getTenantVapidPublicKey(), {
      publicKey: 'public-key',
      enabled: true,
    });
  });

  it('reports disabled notifications before querying subscriptions', async () => {
    delete process.env.VAPID_PUBLIC_KEY;
    delete process.env.VAPID_PRIVATE_KEY;

    const result = await notifyTenantTeachersOfNewRequest({
      id: 'req_disabled',
      domain: 'example.com',
      reason: null,
      requesterEmail: 'student@example.test',
      groupId: 'grp-1',
      machineHostname: null,
    });

    assert.deepStrictEqual(result, { sent: 0, failed: 0, disabled: true });
  });

  it('serializes existing push subscriptions for the current user', async () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    const rows = [
      {
        id: 'push_123',
        userId: 'teacher_1',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/device',
        p256dh: 'p256dh',
        auth: 'auth',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ];
    const selectMock = mock.method(openpathDb, 'select', () => ({
      from: () => ({
        where: async () => rows,
      }),
    }));

    try {
      const status = await getTenantPushStatus({
        user: { sub: 'teacher_1' },
        userRole: 'teacher',
      } as TenantProcedureContext);

      assert.deepStrictEqual(status, {
        pushEnabled: true,
        subscriptionCount: 1,
        subscriptions: [
          {
            id: 'push_123',
            userId: 'teacher_1',
            groupIds: ['grp-1'],
            scope: 'groups',
            endpoint: 'https://push.example.test/device',
            userAgent: 'Test Browser',
            createdAt: '2026-01-02T03:04:05.000Z',
          },
        ],
      });
    } finally {
      selectMock.mock.restore();
    }
  });

  it('presents legacy admin groups-scope rows as all in status', async () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    const rows = [
      {
        id: 'push_admin_legacy',
        userId: 'admin_1',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/admin-legacy',
        p256dh: 'p256dh',
        auth: 'auth',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ];
    const selectMock = mock.method(openpathDb, 'select', () => ({
      from: () => ({
        where: async () => rows,
      }),
    }));

    try {
      const status = await getTenantPushStatus({
        user: { sub: 'admin_1' },
        userRole: 'admin',
      } as TenantProcedureContext);

      assert.equal(status.subscriptions[0]?.scope, 'all');
    } finally {
      selectMock.mock.restore();
    }
  });

  it('requires an endpoint or subscription id when deleting subscriptions', async () => {
    await assert.rejects(
      () =>
        deleteTenantPushSubscription({
          ctx: { user: { sub: 'teacher_1' } } as TenantProcedureContext,
        }),
      /endpoint or subscriptionId is required/
    );
  });

  it('sends notifications and prunes gone subscriptions', async () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    const rows = [
      {
        id: 'push_ok',
        userId: 'teacher_1',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/ok',
        p256dh: 'p256dh-ok',
        auth: 'auth-ok',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
      {
        id: 'push_gone',
        userId: 'teacher_2',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/gone',
        p256dh: 'p256dh-gone',
        auth: 'auth-gone',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
      {
        id: 'push_failed',
        userId: 'teacher_3',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/failed',
        p256dh: 'p256dh-failed',
        auth: 'auth-failed',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ];
    const groupRow = {
      id: 'grp-1',
      name: 'opaque-grp-1',
      displayName: 'Science Group',
      enabled: 1,
      ownerUserId: null,
      createdAt: null,
      updatedAt: null,
    };
    const selectMock = mock.method(openpathDb, 'select', () => ({
      from: (table: unknown) => ({
        where: () =>
          table === whitelistGroups ? { limit: async () => [groupRow] } : Promise.resolve(rows),
      }),
    }));
    const deleteMock = mock.method(openpathDb, 'delete', () => ({
      where: async () => undefined,
    }));
    const setVapidMock = mock.method(webPush, 'setVapidDetails', () => undefined);
    const sendMock = mock.method(
      webPush,
      'sendNotification',
      (subscription: { endpoint: string }) => {
        if (subscription.endpoint.endsWith('/gone')) {
          return Promise.reject(Object.assign(new Error('Gone'), { statusCode: 410 }));
        }
        if (subscription.endpoint.endsWith('/failed')) {
          return Promise.reject(new Error('Transient failure'));
        }
        return Promise.resolve({ statusCode: 201 });
      }
    );

    try {
      const result = await notifyTenantTeachersOfNewRequest({
        id: 'req_push',
        domain: 'science.example',
        reason: 'lesson',
        requesterEmail: 'student@example.test',
        groupId: 'grp-1',
        machineHostname: null,
      });

      assert.deepStrictEqual(result, { sent: 1, failed: 2 });
      assert.strictEqual(setVapidMock.mock.callCount(), 1);
      assert.strictEqual(sendMock.mock.callCount(), 3);
      const payload = JSON.parse(sendMock.mock.calls[0]?.arguments[1] as string) as {
        actions?: Array<{ action?: string; title?: string }>;
        body?: string;
        data?: { approvalUrl?: string; url?: string };
        title?: string;
      };
      assert.strictEqual(payload.title, 'New domain request');
      assert.strictEqual(payload.body, 'science.example is requesting access - Science Group');
      assert.deepStrictEqual(payload.actions, [{ action: 'approve', title: 'Approve' }]);
      assert.strictEqual(payload.data?.approvalUrl, '/domain-requests/approve/req_push');
      assert.strictEqual(payload.data?.url, '/domain-requests?highlight=req_push');
      assert.strictEqual(deleteMock.mock.callCount(), 1);
    } finally {
      selectMock.mock.restore();
      deleteMock.mock.restore();
      setVapidMock.mock.restore();
      sendMock.mock.restore();
    }
  });

  it('supports Spanish push payload copy when requested', async () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    const rows = [
      {
        id: 'push_es',
        userId: 'teacher_1',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/es',
        p256dh: 'p256dh-es',
        auth: 'auth-es',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ];
    const groupRow = {
      id: 'grp-1',
      name: 'opaque-grp-1',
      displayName: 'Grupo Ciencia',
      enabled: 1,
      ownerUserId: null,
      createdAt: null,
      updatedAt: null,
    };
    const selectMock = mock.method(openpathDb, 'select', () => ({
      from: (table: unknown) => ({
        where: () =>
          table === whitelistGroups ? { limit: async () => [groupRow] } : Promise.resolve(rows),
      }),
    }));
    const setVapidMock = mock.method(webPush, 'setVapidDetails', () => undefined);
    const sendMock = mock.method(webPush, 'sendNotification', () =>
      Promise.resolve({ statusCode: 201 })
    );

    try {
      await notifyTenantTeachersOfNewRequest(
        {
          id: 'req_push_es',
          domain: 'science.example',
          reason: 'lesson',
          requesterEmail: 'student@example.test',
          groupId: 'grp-1',
          machineHostname: null,
        },
        { locale: 'es' }
      );

      const payload = JSON.parse(sendMock.mock.calls[0]?.arguments[1] as string) as {
        actions?: Array<{ action?: string; title?: string }>;
        body?: string;
        title?: string;
      };
      assert.strictEqual(payload.title, 'Nueva solicitud de dominio');
      assert.strictEqual(payload.body, 'science.example solicita acceso - Grupo Ciencia');
      assert.deepStrictEqual(payload.actions, [{ action: 'approve', title: 'Aprobar' }]);
    } finally {
      selectMock.mock.restore();
      setVapidMock.mock.restore();
      sendMock.mock.restore();
    }
  });

  it('names local-file requests in the push payload', async () => {
    process.env.VAPID_PUBLIC_KEY = 'public-key';
    process.env.VAPID_PRIVATE_KEY = 'private-key';
    process.env.VAPID_CONTACT = 'mailto:admin@example.test';

    const rows = [
      {
        id: 'push_es',
        userId: 'teacher_1',
        groupIds: ['grp-1'],
        scope: 'groups',
        endpoint: 'https://push.example.test/es',
        p256dh: 'p256dh-es',
        auth: 'auth-es',
        userAgent: 'Test Browser',
        createdAt: new Date('2026-01-02T03:04:05.000Z'),
      },
    ];
    const groupRow = {
      id: 'grp-1',
      name: 'opaque-grp-1',
      displayName: 'Grupo Ciencia',
      enabled: 1,
      ownerUserId: null,
      createdAt: null,
      updatedAt: null,
    };
    const selectMock = mock.method(openpathDb, 'select', () => ({
      from: (table: unknown) => ({
        where: () =>
          table === whitelistGroups ? { limit: async () => [groupRow] } : Promise.resolve(rows),
      }),
    }));
    const setVapidMock = mock.method(webPush, 'setVapidDetails', () => undefined);
    const sendMock = mock.method(webPush, 'sendNotification', () =>
      Promise.resolve({ statusCode: 201 })
    );

    try {
      await notifyTenantTeachersOfNewRequest(
        {
          id: 'req_push_es',
          domain: 'file://',
          reason: 'lesson',
          requesterEmail: 'student@example.test',
          groupId: 'grp-1',
          machineHostname: null,
        },
        { locale: 'es' }
      );

      const payload = JSON.parse(sendMock.mock.calls[0]?.arguments[1] as string) as {
        actions?: Array<{ action?: string; title?: string }>;
        body?: string;
        title?: string;
      };
      assert.strictEqual(payload.title, 'Nueva solicitud de desbloqueo');
      assert.strictEqual(payload.body, 'Archivos del equipo - Grupo Ciencia');
      assert.deepStrictEqual(payload.actions, [{ action: 'approve', title: 'Aprobar' }]);
    } finally {
      selectMock.mock.restore();
      setVapidMock.mock.restore();
      sendMock.mock.restore();
    }
  });
});
