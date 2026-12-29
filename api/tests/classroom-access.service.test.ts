import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { eq, inArray } from 'drizzle-orm';

import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { pool } from '../src/db/pool.js';
import { resolveScheduleEnd } from '../src/openpath/domain.js';
import { getScheduleTimeZone } from '../src/services/schedules/schedule-time.js';
import {
  getTenantClassroomById,
  listActiveClassroomExemptions,
  listTenantClassroomMachines,
  listTenantClassrooms,
} from '../src/services/classrooms/classroom-access.service.js';

const RUN_ID = Math.random().toString(36).slice(2, 10);
const ORG_ID = `org_classroom_access_${RUN_ID}`;
const CLASSROOM_ID = `classroom_access_${RUN_ID}`;
const OTHER_CLASSROOM_ID = `classroom_access_other_${RUN_ID}`;
const MACHINE_ID = `machine_access_${RUN_ID}`;
const SCHEDULE_ID = '00000000-0000-0000-0000-00000000aa01';
const TEACHER_ID = `teacher_access_${RUN_ID}`;
const GROUP_ID = 'group-1';

describe('classroom-access.service', () => {
  before(async () => {
    await openpathDb
      .delete(openpathSchema.machineExemptions)
      .where(eq(openpathSchema.machineExemptions.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.machines)
      .where(eq(openpathSchema.machines.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.machines)
      .where(eq(openpathSchema.machines.classroomId, OTHER_CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, OTHER_CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, GROUP_ID));
    await openpathDb.delete(openpathSchema.users).where(eq(openpathSchema.users.id, TEACHER_ID));
    await db
      .delete(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.organizationId, ORG_ID));
    await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));

    await db.insert(schema.cpOrganizations).values({
      id: ORG_ID,
      name: `Classroom Access ${RUN_ID}`,
      createdBy: 'doctor-test',
    });

    await openpathDb.insert(openpathSchema.users).values({
      id: TEACHER_ID,
      email: `teacher-access-${RUN_ID}@example.com`,
      name: 'Classroom Access Teacher',
      passwordHash: 'hashed_password_placeholder',
      isActive: true,
      emailVerified: true,
    });

    await openpathDb.insert(openpathSchema.classrooms).values([
      {
        id: CLASSROOM_ID,
        name: `cp-${RUN_ID}-main`,
        displayName: 'Main Classroom',
      },
      {
        id: OTHER_CLASSROOM_ID,
        name: `cp-${RUN_ID}-other`,
        displayName: 'Other Classroom',
      },
    ]);

    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id: GROUP_ID,
      name: `group-access-${RUN_ID}`,
      displayName: 'Access Group',
      enabled: 1,
    });

    await db.insert(schema.cpOrganizationClassrooms).values({
      id: `oc_main_${RUN_ID}`,
      organizationId: ORG_ID,
      classroomId: CLASSROOM_ID,
    });

    await openpathDb.insert(openpathSchema.machines).values([
      {
        id: MACHINE_ID,
        hostname: `machine-${RUN_ID}.test`,
        classroomId: CLASSROOM_ID,
        version: '1.0.0',
        lastSeen: new Date('2026-02-03T10:20:00.000Z'),
        downloadTokenHash: 'token-hash',
        downloadTokenLastRotatedAt: new Date('2026-02-03T10:00:00.000Z'),
      },
      {
        id: `${MACHINE_ID}-other`,
        hostname: `machine-${RUN_ID}-other.test`,
        classroomId: OTHER_CLASSROOM_ID,
        version: '2.0.0',
      },
    ]);

    await openpathDb.insert(openpathSchema.schedules).values([
      {
        id: SCHEDULE_ID,
        classroomId: CLASSROOM_ID,
        teacherId: TEACHER_ID,
        groupId: GROUP_ID,
        startAt: new Date('2026-02-03T10:00:00.000Z'),
        endAt: new Date('2026-02-03T11:00:00.000Z'),
        recurrence: 'once',
      },
      {
        id: '00000000-0000-0000-0000-00000000aa02',
        classroomId: CLASSROOM_ID,
        teacherId: TEACHER_ID,
        groupId: GROUP_ID,
        startAt: new Date('2020-02-03T10:00:00.000Z'),
        endAt: new Date('2020-02-03T11:00:00.000Z'),
        recurrence: 'once',
      },
    ]);

    await openpathDb.insert(openpathSchema.machineExemptions).values([
      {
        id: `exempt_active_${RUN_ID}`,
        machineId: MACHINE_ID,
        classroomId: CLASSROOM_ID,
        scheduleId: SCHEDULE_ID,
        createdBy: TEACHER_ID,
        expiresAt: new Date('2099-02-03T11:00:00.000Z'),
      },
      {
        id: `exempt_expired_${RUN_ID}`,
        machineId: MACHINE_ID,
        classroomId: CLASSROOM_ID,
        scheduleId: '00000000-0000-0000-0000-00000000aa02',
        createdBy: TEACHER_ID,
        expiresAt: new Date('2020-02-03T11:00:00.000Z'),
      },
    ]);
  });

  after(async () => {
    await openpathDb
      .delete(openpathSchema.machineExemptions)
      .where(eq(openpathSchema.machineExemptions.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.schedules)
      .where(eq(openpathSchema.schedules.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.machines)
      .where(eq(openpathSchema.machines.classroomId, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.machines)
      .where(eq(openpathSchema.machines.classroomId, OTHER_CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.classrooms)
      .where(eq(openpathSchema.classrooms.id, OTHER_CLASSROOM_ID));
    await openpathDb
      .delete(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, GROUP_ID));
    await openpathDb.delete(openpathSchema.users).where(eq(openpathSchema.users.id, TEACHER_ID));
    await db
      .delete(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.organizationId, ORG_ID));
    await db.delete(schema.cpOrganizations).where(eq(schema.cpOrganizations.id, ORG_ID));
  });

  it('lists and fetches tenant classrooms through the extracted access service', async () => {
    const classrooms = await listTenantClassrooms({
      organizationId: ORG_ID,
      userRole: 'admin',
      userId: 'access-admin',
    });
    assert.strictEqual(classrooms.length, 1);
    assert.strictEqual(classrooms[0]?.id, CLASSROOM_ID);

    const classroom = await getTenantClassroomById({ classroomId: CLASSROOM_ID });
    assert.ok(classroom);
    assert.strictEqual(classroom?.id, CLASSROOM_ID);
    assert.strictEqual(classroom?.name, 'Main Classroom');
  });

  it('lists machines only for classrooms linked to the organization', async () => {
    const machines = await listTenantClassroomMachines({
      organizationId: ORG_ID,
      userRole: 'admin',
      userId: 'access-admin',
    });
    assert.strictEqual(machines.length, 1);
    assert.strictEqual(machines[0]?.id, MACHINE_ID);
    assert.strictEqual(machines[0]?.hasDownloadToken, true);
  });

  it('returns only active exemptions for the classroom', async () => {
    const result = await listActiveClassroomExemptions({
      classroomId: CLASSROOM_ID,
      now: new Date('2026-02-03T10:30:00.000Z'),
    });

    assert.strictEqual(result.classroomId, CLASSROOM_ID);
    assert.strictEqual(result.exemptions.length, 1);
    assert.strictEqual(result.exemptions[0]?.machineId, MACHINE_ID);
  });
});

