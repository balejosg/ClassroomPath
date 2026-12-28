/**
 * ClassroomPath classrooms integration tests (/cp/trpc/classrooms.*)
 */

import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import { test, describe } from 'node:test';
import assert from 'node:assert';
import { and, eq } from 'drizzle-orm';

import {
  trpcQuery,
  trpcMutate,
  parseTRPC,
  bearerAuth,
  assertStatus,
  resetDb,
  uniqueEmail,
} from '../test-utils.js';
import {
  bootstrapOrg,
  ensureOpenPathUser,
  signToken,
  approveOrganizationMember,
  useIntegrationServer,
} from './harness.js';
import { createTenantScenario, withFrozenDate } from './scenario-builder.js';

import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { db } from '../../src/db/index.js';
import * as cpSchema from '../../src/db/schema.js';

const integration = useIntegrationServer({ resetBeforeStart: true });

function buildScenario() {
  return createTenantScenario({ baseUrl: integration.baseUrl, jwtSecret: TEST_JWT_SECRET });
}

async function createGroup(admin: { token: string }, name: string): Promise<{ groupId: string }> {
  const scenario = buildScenario();
  const group = await scenario.createGroup({ token: admin.token, name });
  return { groupId: group.id };
}

async function createClassroom(
  admin: { token: string },
  params: { defaultGroupId?: string; name?: string; displayName?: string }
): Promise<{
  classroomId: string;
}> {
  const scenario = buildScenario();
  const classroom = await scenario.createClassroom({
    token: admin.token,
    name: params.name ?? 'classrooms-test-classroom',
    displayName: params.displayName ?? 'Classrooms Classroom',
    defaultGroupId: params.defaultGroupId,
  });
  return { classroomId: classroom.id };
}

