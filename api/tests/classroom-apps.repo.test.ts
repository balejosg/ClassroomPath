import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { inArray } from 'drizzle-orm';

import {
  classroomApprovedApps,
  classroomAppRequests,
  classrooms,
  machines,
  openpathDb,
} from '../src/db/openpath.js';
import {
  approveAppRequestAndNotify,
  getAppRequestClassroomId,
  getApprovedAppClassroomId,
  listAppRequestsForClassrooms,
  listApprovedAppsForClassroom,
  rejectAppRequest,
  removeApprovedAppAndNotify,
} from '../src/db/openpath-repos/classroom-apps.repo.js';
import { submitClassroomAppRequest } from '@openpath/domain-db/classroom-apps';
import type { DbExecutor } from '../src/openpath/domain-db.js';
import { startOpenPathNotifyCapture } from './helpers/openpath-notify.js';

// 1:1 named coverage for classroom-apps.repo.ts: DTO mapping, id lookups and
// the notify flavors (approve/remove wake every machine of the classroom,
// reject does not).

const RUN_ID = Math.random().toString(36).slice(2, 10);
const CLASSROOM_ID = `capp_room_${RUN_ID}`;
const OTHER_CLASSROOM_ID = `capp_other_${RUN_ID}`;
const HOSTNAMES = [`capp-pc-${RUN_ID}-1`, `capp-pc-${RUN_ID}-2`];
const PUBLISHER = 'O=MICROSOFT CORPORATION, L=REDMOND, S=WASHINGTON, C=US';
const VSCODE = 'VISUAL STUDIO CODE';
const TERMINAL = 'WINDOWS TERMINAL';
const MISSING_ID = `capp_missing_${RUN_ID}`;

async function submit(classroomId: string, productName: string, hostname: string) {
  const result = await submitClassroomAppRequest(openpathDb as unknown as DbExecutor, {
    classroomId,
    machineHostname: hostname,
    publisherName: PUBLISHER,
    productName,
    displayName: productName,
    sampleBinary: `${productName}.exe`,
  });
  assert.ok(result.requestId);
  return result.requestId;
}

before(async () => {
  await openpathDb.insert(classrooms).values([
    { id: CLASSROOM_ID, name: `capp-room-${RUN_ID}`, displayName: 'Apps Room' },
    { id: OTHER_CLASSROOM_ID, name: `capp-other-${RUN_ID}`, displayName: 'Apps Other' },
  ]);
  await openpathDb.insert(machines).values(
    HOSTNAMES.map((hostname, index) => ({
      id: `capp_mach_${RUN_ID}_${String(index)}`,
      hostname,
      classroomId: CLASSROOM_ID,
    }))
  );
});

after(async () => {
  const roomIds = [CLASSROOM_ID, OTHER_CLASSROOM_ID];
  await openpathDb
    .delete(classroomApprovedApps)
    .where(inArray(classroomApprovedApps.classroomId, roomIds));
  await openpathDb
    .delete(classroomAppRequests)
    .where(inArray(classroomAppRequests.classroomId, roomIds));
  await openpathDb.delete(machines).where(inArray(machines.classroomId, roomIds));
  await openpathDb.delete(classrooms).where(inArray(classrooms.id, roomIds));
});

describe('classroom-apps.repo (1:1 named)', () => {
  it('lists requests as DTOs, filters by classroom and status, and resolves the classroom id', async () => {
    const requestId = await submit(CLASSROOM_ID, TERMINAL, HOSTNAMES[0] as string);
    await submit(OTHER_CLASSROOM_ID, TERMINAL, HOSTNAMES[1] as string);

    const listed = await listAppRequestsForClassrooms({ classroomIds: [CLASSROOM_ID] });
    assert.equal(listed.length, 1);
    const [dto] = listed;
    assert.equal(dto?.id, requestId);
    assert.equal(dto?.classroomId, CLASSROOM_ID);
    assert.equal(dto?.status, 'pending');
    assert.equal(dto?.publisherOrganization, 'MICROSOFT CORPORATION');
    assert.equal(dto?.interpreterWarning, true);
    assert.equal(dto?.resolvedAt, null);
    assert.deepEqual(dto?.machineHostnames, [HOSTNAMES[0]]);

    assert.deepEqual(
      await listAppRequestsForClassrooms({ classroomIds: [CLASSROOM_ID], status: 'rejected' }),
      []
    );
    assert.equal(await getAppRequestClassroomId(requestId), CLASSROOM_ID);
    assert.equal(await getAppRequestClassroomId(MISSING_ID), null);
  });

  it('rejecting resolves the request without waking the machines', async () => {
    const requestId = await submit(CLASSROOM_ID, VSCODE, HOSTNAMES[0] as string);
    const capture = await startOpenPathNotifyCapture();
    try {
      const rejected = await rejectAppRequest(requestId, 'teacher@example.com', 'No hace falta');
      assert.deepEqual(rejected, { classroomId: CLASSROOM_ID });
      assert.equal((await capture.waitForCount(1, 400)).length, 0);
    } finally {
      await capture.stop();
    }

    const [dto] = await listAppRequestsForClassrooms({
      classroomIds: [CLASSROOM_ID],
      status: 'rejected',
    });
    assert.equal(dto?.id, requestId);
    assert.equal(dto?.resolvedBy, 'teacher@example.com');
    assert.equal(dto?.resolutionNote, 'No hace falta');
    assert.ok(dto?.resolvedAt);
  });

  it('approving and removing an app each wake every machine of the classroom', async () => {
    const requestId = await submit(CLASSROOM_ID, 'GIMP', HOSTNAMES[1] as string);
    const capture = await startOpenPathNotifyCapture();
    try {
      const approved = await approveAppRequestAndNotify(requestId, 'teacher@example.com');
      assert.equal(approved.classroomId, CLASSROOM_ID);
      assert.equal(await getApprovedAppClassroomId(approved.approvedAppId), CLASSROOM_ID);

      const apps = await listApprovedAppsForClassroom(CLASSROOM_ID);
      const app = apps.find((entry) => entry.id === approved.approvedAppId);
      assert.equal(app?.productName, 'GIMP');
      assert.equal(app?.approvedBy, 'teacher@example.com');
      assert.equal(app?.sourceRequestId, requestId);
      assert.equal(app?.publisherOrganization, 'MICROSOFT CORPORATION');

      const afterApprove = await capture.waitForCount(1);
      assert.equal(afterApprove.length, 1);
      assert.equal(afterApprove[0]?.type, 'machine-refresh');
      assert.deepEqual([...(afterApprove[0]?.hostnames ?? [])].sort(), [...HOSTNAMES].sort());

      const removed = await removeApprovedAppAndNotify(approved.approvedAppId);
      assert.deepEqual(removed, { classroomId: CLASSROOM_ID });
      const afterRemove = await capture.waitForCount(2);
      assert.equal(afterRemove.length, 2);
      assert.equal(afterRemove[1]?.type, 'machine-refresh');
    } finally {
      await capture.stop();
    }

    assert.equal(await getApprovedAppClassroomId(MISSING_ID), null);
    assert.deepEqual(await listApprovedAppsForClassroom(CLASSROOM_ID), []);
  });
});
