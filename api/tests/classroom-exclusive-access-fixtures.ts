import { db, schema } from '../src/db/index.js';
import { openpathDb, openpathSchema } from '../src/db/openpath.js';
import { appRouter } from '../src/trpc/router.js';
import type { Context } from '../src/trpc/context.js';

// Shared seeding for the exclusive classroom suites (repo, service, router).

export const ORG = 'org_excl_a';
export const OTHER_ORG = 'org_excl_b';
export const CLASSROOM = 'classroom_excl_a';
export const SHARED_CLASSROOM = 'classroom_excl_shared';
export const OTHER_CLASSROOM = 'classroom_excl_b';
export const GROUP = 'group_excl';
/** Teacher the classroom is given to. Holds no groups on purpose. */
export const ASSIGNED = 'excl-assigned';
/** Teacher with group permission who would reach the classroom if it were shared. */
export const OUTSIDER = 'excl-outsider';
export const ADMIN = 'excl-admin';
export const VIEWER = 'excl-viewer';
export const OTHER_ADMIN = 'excl-admin-b';

export const HOUR = 60 * 60 * 1000;

export function callerFor(userId: string, role: 'teacher' | 'admin' | 'student' = 'teacher') {
  const context: Context = {
    user: {
      sub: userId,
      email: `${userId}@example.com`,
      name: userId,
      roles: [{ role, groupIds: role === 'teacher' ? [GROUP] : [] }],
    },
    token: 'test-access-token',
    req: { headers: {} } as never,
    res: {} as never,
    authFailure: null,
  };
  return appRouter.createCaller(context);
}

async function seedOrganization(organizationId: string, classroomIds: string[]) {
  await db
    .insert(schema.cpOrganizations)
    .values({ id: organizationId, name: `Org ${organizationId}`, createdBy: 'seed' });
  await db.insert(schema.cpOrganizationEntitlements).values({
    organizationId,
    source: 'manual_admin',
    status: 'active',
    productKind: 'annual',
    classroomLimit: 25,
    grantedBy: 'seed',
  });
  for (const classroomId of classroomIds) {
    // Deliberately the pre-feature row shape: no exclusive_* values.
    await openpathDb
      .insert(openpathSchema.classrooms)
      .values({ id: classroomId, name: classroomId, displayName: classroomId });
    await db
      .insert(schema.cpOrganizationClassrooms)
      .values({ id: `link_${classroomId}`, organizationId, classroomId });
  }
}

async function seedMember(
  userId: string,
  organizationId: string,
  role: 'admin' | 'teacher' | 'viewer',
  openPathRole?: { role: 'admin' | 'teacher'; groupIds: string[] }
) {
  await openpathDb.insert(openpathSchema.users).values({
    id: userId,
    email: `${userId}@example.com`,
    name: userId,
    passwordHash: 'hashed',
  });
  await db
    .insert(schema.cpMemberships)
    .values({ id: `mem_${userId}`, organizationId, userId, role, invitedBy: 'seed' });
  if (openPathRole) {
    const roleId = `role_${userId}`;
    await openpathDb
      .insert(openpathSchema.roles)
      .values({ id: roleId, userId, role: openPathRole.role });
    for (const groupId of openPathRole.groupIds) {
      await openpathDb.insert(openpathSchema.roleGroups).values({ roleId, groupId });
    }
  }
}

export async function seedExclusiveScenario(): Promise<void> {
  await seedOrganization(ORG, [CLASSROOM, SHARED_CLASSROOM]);
  await seedOrganization(OTHER_ORG, [OTHER_CLASSROOM]);
  await openpathDb
    .insert(openpathSchema.whitelistGroups)
    .values({ id: GROUP, name: GROUP, displayName: GROUP });
  await db
    .insert(schema.cpOrganizationGroups)
    .values({ id: 'orggroup_excl', organizationId: ORG, groupId: GROUP, publicName: GROUP });
  await seedMember(ADMIN, ORG, 'admin', { role: 'admin', groupIds: [] });
  await seedMember(ASSIGNED, ORG, 'teacher', { role: 'teacher', groupIds: [] });
  await seedMember(OUTSIDER, ORG, 'teacher', { role: 'teacher', groupIds: [GROUP] });
  await seedMember(VIEWER, ORG, 'viewer');
  await seedMember(OTHER_ADMIN, OTHER_ORG, 'admin', { role: 'admin', groupIds: [] });
}

export async function seedReservation(teacherId: string, dayOfWeek: number): Promise<string> {
  const [row] = await openpathDb
    .insert(openpathSchema.schedules)
    .values({
      classroomId: CLASSROOM,
      teacherId,
      groupId: GROUP,
      dayOfWeek,
      startTime: '08:00',
      endTime: '09:00',
      recurrence: 'weekly',
    })
    .returning({ id: openpathSchema.schedules.id });
  if (!row) throw new Error('reservation not inserted');
  return row.id;
}