describe('ClassroomPath classrooms integration (/cp/trpc)', async () => {
  test('classrooms.list/getById include currentGroupId from schedule (or default)', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin } = await scenario.createOrgAdmin({
      userId: 'classrooms-admin',
      name: 'Admin User',
      organizationName: 'Classrooms Test Org',
    });

    const defaultGroup = await scenario.createGroup({ actor: admin, name: 'default-group' });
    const scheduledGroup = await scenario.createGroup({ actor: admin, name: 'scheduled-group' });
    const classroom = await scenario.createClassroom({
      actor: admin,
      name: 'classrooms-test-classroom',
      displayName: 'Classrooms Classroom',
      defaultGroupId: defaultGroup.id,
    });

    // Fixed local time: Tuesday 10:30 -> should match schedule dayOfWeek=2 (Tue)
    const inSlot = new Date(2026, 1, 3, 10, 30, 0, 0);
    await withFrozenDate(inSlot, async () => {
      await scenario.createWeeklySchedule({
        actor: admin,
        classroomId: classroom.id,
        groupId: scheduledGroup.id,
        dayOfWeek: 2,
        startTime: '10:00',
        endTime: '11:00',
      });

      const listResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.list',
        undefined,
        bearerAuth(admin.token)
      );
      assertStatus(listResp, 200);
      const { data: list } = (await parseTRPC(listResp)) as { data: any[] };
      const row = list.find((c) => c.id === classroom.id);
      assert.ok(row, 'classroom should be in list');
      assert.strictEqual(row.defaultGroupId, defaultGroup.id);
      assert.strictEqual(row.activeGroupId, null);
      assert.strictEqual(row.currentGroupId, scheduledGroup.id);
      assert.strictEqual(row.currentGroupSource, 'schedule');

      const getResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.getById',
        { id: classroom.id },
        bearerAuth(admin.token)
      );
      assertStatus(getResp, 200);
      const { data: got } = (await parseTRPC(getResp)) as { data: any };
      assert.strictEqual(got.id, classroom.id);
      assert.strictEqual(got.currentGroupId, scheduledGroup.id);
      assert.strictEqual(got.currentGroupSource, 'schedule');
    });

    // Outside the slot -> fallback to default group
    const outOfSlot = new Date(2026, 1, 3, 12, 0, 0, 0);
    await withFrozenDate(outOfSlot, async () => {
      const getResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.getById',
        { id: classroom.id },
        bearerAuth(admin.token)
      );
      assertStatus(getResp, 200);
      const { data: got } = (await parseTRPC(getResp)) as { data: any };
      assert.strictEqual(got.currentGroupId, defaultGroup.id);
      assert.strictEqual(got.currentGroupSource, 'default');
    });
  });

  test('classrooms.list/getById expose readable group names for teacher-facing default and current groups', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-readable-admin',
      organizationName: 'Readable Classroom Org',
    });

    const adminGroup = await scenario.createGroup({
      token: admin.token,
      name: 'admin-readable-group',
      displayName: 'Plan Admin Visible',
    });

    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-readable',
      displayName: 'Aula Visible',
      defaultGroupId: adminGroup.id,
    });

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-readable-teacher',
      name: 'Teacher Viewer',
      groupIds: [],
    });

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(teacher.token)
    );
    assertStatus(listResp, 200);
    const { data: list } = (await parseTRPC(listResp)) as { data: any[] };
    const row = list.find((c) => c.id === classroom.id);
    assert.ok(row, 'classroom should be present for teacher');
    assert.strictEqual(row.defaultGroupId, adminGroup.id);
    assert.strictEqual(row.currentGroupId, adminGroup.id);
    assert.strictEqual(row.currentGroupSource, 'default');
    assert.strictEqual(row.defaultGroupDisplayName, 'Plan Admin Visible');
    assert.strictEqual(row.currentGroupDisplayName, 'Plan Admin Visible');

    const getResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.getById',
      { id: classroom.id },
      bearerAuth(teacher.token)
    );
    assertStatus(getResp, 200);
    const { data: got } = (await parseTRPC(getResp)) as { data: any };
    assert.strictEqual(got.defaultGroupDisplayName, 'Plan Admin Visible');
    assert.strictEqual(got.currentGroupDisplayName, 'Plan Admin Visible');
  });

  test('teacher can obtain an enrollment ticket for a tenant classroom without a default group', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-groupless-admin',
      organizationName: 'Groupless Enrollment Org',
    });

    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-groupless',
      displayName: 'Aula Sin Grupo',
    });

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-groupless-teacher',
      name: 'Teacher Groupless',
      groupIds: [],
    });

    const ticketResponse = await fetch(
      `${integration.baseUrl}/api/enroll/${encodeURIComponent(classroom.id)}/ticket`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacher.token}`,
        },
      }
    );

    assertStatus(ticketResponse, 200);
    const ticket = (await ticketResponse.json()) as {
      success: boolean;
      enrollmentToken?: string;
      classroomId?: string;
    };
    assert.strictEqual(ticket.success, true);
    assert.strictEqual(ticket.classroomId, classroom.id);
    assert.ok(ticket.enrollmentToken);
  });

  test('teacher cannot obtain an enrollment ticket for a tenant classroom with an inaccessible group', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-group-scoped-admin',
      organizationName: 'Grouped Enrollment Org',
    });

    const group = await scenario.createGroup({
      token: admin.token,
      name: 'grouped-enrollment-group',
      displayName: 'Grouped Enrollment Group',
    });

    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-grouped',
      displayName: 'Aula Con Grupo',
      defaultGroupId: group.id,
    });

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-group-scoped-teacher',
      name: 'Teacher Group Scoped',
      groupIds: [],
    });

    const ticketResponse = await fetch(
      `${integration.baseUrl}/api/enroll/${encodeURIComponent(classroom.id)}/ticket`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${teacher.token}`,
        },
      }
    );

    assertStatus(ticketResponse, 403);
    const payload = (await ticketResponse.json()) as {
      success: boolean;
      error?: string;
    };
    assert.strictEqual(payload.success, false);
    assert.match(payload.error ?? '', /access/i);
  });

  test('teacher can obtain an enrollment ticket when classroom access resolves through the current schedule', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-scheduled-enrollment-admin',
      organizationName: 'Scheduled Enrollment Org',
    });

    const defaultGroup = await scenario.createGroup({
      token: admin.token,
      name: 'scheduled-enrollment-default-group',
      displayName: 'Scheduled Enrollment Default Group',
    });
    const scheduledGroup = await scenario.createGroup({
      token: admin.token,
      name: 'scheduled-enrollment-current-group',
      displayName: 'Scheduled Enrollment Current Group',
    });

    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-scheduled-enrollment',
      displayName: 'Aula Con Horario Activo',
      defaultGroupId: defaultGroup.id,
    });

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-scheduled-enrollment-teacher',
      name: 'Teacher Scheduled Enrollment',
      groupIds: [scheduledGroup.id],
    });

    const inSlot = new Date(2026, 1, 3, 10, 30, 0, 0);
    await withFrozenDate(inSlot, async () => {
      const createSchedule = await trpcMutate(
        integration.baseUrl,
        'schedules.create',
        {
          classroomId: classroom.id,
          groupId: scheduledGroup.id,
          dayOfWeek: 2,
          startTime: '10:00',
          endTime: '11:00',
        },
        bearerAuth(admin.token)
      );
      assertStatus(createSchedule, 200);

      const ticketResponse = await fetch(
        `${integration.baseUrl}/api/enroll/${encodeURIComponent(classroom.id)}/ticket`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${teacher.token}`,
          },
        }
      );

      assertStatus(ticketResponse, 200);
      const ticket = (await ticketResponse.json()) as {
        success: boolean;
        enrollmentToken?: string;
        classroomId?: string;
      };
      assert.strictEqual(ticket.success, true);
      assert.strictEqual(ticket.classroomId, classroom.id);
      assert.ok(ticket.enrollmentToken);
    });
  });

  test('allows same classroom name in different organizations but blocks duplicates in same org', async () => {
    await resetDb();

    const sharedClassroomName = 'Laboratorio C';

    const adminAUserId = 'classrooms-admin-a';
    const adminAEmail = uniqueEmail('admin-a');
    await ensureOpenPathUser({ userId: adminAUserId, email: adminAEmail, name: 'Admin A' });
    const adminAToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminAUserId,
      email: adminAEmail,
      name: 'Admin A',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminAToken,
      name: 'Classrooms Test Org',
    });

    const createA1 = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: sharedClassroomName },
      bearerAuth(adminAToken)
    );
    assertStatus(createA1, 200);
    const { data: classroomA1 } = (await parseTRPC(createA1)) as { data: any };
    assert.ok(classroomA1?.id);

    const createA2Duplicate = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: sharedClassroomName },
      bearerAuth(adminAToken)
    );
    assertStatus(createA2Duplicate, 409);

    const adminBUserId = 'classrooms-admin-b';
    const adminBEmail = uniqueEmail('admin-b');
    await ensureOpenPathUser({ userId: adminBUserId, email: adminBEmail, name: 'Admin B' });
    const adminBToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminBUserId,
      email: adminBEmail,
      name: 'Admin B',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminBToken,
      name: 'Classrooms Test Org',
    });

    const createB1 = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: sharedClassroomName },
      bearerAuth(adminBToken)
    );
    assertStatus(createB1, 200);
    const { data: classroomB1 } = (await parseTRPC(createB1)) as { data: any };
    assert.ok(classroomB1?.id);
    assert.notStrictEqual(String(classroomA1.id), String(classroomB1.id));

    const listAResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(adminAToken)
    );
    assertStatus(listAResp, 200);
    const { data: listA } = (await parseTRPC(listAResp)) as { data: any[] };
    assert.strictEqual(listA.length, 1);
    assert.strictEqual(String(listA[0].id), String(classroomA1.id));
    assert.strictEqual(String(listA[0].name), sharedClassroomName);

    const listBResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(adminBToken)
    );
    assertStatus(listBResp, 200);
    const { data: listB } = (await parseTRPC(listBResp)) as { data: any[] };
    assert.strictEqual(listB.length, 1);
    assert.strictEqual(String(listB[0].id), String(classroomB1.id));
    assert.strictEqual(String(listB[0].name), sharedClassroomName);

    const dbClassrooms = await openpathDb.select().from(openpathSchema.classrooms);
    const rowA = dbClassrooms.find((c) => c.id === String(classroomA1.id));
    const rowB = dbClassrooms.find((c) => c.id === String(classroomB1.id));
    assert.ok(rowA);
    assert.ok(rowB);
    assert.notStrictEqual(rowA?.name, rowB?.name);
  });

  test('classrooms.create recreates a deleted classroom with the same name and a fresh internal id', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-recreate-admin',
      organizationName: 'Classrooms Recreate Org',
    });

    const firstResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: 'repeat-classroom', displayName: 'Repeat Classroom' },
      bearerAuth(admin.token)
    );
    assertStatus(firstResp, 200);
    const { data: firstClassroom } = (await parseTRPC(firstResp)) as { data: any };

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.delete',
      { id: firstClassroom.id },
      bearerAuth(admin.token)
    );
    assertStatus(deleteResp, 200);

    const secondResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: 'repeat-classroom', displayName: 'Repeat Classroom' },
      bearerAuth(admin.token)
    );
    assertStatus(secondResp, 200);
    const { data: secondClassroom } = (await parseTRPC(secondResp)) as { data: any };

    assert.ok(secondClassroom?.id);
    assert.notStrictEqual(String(secondClassroom.id), String(firstClassroom.id));
    assert.strictEqual(String(secondClassroom.name), 'Repeat Classroom');

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(listResp, 200);
    const { data: classrooms } = (await parseTRPC(listResp)) as { data: any[] };
    assert.strictEqual(classrooms.length, 1);
    assert.strictEqual(String(classrooms[0]?.id), String(secondClassroom.id));

    const links = await db
      .select()
      .from(cpSchema.cpOrganizationClassrooms)
      .where(
        and(
          eq(cpSchema.cpOrganizationClassrooms.organizationId, organization.organizationId),
          eq(cpSchema.cpOrganizationClassrooms.classroomId, String(secondClassroom.id))
        )
      );
    assert.strictEqual(links.length, 1);
  });

  test('classrooms.create CONFLICT on a duplicate leaves the original classroom and operation row untouched', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-duplicate-admin',
      organizationName: 'Classrooms Duplicate Org',
    });

    const createResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: 'untouched-classroom', displayName: 'Untouched Classroom' },
      bearerAuth(admin.token)
    );
    assertStatus(createResp, 200);
    const { data: created } = (await parseTRPC(createResp)) as { data: any };

    const [classroomBefore] = await openpathDb
      .select()
      .from(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, String(created.id)));
    const [linkBefore] = await db
      .select()
      .from(cpSchema.cpOrganizationClassrooms)
      .where(eq(cpSchema.cpOrganizationClassrooms.classroomId, String(created.id)));
    const [operationBefore] = await db
      .select()
      .from(cpSchema.cpMutationOperations)
      .where(
        and(
          eq(cpSchema.cpMutationOperations.operationType, 'classrooms.create_classroom'),
          eq(
            cpSchema.cpMutationOperations.idempotencyKey,
            `${organization.organizationId}:untouched-classroom`
          )
        )
      );

    const duplicateResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.create',
      { name: 'untouched-classroom', displayName: 'Untouched Classroom Copy' },
      bearerAuth(admin.token)
    );
    assertStatus(duplicateResp, 409);
    assert.strictEqual((await parseTRPC(duplicateResp)).code, 'CONFLICT');

    const [classroomAfter] = await openpathDb
      .select()
      .from(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, String(created.id)));
    const [linkAfter] = await db
      .select()
      .from(cpSchema.cpOrganizationClassrooms)
      .where(eq(cpSchema.cpOrganizationClassrooms.classroomId, String(created.id)));
    const [operationAfter] = await db
      .select()
      .from(cpSchema.cpMutationOperations)
      .where(
        and(
          eq(cpSchema.cpMutationOperations.operationType, 'classrooms.create_classroom'),
          eq(
            cpSchema.cpMutationOperations.idempotencyKey,
            `${organization.organizationId}:untouched-classroom`
          )
        )
      );

    assert.deepStrictEqual(classroomAfter, classroomBefore);
    assert.deepStrictEqual(linkAfter, linkBefore);
    assert.deepStrictEqual(operationAfter, operationBefore);
  });

  test('groups.update accepts boolean enabled payload from OpenPath UI', async () => {
    await resetDb();

    const adminUserId = 'groups-update-admin';
    const adminEmail = uniqueEmail('admin-groups-update');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });
    const { groupId } = await createGroup({ token: adminToken }, 'groups-update-target');

    const disableResp = await trpcMutate(
      integration.baseUrl,
      'groups.update',
      {
        id: groupId,
        displayName: 'Groups Update Target',
        enabled: false,
      },
      bearerAuth(adminToken)
    );

    assertStatus(disableResp, 200);
    const disableData = (await parseTRPC(disableResp)) as { data: any };
    assert.strictEqual(disableData.data.id, groupId);
    assert.strictEqual(Number(disableData.data.enabled), 0);

    const enableResp = await trpcMutate(
      integration.baseUrl,
      'groups.update',
      {
        id: groupId,
        displayName: 'Groups Update Target',
        enabled: true,
      },
      bearerAuth(adminToken)
    );

    assertStatus(enableResp, 200);
    const enableData = (await parseTRPC(enableResp)) as { data: any };
    assert.strictEqual(enableData.data.id, groupId);
    assert.strictEqual(Number(enableData.data.enabled), 1);
  });

  test('groups.delete does not delete group when shared across organizations', async () => {
    await resetDb();

    const adminAUserId = 'groups-delete-admin-a';
    const adminAEmail = uniqueEmail('gda');
    await ensureOpenPathUser({ userId: adminAUserId, email: adminAEmail, name: 'Admin A' });
    const adminAToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminAUserId,
      email: adminAEmail,
      name: 'Admin A',
      roles: [{ role: 'admin' }],
    });
    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminAToken,
      name: 'Classrooms Test Org',
    });

    const adminBUserId = 'groups-delete-admin-b';
    const adminBEmail = uniqueEmail('gdb');
    await ensureOpenPathUser({ userId: adminBUserId, email: adminBEmail, name: 'Admin B' });
    const adminBToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminBUserId,
      email: adminBEmail,
      name: 'Admin B',
      roles: [{ role: 'admin' }],
    });
    const { organizationId: orgB } = await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminBToken,
      name: 'Classrooms Test Org',
    });

    const { groupId } = await createGroup({ token: adminAToken }, 'shared-group-delete-test');

    // Simulate an accidental/shared link: same whitelist group linked to a second org.
    await db.insert(cpSchema.cpOrganizationGroups).values({
      id: `og-b-${groupId}`,
      organizationId: orgB,
      groupId,
      publicName: `shared-group-delete-test-${orgB}`,
    });

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: groupId },
      bearerAuth(adminAToken)
    );
    assertStatus(deleteResp, 200);

    const getResp = await trpcQuery(
      integration.baseUrl,
      'groups.getById',
      { id: groupId },
      bearerAuth(adminBToken)
    );
    assertStatus(getResp, 200);
    const { data: got } = (await parseTRPC(getResp)) as { data: any };
    assert.ok(got, 'group should still exist for other org');
    assert.strictEqual(String(got.id), groupId);
  });

  test('groups.delete lets only the creating teacher delete and blocks groups in use', async () => {
    await resetDb();

    const adminUserId = 'groups-owner-delete-admin';
    const adminEmail = uniqueEmail('god-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });
    const { organizationId } = await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });

    async function approvedTeacher(userId: string): Promise<string> {
      const email = uniqueEmail(userId);
      await ensureOpenPathUser({ userId, email, name: userId });
      const token = signToken({
        jwtSecret: TEST_JWT_SECRET,
        userId,
        email,
        name: userId,
        roles: [{ role: 'teacher', groupIds: [] }],
      });
      await approveOrganizationMember({
        baseUrl: integration.baseUrl,
        adminToken,
        memberToken: token,
        memberUserId: userId,
        organizationId,
        role: 'teacher',
      });
      return token;
    }

    async function teacherCreatesGroup(token: string, name: string): Promise<string> {
      const resp = await trpcMutate(
        integration.baseUrl,
        'groups.create',
        { name, displayName: name },
        bearerAuth(token)
      );
      assertStatus(resp, 200);
      const { data } = (await parseTRPC(resp)) as { data: any };
      return String(data.id);
    }

    async function deletionStatus(token: string, groupId: string) {
      const resp = await trpcQuery(
        integration.baseUrl,
        'groups.deletionStatus',
        { id: groupId },
        bearerAuth(token)
      );
      assertStatus(resp, 200);
      const { data } = (await parseTRPC(resp)) as {
        data: {
          canDelete: boolean;
          usages: { classroomName: string; reasons: string[] }[];
        };
      };
      return data;
    }

    const creatorToken = await approvedTeacher('groups-owner-delete-creator');
    const otherTeacherToken = await approvedTeacher('groups-owner-delete-other');

    const groupId = await teacherCreatesGroup(creatorToken, 'creator-group');
    const { groupId: adminGroupId } = await createGroup({ token: adminToken }, 'admin-group');

    // A teacher cannot delete a group they did not create, even the admin's.
    assert.strictEqual((await deletionStatus(otherTeacherToken, groupId)).canDelete, false);
    const otherDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: groupId },
      bearerAuth(otherTeacherToken)
    );
    assertStatus(otherDelete, 403);
    const adminGroupDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: adminGroupId },
      bearerAuth(creatorToken)
    );
    assertStatus(adminGroupDelete, 403);

    // A group used as a classroom default is blocked, naming the classroom.
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'owner-delete-classroom', displayName: 'Aula Informática 3', defaultGroupId: groupId }
    );
    const blockedStatus = await deletionStatus(creatorToken, groupId);
    assert.strictEqual(blockedStatus.canDelete, true);
    assert.deepStrictEqual(
      blockedStatus.usages.map((usage) => [usage.classroomName, usage.reasons]),
      [['Aula Informática 3', ['default']]]
    );
    const blockedDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: groupId },
      bearerAuth(creatorToken)
    );
    assertStatus(blockedDelete, 409);
    const blockedBody = (await blockedDelete.json()) as { error?: { message?: string } };
    assert.match(blockedBody.error?.message ?? '', /Aula Informática 3 \(default group\)/);

    // Once the classroom stops using it, the creator can delete it, even disabled.
    const unassign = await trpcMutate(
      integration.baseUrl,
      'classrooms.update',
      { id: classroomId, defaultGroupId: adminGroupId },
      bearerAuth(adminToken)
    );
    assertStatus(unassign, 200);
    const disable = await trpcMutate(
      integration.baseUrl,
      'groups.update',
      { id: groupId, displayName: 'creator-group', enabled: false },
      bearerAuth(creatorToken)
    );
    assertStatus(disable, 200);
    assert.deepStrictEqual((await deletionStatus(creatorToken, groupId)).usages, []);

    const ownDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: groupId },
      bearerAuth(creatorToken)
    );
    assertStatus(ownDelete, 200);
    const remaining = await openpathDb
      .select({ id: openpathSchema.whitelistGroups.id })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, groupId));
    assert.deepStrictEqual(remaining, []);
  });

  test('classrooms.update enforces teacher group ownership for defaultGroupId', async () => {
    await resetDb();

    const adminUserId = 'classrooms-admin-perms';
    const adminEmail = uniqueEmail('admin-perms');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    const { organizationId } = await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });

    const { groupId: adminGroupId } = await createGroup({ token: adminToken }, 'admin-owned-group');
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'perms-classroom', displayName: 'Perms Classroom' }
    );

    const teacherUserId = 'classrooms-teacher-perms';
    const teacherEmail = uniqueEmail('teacher-perms');
    await ensureOpenPathUser({ userId: teacherUserId, email: teacherEmail, name: 'Teacher User' });
    const teacherToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: teacherUserId,
      email: teacherEmail,
      name: 'Teacher User',
      roles: [{ role: 'teacher', groupIds: [] }],
    });
    await approveOrganizationMember({
      baseUrl: integration.baseUrl,
      adminToken,
      memberToken: teacherToken,
      memberUserId: teacherUserId,
      organizationId,
      role: 'teacher',
    });

    const forbiddenDefault = await trpcMutate(
      integration.baseUrl,
      'classrooms.update',
      { id: classroomId, defaultGroupId: adminGroupId },
      bearerAuth(teacherToken)
    );
    assertStatus(forbiddenDefault, 403);

    const teacherGroupResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'teacher-owned-group', displayName: 'Teacher Owned Group' },
      bearerAuth(teacherToken)
    );
    assertStatus(teacherGroupResp, 200);
    const { data: teacherGroup } = (await parseTRPC(teacherGroupResp)) as { data: any };
    assert.ok(teacherGroup?.id, 'groups.create should return id');
    const teacherGroupId = String(teacherGroup.id);

    const allowedDefault = await trpcMutate(
      integration.baseUrl,
      'classrooms.update',
      { id: classroomId, defaultGroupId: teacherGroupId },
      bearerAuth(teacherToken)
    );
    assertStatus(allowedDefault, 200);
    const { data: updated } = (await parseTRPC(allowedDefault)) as { data: any };
    assert.strictEqual(updated.defaultGroupId, teacherGroupId);
  });

  test('classrooms.listMachines returns org machines, supports filter, and includes download token metadata', async () => {
    await resetDb();

    const adminUserId = 'classrooms-machines-admin';
    const adminEmail = uniqueEmail('machines-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });

    const { classroomId: classroomA } = await createClassroom(
      { token: adminToken },
      { name: 'machines-classroom-a', displayName: 'Machines A' }
    );
    const { classroomId: classroomB } = await createClassroom(
      { token: adminToken },
      { name: 'machines-classroom-b', displayName: 'Machines B' }
    );

    const machineAId = 'machine-a';
    const machineBId = 'machine-b';
    const rotatedAt = new Date('2026-02-03T10:00:00.000Z');
    const lastSeen = new Date('2026-02-03T10:20:00.000Z');

    await openpathDb.insert(openpathSchema.machines).values([
      {
        id: machineAId,
        hostname: 'machine-a.test',
        classroomId: classroomA,
        version: '1.0.0',
        lastSeen,
        downloadTokenHash: 'token-hash-a',
        downloadTokenLastRotatedAt: rotatedAt,
      },
      {
        id: machineBId,
        hostname: 'machine-b.test',
        classroomId: classroomB,
        version: '2.0.0',
        lastSeen: null,
        downloadTokenHash: null,
        downloadTokenLastRotatedAt: null,
      },
    ]);

    const listAllResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.listMachines',
      {},
      bearerAuth(adminToken)
    );
    assertStatus(listAllResp, 200);
    const { data: all } = (await parseTRPC(listAllResp)) as { data: any[] };
    assert.strictEqual(all.length, 2);

    const rowA = all.find((m) => m.id === machineAId);
    assert.ok(rowA, 'machine A should be in listMachines');
    assert.strictEqual(rowA.classroomId, classroomA);
    assert.strictEqual(rowA.hasDownloadToken, true);
    assert.strictEqual(rowA.downloadTokenLastRotatedAt, rotatedAt.toISOString());
    assert.strictEqual(rowA.lastSeen, lastSeen.toISOString());

    const listAResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.listMachines',
      { classroomId: classroomA },
      bearerAuth(adminToken)
    );
    assertStatus(listAResp, 200);
    const { data: onlyA } = (await parseTRPC(listAResp)) as { data: any[] };
    assert.strictEqual(onlyA.length, 1);
    assert.strictEqual(onlyA[0].id, machineAId);

    const notFoundResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.listMachines',
      { classroomId: 'missing-classroom' },
      bearerAuth(adminToken)
    );
    assertStatus(notFoundResp, 404);
    const notFound = await parseTRPC(notFoundResp);
    assert.strictEqual(notFound.code, 'NOT_FOUND');
    assert.strictEqual(notFound.error, 'Classroom not found or access denied');
  });

  test('classrooms.listMachines and classrooms.deleteMachine are forbidden for students', async () => {
    await resetDb();

    const adminUserId = 'classrooms-student-gate-admin';
    const adminEmail = uniqueEmail('student-gate-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    const { organizationId } = await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });

    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'student-gate-classroom', displayName: 'Student Gate Classroom' }
    );

    const machineId = 'student-machine';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'student-machine.test',
      classroomId,
      version: '1.0.0',
      lastSeen: new Date('2026-02-03T10:20:00.000Z'),
    });

    const studentUserId = 'classrooms-student';
    const studentEmail = uniqueEmail('student');
    await ensureOpenPathUser({ userId: studentUserId, email: studentEmail, name: 'Student User' });
    const studentToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: studentUserId,
      email: studentEmail,
      name: 'Student User',
      roles: [{ role: 'student' }],
    });

    await db.insert(cpSchema.cpMemberships).values({
      id: `mem-${studentUserId}`,
      userId: studentUserId,
      organizationId,
      role: 'student',
      invitedBy: adminUserId,
    });

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.listMachines',
      {},
      bearerAuth(studentToken)
    );
    assertStatus(listResp, 403);
    const listParsed = await parseTRPC(listResp);
    assert.strictEqual(listParsed.code, 'FORBIDDEN');
    assert.strictEqual(listParsed.error, 'Teacher access required');

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.deleteMachine',
      { id: machineId, classroomId },
      bearerAuth(studentToken)
    );
    assertStatus(deleteResp, 403);
    const deleteParsed = await parseTRPC(deleteResp);
    assert.strictEqual(deleteParsed.code, 'FORBIDDEN');
    assert.strictEqual(deleteParsed.error, 'Admin access required');
  });

  test('classrooms.deleteMachine deletes a machine in an accessible classroom', async () => {
    await resetDb();

    const adminUserId = 'classrooms-delete-machine-admin';
    const adminEmail = uniqueEmail('delete-machine-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'delete-machine-classroom', displayName: 'Delete Machine Classroom' }
    );

    const machineId = 'delete-machine-target';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'delete-machine-target.test',
      classroomId,
      version: '1.0.0',
    });

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.deleteMachine',
      { id: machineId, classroomId },
      bearerAuth(adminToken)
    );
    assertStatus(deleteResp, 200);
    const { data: deleted } = (await parseTRPC(deleteResp)) as { data: any };
    assert.strictEqual(deleted.success, true);

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.listMachines',
      { classroomId },
      bearerAuth(adminToken)
    );
    assertStatus(listResp, 200);
    const { data: machinesList } = (await parseTRPC(listResp)) as { data: any[] };
    assert.ok(!machinesList.some((m) => m.id === machineId), 'machine should be deleted');
  });

  test('machine decommission: admin request/cancel/forget lifecycle is exposed by list and listMachines', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin } = await scenario.createOrgAdmin({
      userId: 'classrooms-decommission-admin',
      organizationName: 'Decommission Org',
    });
    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'decommission-classroom',
      displayName: 'Decommission Classroom',
    });
    const classroomId = classroom.id;

    const machineId = 'decommission-machine';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'decommission-machine.test',
      classroomId,
      version: '1.0.0',
      lastSeen: new Date(),
    });

    const readStatuses = async () => {
      const listResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.list',
        undefined,
        bearerAuth(admin.token)
      );
      assertStatus(listResp, 200);
      const { data: list } = (await parseTRPC(listResp)) as { data: any[] };
      const listed = list
        .find((c) => c.id === classroomId)
        ?.machines.find((m: any) => m.id === machineId);

      const machinesResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.listMachines',
        { classroomId },
        bearerAuth(admin.token)
      );
      assertStatus(machinesResp, 200);
      const { data: machinesList } = (await parseTRPC(machinesResp)) as { data: any[] };
      const summary = machinesList.find((m) => m.id === machineId);
      assert.deepStrictEqual(listed.decommission, summary.decommission);
      return summary.decommission;
    };

    assert.strictEqual(await readStatuses(), null);

    const requestResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.requestMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(requestResp, 200);
    const { data: requested } = (await parseTRPC(requestResp)) as { data: any };
    assert.match(requested.commandId, /^[0-9a-f-]{36}$/);

    const pending = await readStatuses();
    assert.strictEqual(pending.state, 'pending');
    assert.strictEqual(pending.startedAt, null);
    assert.ok(!JSON.stringify(pending).includes(requested.commandId));

    const again = await trpcMutate(
      integration.baseUrl,
      'classrooms.requestMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(again, 200);
    assert.strictEqual(
      ((await parseTRPC(again)) as { data: any }).data.commandId,
      requested.commandId
    );

    const cancelResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.cancelMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(cancelResp, 200);
    assert.deepStrictEqual(((await parseTRPC(cancelResp)) as { data: any }).data, {
      success: true,
    });
    assert.strictEqual(await readStatuses(), null);

    await trpcMutate(
      integration.baseUrl,
      'classrooms.requestMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    await openpathDb
      .update(openpathSchema.machines)
      .set({ decommissionStartedAt: new Date(), decommissionAttempt: 1 })
      .where(eq(openpathSchema.machines.id, machineId));
    assert.strictEqual((await readStatuses()).state, 'started');

    const lateCancel = await trpcMutate(
      integration.baseUrl,
      'classrooms.cancelMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(lateCancel, 409);
    assert.strictEqual((await parseTRPC(lateCancel)).code, 'CONFLICT');

    await openpathDb
      .update(openpathSchema.machines)
      .set({ decommissionFailedAt: new Date(), decommissionLastError: 'boom' })
      .where(eq(openpathSchema.machines.id, machineId));
    const failed = await readStatuses();
    assert.strictEqual(failed.state, 'failed');
    assert.strictEqual(failed.lastError, 'boom');

    const failedRequest = await trpcMutate(
      integration.baseUrl,
      'classrooms.requestMachineDecommission',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(failedRequest, 409);
    assert.strictEqual((await parseTRPC(failedRequest)).code, 'CONFLICT');

    const forgetResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.forgetMachine',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(forgetResp, 200);
    assert.deepStrictEqual(((await parseTRPC(forgetResp)) as { data: any }).data, {
      success: true,
    });
    const remaining = await openpathDb
      .select()
      .from(openpathSchema.machines)
      .where(eq(openpathSchema.machines.id, machineId));
    assert.strictEqual(remaining.length, 0);

    const forgetAgain = await trpcMutate(
      integration.baseUrl,
      'classrooms.forgetMachine',
      { machineId, classroomId },
      bearerAuth(admin.token)
    );
    assertStatus(forgetAgain, 404);
  });

  test('machine removal: teacher (non tenant-admin) gets FORBIDDEN on request, cancel, forget and delete', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-decommission-gate-admin',
      organizationName: 'Decommission Gate Org',
    });
    const classroom = await scenario.createClassroom({
      token: admin.token,
      name: 'decommission-gate-classroom',
      displayName: 'Decommission Gate Classroom',
    });
    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-decommission-gate-teacher',
    });

    const machineId = 'decommission-gate-machine';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'decommission-gate-machine.test',
      classroomId: classroom.id,
      version: '1.0.0',
    });

    for (const procedure of [
      'classrooms.requestMachineDecommission',
      'classrooms.cancelMachineDecommission',
      'classrooms.forgetMachine',
    ]) {
      const resp = await trpcMutate(
        integration.baseUrl,
        procedure,
        { machineId, classroomId: classroom.id },
        bearerAuth(teacher.token)
      );
      assertStatus(resp, 403);
      assert.strictEqual((await parseTRPC(resp)).code, 'FORBIDDEN', procedure);
    }

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.deleteMachine',
      { id: machineId, classroomId: classroom.id },
      bearerAuth(teacher.token)
    );
    assertStatus(deleteResp, 403);
    assert.strictEqual((await parseTRPC(deleteResp)).code, 'FORBIDDEN');

    const [row] = await openpathDb
      .select()
      .from(openpathSchema.machines)
      .where(eq(openpathSchema.machines.id, machineId));
    assert.ok(row, 'machine must survive the rejected calls');
    assert.strictEqual(row.decommissionCommandId, null);
  });

  test('classrooms exemptions: create/list/delete happy path is idempotent within same schedule end', async () => {
    await resetDb();

    const adminUserId = 'classrooms-exemptions-admin';
    const adminEmail = uniqueEmail('exemptions-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'exemptions-classroom', displayName: 'Exemptions Classroom' }
    );

    const machineId = 'exemptions-machine';
    const machineHostname = 'exemptions-machine.test';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: machineHostname,
      classroomId,
      version: '1.0.0',
    });

    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id: 'exemptions-group',
      name: 'exemptions-group',
      displayName: 'Exemptions Group',
      enabled: 1,
    });

    const scheduleId = '00000000-0000-4000-8000-000000000001';
    await openpathDb.insert(openpathSchema.schedules).values({
      id: scheduleId,
      classroomId,
      teacherId: adminUserId,
      groupId: 'exemptions-group',
      dayOfWeek: 2,
      startTime: '10:00',
      endTime: '11:00',
    });

    const inSlot = new Date(2026, 1, 3, 10, 30, 45, 123);
    await withFrozenDate(inSlot, async () => {
      const create1 = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        { machineId, classroomId, scheduleId },
        bearerAuth(adminToken)
      );
      assertStatus(create1, 200);
      const { data: ex1 } = (await parseTRPC(create1)) as { data: any };
      assert.ok(String(ex1.id).startsWith('exempt_'));
      assert.strictEqual(ex1.machineId, machineId);
      assert.strictEqual(ex1.classroomId, classroomId);
      assert.strictEqual(ex1.scheduleId, scheduleId);
      assert.strictEqual(ex1.createdBy, adminUserId);
      assert.ok(ex1.expiresAt);

      const create2 = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        { machineId, classroomId, scheduleId },
        bearerAuth(adminToken)
      );
      assertStatus(create2, 200);
      const { data: ex2 } = (await parseTRPC(create2)) as { data: any };
      assert.strictEqual(ex2.id, ex1.id, 'createExemption should be idempotent within same expiry');

      const listResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.listExemptions',
        { classroomId },
        bearerAuth(adminToken)
      );
      assertStatus(listResp, 200);
      const { data: list } = (await parseTRPC(listResp)) as { data: any };
      assert.strictEqual(list.classroomId, classroomId);
      assert.strictEqual(list.exemptions.length, 1);
      assert.strictEqual(list.exemptions[0].id, ex1.id);
      assert.strictEqual(list.exemptions[0].machineHostname, machineHostname);

      const delResp = await trpcMutate(
        integration.baseUrl,
        'classrooms.deleteExemption',
        { id: ex1.id },
        bearerAuth(adminToken)
      );
      assertStatus(delResp, 200);
      const { data: deleted } = (await parseTRPC(delResp)) as { data: any };
      assert.strictEqual(deleted.success, true);

      const list2Resp = await trpcQuery(
        integration.baseUrl,
        'classrooms.listExemptions',
        { classroomId },
        bearerAuth(adminToken)
      );
      assertStatus(list2Resp, 200);
      const { data: list2 } = (await parseTRPC(list2Resp)) as { data: any };
      assert.strictEqual(list2.exemptions.length, 0);
    });
  });

  test('classrooms.createOperationalExemption: teachers create and revoke their own timed exemptions, not admin ones', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-operational-exemptions-admin',
      organizationName: 'Operational Exemptions Org',
    });
    const classroom = await scenario.createClassroom({
      actor: admin,
      name: 'operational-exemptions-classroom',
      displayName: 'Operational Exemptions Classroom',
    });

    const machineId = 'operational-exemptions-machine';
    const machineHostname = 'operational-exemptions-machine.test';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: machineHostname,
      classroomId: classroom.id,
      version: '1.0.0',
    });

    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-operational-exemptions-teacher',
      name: 'Operational Exemptions Teacher',
      groupIds: [],
    });

    const teacherCreate = await trpcMutate(
      integration.baseUrl,
      'classrooms.createOperationalExemption',
      { machineId, classroomId: classroom.id, durationHours: 4, reason: 'Mantenimiento' },
      bearerAuth(teacher.token)
    );
    assertStatus(teacherCreate, 200);
    const { data: teacherExemption } = (await parseTRPC(teacherCreate)) as { data: any };
    assert.strictEqual(teacherExemption.source, 'operational');
    assert.strictEqual(teacherExemption.createdBy, teacher.userId);
    assert.strictEqual(teacherExemption.groupId, null);

    const teacherRevokesOwn = await trpcMutate(
      integration.baseUrl,
      'classrooms.deleteExemption',
      { id: teacherExemption.id },
      bearerAuth(teacher.token)
    );
    assertStatus(teacherRevokesOwn, 200);

    const createdAt = new Date(2026, 1, 3, 10, 30, 0, 0);
    await withFrozenDate(createdAt, async () => {
      const createResp = await trpcMutate(
        integration.baseUrl,
        'classrooms.createOperationalExemption',
        {
          machineId,
          classroomId: classroom.id,
          durationHours: 4,
          reason: '  Mantenimiento urgente  ',
        },
        bearerAuth(admin.token)
      );
      assertStatus(createResp, 200);
      const { data: operational } = (await parseTRPC(createResp)) as { data: any };
      assert.ok(String(operational.id).startsWith('exempt_'));
      assert.strictEqual(operational.machineId, machineId);
      assert.strictEqual(operational.classroomId, classroom.id);
      assert.strictEqual(operational.scheduleId, null);
      assert.strictEqual(operational.source, 'operational');
      assert.strictEqual(operational.reason, 'Mantenimiento urgente');
      assert.strictEqual(operational.createdBy, admin.userId);
      assert.strictEqual(operational.expiresAt, new Date(2026, 1, 3, 14, 30, 0, 0).toISOString());

      const listResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.listExemptions',
        { classroomId: classroom.id },
        bearerAuth(admin.token)
      );
      assertStatus(listResp, 200);
      const { data: list } = (await parseTRPC(listResp)) as { data: any };
      assert.strictEqual(list.exemptions.length, 1);
      assert.strictEqual(list.exemptions[0].id, operational.id);
      assert.strictEqual(list.exemptions[0].machineHostname, machineHostname);
      assert.strictEqual(list.exemptions[0].scheduleId, null);
      assert.strictEqual(list.exemptions[0].source, 'operational');
      assert.strictEqual(list.exemptions[0].reason, 'Mantenimiento urgente');

      const teacherDelete = await trpcMutate(
        integration.baseUrl,
        'classrooms.deleteExemption',
        { id: operational.id },
        bearerAuth(teacher.token)
      );
      assertStatus(teacherDelete, 403);
      const teacherDeleteParsed = await parseTRPC(teacherDelete);
      assert.strictEqual(teacherDeleteParsed.code, 'FORBIDDEN');
      assert.strictEqual(
        teacherDeleteParsed.error,
        'Only administrators can revoke exemptions created by an administrator'
      );

      const adminDelete = await trpcMutate(
        integration.baseUrl,
        'classrooms.deleteExemption',
        { id: operational.id },
        bearerAuth(admin.token)
      );
      assertStatus(adminDelete, 200);
      const { data: deleted } = (await parseTRPC(adminDelete)) as { data: any };
      assert.strictEqual(deleted.success, true);
    });
  });

  test('classrooms.createExemption rejects weekends', async () => {
    await resetDb();

    const adminUserId = 'classrooms-weekend-exemptions-admin';
    const adminEmail = uniqueEmail('weekend-exemptions-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'weekend-exemptions-classroom', displayName: 'Weekend Exemptions Classroom' }
    );

    const machineId = 'weekend-exemptions-machine';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'weekend-exemptions-machine.test',
      classroomId,
      version: '1.0.0',
    });

    const weekend = new Date(2026, 1, 7, 12, 0, 0, 0);
    await withFrozenDate(weekend, async () => {
      const resp = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        {
          machineId,
          classroomId,
          scheduleId: '00000000-0000-4000-8000-000000000002',
        },
        bearerAuth(adminToken)
      );
      assertStatus(resp, 400);
      const parsed = await parseTRPC(resp);
      assert.strictEqual(parsed.code, 'BAD_REQUEST');
      assert.strictEqual(parsed.error, 'Schedules are inactive on weekends');
    });
  });

  test('classrooms.setActiveGroup can set manual group and then revert to default', async () => {
    await resetDb();

    const adminUserId = 'classrooms-active-group-admin';
    const adminEmail = uniqueEmail('active-group-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Test Org',
    });

    const { groupId: defaultGroupId } = await createGroup(
      { token: adminToken },
      'active-group-default'
    );
    const { groupId: manualGroupId } = await createGroup(
      { token: adminToken },
      'active-group-manual'
    );
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'active-group-classroom', displayName: 'Active Group Classroom', defaultGroupId }
    );

    const setManualResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: manualGroupId },
      bearerAuth(adminToken)
    );
    assertStatus(setManualResp, 200);
    const { data: manual } = (await parseTRPC(setManualResp)) as { data: any };
    assert.strictEqual(manual.currentGroupId, manualGroupId);
    assert.strictEqual(manual.currentGroupSource, 'manual');

    const clearResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: null },
      bearerAuth(adminToken)
    );
    assertStatus(clearResp, 200);
    const { data: cleared } = (await parseTRPC(clearResp)) as { data: any };
    assert.strictEqual(cleared.currentGroupId, defaultGroupId);
    assert.strictEqual(cleared.currentGroupSource, 'default');
  });

  test('classrooms can clear the default group and choose free browsing as the active override', async () => {
    await resetDb();

    const adminUserId = 'classrooms-free-admin';
    const adminEmail = uniqueEmail('free-admin');
    await ensureOpenPathUser({ userId: adminUserId, email: adminEmail, name: 'Admin User' });
    const adminToken = signToken({
      jwtSecret: TEST_JWT_SECRET,
      userId: adminUserId,
      email: adminEmail,
      name: 'Admin User',
      roles: [{ role: 'admin' }],
    });

    await bootstrapOrg({
      baseUrl: integration.baseUrl,
      token: adminToken,
      name: 'Classrooms Free Org',
    });

    const { groupId: defaultGroupId } = await createGroup({ token: adminToken }, 'free-default');
    const { groupId: manualGroupId } = await createGroup({ token: adminToken }, 'free-manual');
    const { classroomId } = await createClassroom(
      { token: adminToken },
      { name: 'free-classroom', displayName: 'Free Classroom', defaultGroupId }
    );

    const freeResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: null, unrestricted: true },
      bearerAuth(adminToken)
    );
    assertStatus(freeResp, 200);
    const { data: free } = (await parseTRPC(freeResp)) as { data: any };
    assert.strictEqual(free.activeGroupId, null);
    assert.strictEqual(free.activeGroupUnrestricted, true);
    assert.strictEqual(free.currentGroupId, null);
    assert.strictEqual(free.currentGroupSource, 'manual');

    const manualResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: manualGroupId },
      bearerAuth(adminToken)
    );
    assertStatus(manualResp, 200);
    const { data: manual } = (await parseTRPC(manualResp)) as { data: any };
    assert.strictEqual(manual.activeGroupUnrestricted, false);
    assert.strictEqual(manual.currentGroupId, manualGroupId);

    const followResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: null },
      bearerAuth(adminToken)
    );
    assertStatus(followResp, 200);
    const { data: follow } = (await parseTRPC(followResp)) as { data: any };
    assert.strictEqual(follow.activeGroupUnrestricted, false);
    assert.strictEqual(follow.currentGroupId, defaultGroupId);

    const clearDefaultResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.update',
      { id: classroomId, defaultGroupId: null },
      bearerAuth(adminToken)
    );
    assertStatus(clearDefaultResp, 200);
    const { data: cleared } = (await parseTRPC(clearDefaultResp)) as { data: any };
    assert.strictEqual(cleared.defaultGroupId, null);
    assert.strictEqual(cleared.currentGroupId, null);
    assert.strictEqual(cleared.currentGroupSource, 'none');

    const conflictResp = await trpcMutate(
      integration.baseUrl,
      'classrooms.setActiveGroup',
      { id: classroomId, groupId: manualGroupId, unrestricted: true },
      bearerAuth(adminToken)
    );
    assertStatus(conflictResp, 400);
  });
  test('classrooms favorites are per user, idempotent and limited to org classrooms', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'classrooms-favorites-admin',
      organizationName: 'Favorites Org',
    });
    const first = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-favorites-a',
      displayName: 'Aula Favorita A',
    });
    const second = await scenario.createClassroom({
      token: admin.token,
      name: 'classroom-favorites-b',
      displayName: 'Aula Favorita B',
    });
    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'classrooms-favorites-teacher',
      name: 'Teacher Favorites',
      groupIds: [],
    });

    const listFavorites = async (token: string): Promise<string[]> => {
      const response = await trpcQuery(
        integration.baseUrl,
        'classrooms.listFavorites',
        undefined,
        bearerAuth(token)
      );
      assertStatus(response, 200);
      const { data } = (await parseTRPC(response)) as { data: { classroomIds: string[] } };
      return data.classroomIds;
    };
    const setFavorite = (token: string, classroomId: string, favorite: boolean) =>
      trpcMutate(
        integration.baseUrl,
        'classrooms.setFavorite',
        { classroomId, favorite },
        bearerAuth(token)
      );

    assert.deepStrictEqual(await listFavorites(teacher.token), []);

    assertStatus(await setFavorite(teacher.token, second.id, true), 200);
    assertStatus(await setFavorite(teacher.token, second.id, true), 200);
    assert.deepStrictEqual(await listFavorites(teacher.token), [second.id]);
    assert.deepStrictEqual(await listFavorites(admin.token), []);

    assertStatus(await setFavorite(admin.token, first.id, true), 200);
    assert.deepStrictEqual(await listFavorites(admin.token), [first.id]);

    const removed = await setFavorite(teacher.token, second.id, false);
    assertStatus(removed, 200);
    const { data: afterRemove } = (await parseTRPC(removed)) as {
      data: { classroomIds: string[] };
    };
    assert.deepStrictEqual(afterRemove.classroomIds, []);

    const unknown = await setFavorite(teacher.token, 'classroom-does-not-exist', true);
    assert.strictEqual(unknown.status, 404);
  });

  test('classrooms.createExemption updates groupId when re-applied in the same active schedule slot', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin } = await scenario.createOrgAdmin({
      userId: 'classrooms-exemption-reapply-admin',
      organizationName: 'Exemption Reapply Org',
    });

    const groupA = await scenario.createGroup({
      actor: admin,
      name: 'exemption-group-a',
      displayName: 'Exemption Group A',
    });
    const groupB = await scenario.createGroup({
      actor: admin,
      name: 'exemption-group-b',
      displayName: 'Exemption Group B',
    });
    const classroom = await scenario.createClassroom({
      actor: admin,
      name: 'exemption-reapply-classroom',
      displayName: 'Exemption Reapply Classroom',
      defaultGroupId: groupA.id,
    });

    const machineId = 'machine-exemption-reapply-1';
    await openpathDb.insert(openpathSchema.machines).values({
      id: machineId,
      hostname: 'exemption-reapply-pc1',
      classroomId: classroom.id,
    });

    const inSlot = new Date(2026, 1, 3, 10, 30, 0, 0);
    await withFrozenDate(inSlot, async () => {
      const schedule = await scenario.createWeeklySchedule({
        actor: admin,
        classroomId: classroom.id,
        groupId: groupA.id,
        dayOfWeek: 2,
        startTime: '10:00',
        endTime: '11:00',
      });

      const firstResp = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        {
          machineId,
          classroomId: classroom.id,
          scheduleId: schedule.id,
          groupId: groupA.id,
        },
        bearerAuth(admin.token)
      );
      assertStatus(firstResp, 200);
      const first = (
        (await parseTRPC(firstResp)) as { data: { id: string; groupId: string | null } }
      ).data;
      assert.strictEqual(first.groupId, groupA.id);

      const secondResp = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        {
          machineId,
          classroomId: classroom.id,
          scheduleId: schedule.id,
          groupId: groupB.id,
        },
        bearerAuth(admin.token)
      );
      assertStatus(secondResp, 200);
      const second = (
        (await parseTRPC(secondResp)) as { data: { id: string; groupId: string | null } }
      ).data;
      assert.strictEqual(second.id, first.id);
      assert.strictEqual(second.groupId, groupB.id);

      const listAfterGroupBResp = await trpcQuery(
        integration.baseUrl,
        'classrooms.listExemptions',
        { classroomId: classroom.id },
        bearerAuth(admin.token)
      );
      assertStatus(listAfterGroupBResp, 200);
      const listAfterGroupB = (
        (await parseTRPC(listAfterGroupBResp)) as {
          data: { exemptions: Array<{ id: string; groupId: string | null }> };
        }
      ).data;
      assert.strictEqual(listAfterGroupB.exemptions.length, 1);
      assert.strictEqual(listAfterGroupB.exemptions[0]?.id, first.id);
      assert.strictEqual(listAfterGroupB.exemptions[0]?.groupId, groupB.id);

      const thirdResp = await trpcMutate(
        integration.baseUrl,
        'classrooms.createExemption',
        {
          machineId,
          classroomId: classroom.id,
          scheduleId: schedule.id,
          groupId: null,
        },
        bearerAuth(admin.token)
      );
      assertStatus(thirdResp, 200);
      const third = (
        (await parseTRPC(thirdResp)) as { data: { id: string; groupId: string | null } }
      ).data;
      assert.strictEqual(third.id, first.id);
      assert.strictEqual(third.groupId, null);
    });
  });
});