describe('classroom-access.service list current class and machine health', () => {
  const LIST_RUN = Math.random().toString(36).slice(2, 10);
  const NOW = new Date('2026-12-04T09:42:00.000Z');
  const WEEKEND_NOW = new Date('2026-12-05T12:00:00.000Z');
  const orgIds: string[] = [];
  const classroomIds: string[] = [];
  const userIds: string[] = [];
  const groupIds: string[] = [];
  const hostnames: string[] = [];
  const classroomLinkIds: string[] = [];
  let seq = 0;

  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}_${LIST_RUN}_${String(seq)}`;
  };

  async function createOrg(label: string): Promise<string> {
    const id = `org_${label}_${LIST_RUN}`;
    await db.insert(schema.cpOrganizations).values({
      id,
      name: `List ${label} ${LIST_RUN}`,
      createdBy: 'list-test',
    });
    orgIds.push(id);
    return id;
  }

  async function createGroup(label: string): Promise<string> {
    const id = `group_${label}_${LIST_RUN}`;
    await openpathDb.insert(openpathSchema.whitelistGroups).values({
      id,
      name: id,
      displayName: `Group ${label}`,
      enabled: 1,
    });
    groupIds.push(id);
    return id;
  }

  async function createTeacher(label: string, name: string): Promise<string> {
    const id = nextId(`teacher_${label}`);
    await openpathDb.insert(openpathSchema.users).values({
      id,
      email: `${id}@example.test`,
      name,
      passwordHash: 'placeholder',
      isActive: true,
      emailVerified: true,
    });
    userIds.push(id);
    return id;
  }

  async function createClassroom(
    orgId: string,
    label: string,
    options: { groupId?: string | null; activeGroupId?: string | null } = {}
  ): Promise<string> {
    const id = nextId(`room_${label}`);
    await openpathDb.insert(openpathSchema.classrooms).values({
      id,
      name: `cp-${LIST_RUN}-${label}-${String(seq)}`,
      displayName: `Room ${label}`,
      defaultGroupId: options.groupId ?? null,
      activeGroupId: options.activeGroupId ?? null,
      activeUnrestricted: false,
    });
    const linkId = nextId(`oc_${label}`);
    await db.insert(schema.cpOrganizationClassrooms).values({
      id: linkId,
      organizationId: orgId,
      classroomId: id,
    });
    classroomIds.push(id);
    classroomLinkIds.push(linkId);
    return id;
  }

  async function insertMachine(params: {
    classroomId: string;
    label: string;
    lastSeen: Date | null;
    decommission?: boolean;
  }): Promise<string> {
    const id = nextId(`machine_${params.label}`);
    const hostname = `host-${params.label}-${LIST_RUN}`;
    await openpathDb.insert(openpathSchema.machines).values({
      id,
      hostname,
      classroomId: params.classroomId,
      version: '1.0.0',
      lastSeen: params.lastSeen,
      ...(params.decommission
        ? {
            decommissionCommandId: `cmd-${LIST_RUN}-${String(seq)}`,
            decommissionRequestedAt: params.lastSeen,
          }
        : {}),
    });
    hostnames.push(hostname);
    return hostname;
  }

  async function insertReport(params: {
    hostname: string;
    status?: string;
    actions?: string;
    reasonCodes?: string[] | null;
    firewallActive?: number | null;
    dnsResolving?: number | null;
    reportedAt: Date;
  }): Promise<void> {
    await openpathDb.insert(openpathSchema.healthReports).values({
      hostname: params.hostname,
      status: params.status ?? 'DEGRADED',
      actions: params.actions ?? 'watchdog_ok',
      reasonCodes: params.reasonCodes === undefined ? ['watchdog_stale'] : params.reasonCodes,
      firewallActive: params.firewallActive === undefined ? 1 : params.firewallActive,
      dnsResolving: params.dnsResolving === undefined ? 0 : params.dnsResolving,
      reportedAt: params.reportedAt,
    });
  }

  async function insertOneOffSchedule(params: {
    classroomId: string;
    teacherId: string;
    groupId: string;
    startAt: Date;
    endAt: Date;
    id?: string;
  }): Promise<string> {
    const id = params.id ?? crypto.randomUUID();
    await openpathDb.insert(openpathSchema.schedules).values({
      id,
      classroomId: params.classroomId,
      teacherId: params.teacherId,
      groupId: params.groupId,
      dayOfWeek: null,
      startTime: null,
      endTime: null,
      startAt: params.startAt,
      endAt: params.endAt,
      recurrence: 'one_off',
    });
    return id;
  }

  async function insertWeeklySchedule(params: {
    classroomId: string;
    teacherId: string;
    groupId: string;
    dayOfWeek: number;
    startTime: string;
    endTime: string;
    id?: string;
  }): Promise<string> {
    const id = params.id ?? crypto.randomUUID();
    await openpathDb.insert(openpathSchema.schedules).values({
      id,
      classroomId: params.classroomId,
      teacherId: params.teacherId,
      groupId: params.groupId,
      dayOfWeek: params.dayOfWeek,
      startTime: params.startTime,
      endTime: params.endTime,
      startAt: null,
      endAt: null,
      recurrence: 'weekly',
    });
    return id;
  }

  after(async () => {
    if (hostnames.length > 0) {
      await openpathDb
        .delete(openpathSchema.healthReports)
        .where(inArray(openpathSchema.healthReports.hostname, hostnames));
    }
    if (classroomIds.length > 0) {
      await openpathDb
        .delete(openpathSchema.schedules)
        .where(inArray(openpathSchema.schedules.classroomId, classroomIds));
      await openpathDb
        .delete(openpathSchema.machines)
        .where(inArray(openpathSchema.machines.classroomId, classroomIds));
      await openpathDb
        .delete(openpathSchema.classrooms)
        .where(inArray(openpathSchema.classrooms.id, classroomIds));
    }
    if (classroomLinkIds.length > 0) {
      await db
        .delete(schema.cpOrganizationClassrooms)
        .where(inArray(schema.cpOrganizationClassrooms.id, classroomLinkIds));
    }
    if (orgIds.length > 0) {
      await db.delete(schema.cpOrganizations).where(inArray(schema.cpOrganizations.id, orgIds));
    }
    if (userIds.length > 0) {
      await openpathDb
        .delete(openpathSchema.users)
        .where(inArray(openpathSchema.users.id, userIds));
    }
    if (groupIds.length > 0) {
      await openpathDb
        .delete(openpathSchema.whitelistGroups)
        .where(inArray(openpathSchema.whitelistGroups.id, groupIds));
    }
  });

  it('adds currentClass for weekly, one-off, no-class and manual-group classrooms', async () => {
    const orgId = await createOrg('current-class');
    const groupId = await createGroup('current-class');
    const manualGroupId = await createGroup('current-class-manual');
    const weeklyTeacher = await createTeacher('weekly', 'Ana Weekly');
    const oneOffTeacher = await createTeacher('oneoff', 'Luis OneOff');

    const weeklyRoom = await createClassroom(orgId, 'weekly', { groupId });
    await insertWeeklySchedule({
      classroomId: weeklyRoom,
      teacherId: weeklyTeacher,
      groupId,
      dayOfWeek: 5,
      startTime: '08:30:00',
      endTime: '11:25:00',
    });

    const oneOffRoom = await createClassroom(orgId, 'oneoff', { groupId });
    await insertOneOffSchedule({
      classroomId: oneOffRoom,
      teacherId: oneOffTeacher,
      groupId,
      startAt: new Date(NOW.getTime() - 30 * 60_000),
      endAt: new Date(NOW.getTime() + 2 * 60 * 60_000),
    });

    const overlapRoom = await createClassroom(orgId, 'overlap', { groupId });
    await insertWeeklySchedule({
      classroomId: overlapRoom,
      teacherId: weeklyTeacher,
      groupId,
      dayOfWeek: 5,
      startTime: '08:30:00',
      endTime: '11:25:00',
    });
    await insertOneOffSchedule({
      classroomId: overlapRoom,
      teacherId: oneOffTeacher,
      groupId,
      startAt: new Date(NOW.getTime() - 30 * 60_000),
      endAt: new Date(NOW.getTime() + 3 * 60 * 60_000),
    });

    const noClassRoom = await createClassroom(orgId, 'noclass', { groupId });
    const manualRoom = await createClassroom(orgId, 'manual', {
      groupId,
      activeGroupId: manualGroupId,
    });
    await insertOneOffSchedule({
      classroomId: manualRoom,
      teacherId: oneOffTeacher,
      groupId,
      startAt: new Date(NOW.getTime() - 30 * 60_000),
      endAt: new Date(NOW.getTime() + 4 * 60 * 60_000),
    });

    const classrooms = await listTenantClassrooms({
      organizationId: orgId,
      userRole: 'admin',
      userId: 'list-admin',
      now: NOW,
    });
    const byId = new Map(classrooms.map((classroom) => [classroom.id, classroom]));

    const weeklyExpectedEnd = resolveScheduleEnd(
      { recurrence: 'weekly', endTime: '11:25:00', endAt: null },
      NOW,
      getScheduleTimeZone()
    );
    assert.ok(weeklyExpectedEnd);
    assert.deepStrictEqual(byId.get(weeklyRoom)?.currentClass, {
      teacherName: 'Ana Weekly',
      endsAt: weeklyExpectedEnd.toISOString(),
    });
    assert.deepStrictEqual(byId.get(oneOffRoom)?.currentClass, {
      teacherName: 'Luis OneOff',
      endsAt: new Date(NOW.getTime() + 2 * 60 * 60_000).toISOString(),
    });
    assert.deepStrictEqual(byId.get(overlapRoom)?.currentClass, {
      teacherName: 'Luis OneOff',
      endsAt: new Date(NOW.getTime() + 3 * 60 * 60_000).toISOString(),
    });
    assert.ok('currentClass' in (byId.get(noClassRoom) ?? {}));
    assert.strictEqual(byId.get(noClassRoom)?.currentClass, null);
    assert.strictEqual(byId.get(manualRoom)?.currentGroupSource, 'manual');
    assert.strictEqual(byId.get(manualRoom)?.currentGroupId, manualGroupId);
    assert.deepStrictEqual(byId.get(manualRoom)?.currentClass, {
      teacherName: 'Luis OneOff',
      endsAt: new Date(NOW.getTime() + 4 * 60 * 60_000).toISOString(),
    });

    const weekend = await listTenantClassrooms({
      organizationId: orgId,
      userRole: 'admin',
      userId: 'list-admin',
      now: WEEKEND_NOW,
    });
    assert.strictEqual(
      weekend.find((classroom) => classroom.id === weeklyRoom)?.currentClass,
      null
    );
  });

  it('turns empty or whitespace teacher names into null', async () => {
    const orgId = await createOrg('nameless');
    const groupId = await createGroup('nameless');
    const room = await createClassroom(orgId, 'nameless', { groupId });
    for (const name of ['   ', '']) {
      const teacherId = await createTeacher('nameless', name);
      await insertOneOffSchedule({
        classroomId: room,
        teacherId,
        groupId,
        startAt: new Date(NOW.getTime() - 60_000),
        endAt: new Date(NOW.getTime() + 60 * 60_000),
      });
      const [presented] = await listTenantClassrooms({
        organizationId: orgId,
        userRole: 'admin',
        userId: 'list-admin',
        now: NOW,
      });
      assert.deepStrictEqual(presented?.currentClass, {
        teacherName: null,
        endsAt: new Date(NOW.getTime() + 60 * 60_000).toISOString(),
      });
      await openpathDb
        .delete(openpathSchema.schedules)
        .where(eq(openpathSchema.schedules.classroomId, room));
    }
  });

  it('attaches health only to connected machines without decommission', async () => {
    const orgId = await createOrg('health');
    const groupId = await createGroup('health');
    const room = await createClassroom(orgId, 'health', { groupId });
    const reportTime = new Date(NOW.getTime() - 60_000);
    const withReport = await insertMachine({
      classroomId: room,
      label: 'with-report',
      lastSeen: reportTime,
    });
    await insertReport({
      hostname: withReport,
      status: 'DEGRADED',
      reasonCodes: ['watchdog_stale'],
      firewallActive: 1,
      dnsResolving: 0,
      reportedAt: reportTime,
    });
    const withoutReport = await insertMachine({
      classroomId: room,
      label: 'without-report',
      lastSeen: reportTime,
    });
    const offline = await insertMachine({
      classroomId: room,
      label: 'offline',
      lastSeen: new Date(NOW.getTime() - 10 * 60_000),
    });
    await insertReport({ hostname: offline, reportedAt: reportTime });
    const decommissioning = await insertMachine({
      classroomId: room,
      label: 'decommissioning',
      lastSeen: reportTime,
      decommission: true,
    });
    await insertReport({ hostname: decommissioning, reportedAt: reportTime });

    const [presented] = await listTenantClassrooms({
      organizationId: orgId,
      userRole: 'admin',
      userId: 'list-admin',
      now: NOW,
    });
    assert.ok(presented);
    const byHostname = new Map(presented.machines.map((machine) => [machine.hostname, machine]));
    assert.deepStrictEqual(byHostname.get(withReport)?.health, {
      status: 'DEGRADED',
      reasonCodes: ['watchdog_stale'],
      firewallActive: true,
      dnsResolving: false,
      reportedAt: reportTime.toISOString(),
    });
    assert.strictEqual(byHostname.get(withoutReport)?.health, null);
    assert.strictEqual(byHostname.get(offline)?.health, null);
    assert.strictEqual(byHostname.get(decommissioning)?.health, null);
  });

  it('does not send currentClass or health to a non-admin member', async () => {
    const orgId = await createOrg('member');
    const groupId = await createGroup('member');
    const teacherId = await createTeacher('member', 'Visible Teacher');
    const room = await createClassroom(orgId, 'member', { groupId });
    await insertOneOffSchedule({
      classroomId: room,
      teacherId,
      groupId,
      startAt: new Date(NOW.getTime() - 60_000),
      endAt: new Date(NOW.getTime() + 60 * 60_000),
    });
    const hostname = await insertMachine({
      classroomId: room,
      label: 'member',
      lastSeen: new Date(NOW.getTime() - 60_000),
    });
    await insertReport({ hostname, reportedAt: new Date(NOW.getTime() - 60_000) });

    const classrooms = await listTenantClassrooms({
      organizationId: orgId,
      userRole: 'teacher',
      userId: 'member-teacher',
      now: NOW,
    });
    const presented = classrooms.find((classroom) => classroom.id === room);
    assert.ok(presented);
    assert.strictEqual('currentClass' in presented, false);
    assert.strictEqual(presented.machines.length, 1);
    assert.strictEqual('health' in (presented.machines[0] ?? {}), false);
  });

  it('never returns machines or health reports from another organization', async () => {
    const ownOrg = await createOrg('isolation-own');
    const otherOrg = await createOrg('isolation-other');
    const groupId = await createGroup('isolation');
    const room = await createClassroom(ownOrg, 'isolation-own', { groupId });
    const otherRoom = await createClassroom(otherOrg, 'isolation-other', { groupId });
    const ownMachine = await insertMachine({
      classroomId: room,
      label: 'isolation-own',
      lastSeen: new Date(NOW.getTime() - 60_000),
    });
    const otherMachine = await insertMachine({
      classroomId: otherRoom,
      label: 'isolation-other',
      lastSeen: new Date(NOW.getTime() - 60_000),
    });
    await insertReport({ hostname: otherMachine, reportedAt: new Date(NOW.getTime() - 60_000) });
    await insertReport({ hostname: ownMachine, reportedAt: new Date(NOW.getTime() - 60_000) });

    const classrooms = await listTenantClassrooms({
      organizationId: ownOrg,
      userRole: 'admin',
      userId: 'isolation-admin',
      now: NOW,
    });
    assert.deepStrictEqual(
      classrooms.map((classroom) => classroom.id),
      [room]
    );
    const text = JSON.stringify(classrooms);
    assert.ok(!text.includes(otherRoom));
    assert.ok(!text.includes(otherMachine));
  });

  it('uses a fixed number of queries for 1 classroom and for 10 classrooms', async () => {
    const orgId = await createOrg('query-count');
    const groupId = await createGroup('query-count');
    const teacherId = await createTeacher('query-count', 'Query Teacher');

    const addClassroom = async (label: string): Promise<void> => {
      const room = await createClassroom(orgId, label, { groupId });
      await insertOneOffSchedule({
        classroomId: room,
        teacherId,
        groupId,
        startAt: new Date(NOW.getTime() - 60_000),
        endAt: new Date(NOW.getTime() + 60 * 60_000),
      });
      const hostname = await insertMachine({
        classroomId: room,
        label,
        lastSeen: new Date(NOW.getTime() - 60_000),
      });
      await insertReport({ hostname, reportedAt: new Date(NOW.getTime() - 60_000) });
    };

    const countQueries = async (): Promise<{
      result: Awaited<ReturnType<typeof listTenantClassrooms>>;
      queries: number;
    }> => {
      const queryPool = pool as unknown as {
        query: (...args: unknown[]) => Promise<unknown>;
      };
      const originalQuery = queryPool.query;
      let queries = 0;
      queryPool.query = (...args: unknown[]): Promise<unknown> => {
        queries += 1;
        return originalQuery.apply(pool, args as Parameters<typeof pool.query>);
      };
      try {
        const result = await listTenantClassrooms({
          organizationId: orgId,
          userRole: 'admin',
          userId: 'query-admin',
          now: NOW,
        });
        return { result, queries };
      } finally {
        queryPool.query = originalQuery;
      }
    };

    await addClassroom('query-1');
    const one = await countQueries();
    assert.strictEqual(one.result.length, 1);

    for (let index = 2; index <= 10; index += 1) {
      await addClassroom(`query-${String(index)}`);
    }
    const ten = await countQueries();
    assert.strictEqual(ten.result.length, 10);
    assert.strictEqual(ten.queries, one.queries);
  });
});
