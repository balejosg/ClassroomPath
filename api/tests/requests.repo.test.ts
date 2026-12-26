import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { eq, inArray } from 'drizzle-orm';

import { openpathDb, requests, whitelistGroups } from '../src/db/openpath.js';
import {
  deleteRequestById,
  listPendingRequestsByDomain,
  getRecentRequestsForGroup,
  insertRequest,
  resolveRequest,
} from '../src/db/openpath-repos/requests.repo.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
// The physical `requests` table enforces group_id NOT NULL + a whitelist_groups
// FK (schema.sql), stricter than the nullable Drizzle mirror type. Seed a real
// group so inserts satisfy that constraint -- same pattern as
// whitelist-rules.repo.test.ts.
const GROUP_ID = `req_repo_group_${RUN_ID}`;
const GROUP_ID_2 = `req_repo_group_2_${RUN_ID}`;
const createdRequestIds = new Set<string>();

before(async () => {
  await openpathDb.insert(whitelistGroups).values([
    {
      id: GROUP_ID,
      name: `requests-repo-${RUN_ID}`.slice(0, 100),
      displayName: 'Requests Repo Test Group',
      enabled: 1,
    },
    {
      id: GROUP_ID_2,
      name: `requests-repo-2-${RUN_ID}`.slice(0, 100),
      displayName: 'Requests Repo Test Group 2',
      enabled: 1,
    },
  ]);
});

after(async () => {
  if (createdRequestIds.size > 0) {
    await openpathDb.delete(requests).where(inArray(requests.id, [...createdRequestIds]));
  }
  await openpathDb
    .delete(whitelistGroups)
    .where(inArray(whitelistGroups.id, [GROUP_ID, GROUP_ID_2]));
});

describe('requests.repo', () => {
  it('insertRequest returns the created row; listPendingRequestsByDomain is case-insensitive and group-scoped', async () => {
    const id = `req_${RUN_ID}_1`;
    createdRequestIds.add(id);

    const created = await insertRequest({
      id,
      domain: `pending-${RUN_ID}.example`,
      reason: 'characterization',
      requesterEmail: 'repo-test@test.local',
      groupId: GROUP_ID,
      status: 'pending',
    });
    assert.equal(created?.id, id);

    const found = await listPendingRequestsByDomain(`PENDING-${RUN_ID}.EXAMPLE`, GROUP_ID);
    assert.deepEqual(
      found.map((row) => row.id),
      [id]
    );

    const otherGroup = await listPendingRequestsByDomain(`PENDING-${RUN_ID}.EXAMPLE`, GROUP_ID_2);
    assert.deepEqual(otherGroup, []);

    await resolveRequest(id, {
      status: 'rejected',
      resolvedBy: 'Repo Tester',
      resolutionNote: 'Closed for dedupe check',
    });
    const afterResolved = await listPendingRequestsByDomain(`PENDING-${RUN_ID}.EXAMPLE`, GROUP_ID);
    assert.deepEqual(afterResolved, []);
  });

  it('resolveRequest stamps the full resolution column set and emits NO openpath event', async () => {
    const id = `req_${RUN_ID}_2`;
    createdRequestIds.add(id);
    await insertRequest({
      id,
      domain: `resolve-${RUN_ID}.example`,
      reason: 'characterization',
      requesterEmail: 'repo-test@test.local',
      groupId: GROUP_ID,
      status: 'pending',
    });

    const capture = await startOpenPathNotifyCapture();
    try {
      await resolveRequest(id, {
        status: 'approved',
        resolvedBy: 'Repo Tester',
        resolutionNote: 'Approved from tenant gateway',
      });

      const [row] = await openpathDb.select().from(requests).where(eq(requests.id, id));
      assert.equal(row.status, 'approved');
      assert.equal(row.resolvedBy, 'Repo Tester');
      assert.equal(row.resolutionNote, 'Approved from tenant gateway');
      assert.ok(row.resolvedAt, 'resolvedAt stamped');
      assert.ok(row.updatedAt, 'updatedAt stamped');

      const events = await capture.waitForCount(1, 500);
      assert.equal(events.length, 0, 'request resolution has no notify pairing (F5), by design');
    } finally {
      await capture.stop();
    }
  });

  it('persists and returns the 6 diagnostic columns and nullable requesterEmail in getRecentRequestsForGroup', async () => {
    const id = `req_${RUN_ID}_diag`;
    createdRequestIds.add(id);

    const created = await insertRequest({
      id,
      domain: `diag-${RUN_ID}.example`,
      reason: 'Blocked in lab',
      requesterEmail: null,
      groupId: GROUP_ID,
      status: 'pending',
      source: 'firefox-extension',
      machineHostname: 'lab-pc-07',
      originHost: 'app.example.edu',
      originPage: 'https://app.example.edu/lesson/1',
      clientVersion: '2.4.0',
      errorType: 'dns_blocked',
    });

    assert.equal(created?.requesterEmail, null);
    assert.equal(created?.source, 'firefox-extension');
    assert.equal(created?.machineHostname, 'lab-pc-07');
    assert.equal(created?.originHost, 'app.example.edu');
    assert.equal(created?.originPage, 'https://app.example.edu/lesson/1');
    assert.equal(created?.clientVersion, '2.4.0');
    assert.equal(created?.errorType, 'dns_blocked');

    const recent = await getRecentRequestsForGroup(GROUP_ID, 20);
    const match = recent.find((row) => row.id === id);
    assert.ok(match);
    assert.equal(match.requesterEmail, null);
    assert.equal(match.source, 'firefox-extension');
    assert.equal(match.machineHostname, 'lab-pc-07');
    assert.equal(match.originHost, 'app.example.edu');
    assert.equal(match.originPage, 'https://app.example.edu/lesson/1');
    assert.equal(match.clientVersion, '2.4.0');
    assert.equal(match.errorType, 'dns_blocked');
  });

  it('deleteRequestById removes the row', async () => {
    const id = `req_${RUN_ID}_3`;
    await insertRequest({
      id,
      domain: `delete-${RUN_ID}.example`,
      reason: 'characterization',
      requesterEmail: 'repo-test@test.local',
      groupId: GROUP_ID,
      status: 'pending',
    });
    await deleteRequestById(id);
    const rows = await openpathDb.select().from(requests).where(eq(requests.id, id));
    assert.equal(rows.length, 0);
  });
});
