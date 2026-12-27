import { TRPCError } from '@trpc/server';

import { getMachinesByClassroomId } from '../../db/openpath-repos/classrooms.repo.js';
import {
  allowVmInternetAndNotify,
  blockVmInternetAndNotify,
  getVmInternetRow,
  setVmInternetDefaultAndNotify,
} from '../../db/openpath-repos/classroom-vm-internet.repo.js';
import { assertClassroomAccess, assertOrgClassroomAccess } from '../../lib/tenant-access.js';
import {
  resolveVmInternetAllowance,
  resolveVmInternetState,
  summarizeVmInternetPostures,
  type ApprovalClassContext,
  type VmInternetAllowDuration,
} from '../../openpath/domain.js';
import type { ClassroomVmInternetStatus } from '../../openpath/shared.js';
import { resolveClassroomClassContext } from '../request-approval-class-context.service.js';
import { getScheduleTimeZone } from '../schedules/schedule-time.js';
import { refusal } from '../../lib/trpc-errors.js';

// Same rules and response as OpenPath's classroom-vm-internet.service.ts, so the
// shared SPA works unchanged. Every entry point checks first that the classroom
// belongs to the caller's organization and, for non-admins, that it is not
// exclusive to someone else.

interface TenantClassroom {
  organizationId: string;
  classroomId: string;
}

interface TenantClassroomViewer extends TenantClassroom {
  userRole: string | undefined;
  userId: string;
}

async function assertViewerAccess({
  organizationId,
  userRole,
  userId,
  classroomId,
}: TenantClassroomViewer): Promise<void> {
  await assertClassroomAccess({ organizationId, userRole, user: { sub: userId } }, classroomId);
}

function resolveAllowance(
  duration: VmInternetAllowDuration,
  now: Date,
  classContext: ApprovalClassContext | null
) {
  return resolveVmInternetAllowance({
    duration,
    now,
    classContext,
    timeZone: getScheduleTimeZone(),
  });
}

function classroomNotFound(): TRPCError {
  return refusal('NOT_FOUND', 'Classroom not found', 'classroom_not_found');
}

async function buildStatus(classroomId: string): Promise<ClassroomVmInternetStatus> {
  const now = new Date();
  const [row, classContext, machines] = await Promise.all([
    getVmInternetRow(classroomId),
    resolveClassroomClassContext(classroomId, now),
    getMachinesByClassroomId(classroomId),
  ]);
  if (!row) throw classroomNotFound();

  const state = resolveVmInternetState(row, { now, classContext });
  return {
    classroomId,
    blockedByDefault: state.blockedByDefault,
    allowedUntil: state.allowedUntil?.toISOString() ?? null,
    effective: state.effective,
    classActive: classContext !== null,
    classEndAvailable: resolveAllowance('class', now, classContext).ok,
    machines: summarizeVmInternetPostures(machines),
  };
}

async function finishWrite(
  classroomId: string,
  written: boolean
): Promise<ClassroomVmInternetStatus> {
  if (!written) throw classroomNotFound();
  return buildStatus(classroomId);
}

export async function getVmInternetForTenant(
  viewer: TenantClassroomViewer
): Promise<ClassroomVmInternetStatus> {
  await assertViewerAccess(viewer);
  return buildStatus(viewer.classroomId);
}

export async function allowVmInternetForTenant(
  params: TenantClassroomViewer & { duration: VmInternetAllowDuration }
): Promise<ClassroomVmInternetStatus> {
  await assertViewerAccess(params);
  const { classroomId, duration } = params;

  const now = new Date();
  const classContext =
    duration === 'class' ? await resolveClassroomClassContext(classroomId, now) : null;
  const result = resolveAllowance(duration, now, classContext);
  if (!result.ok) {
    throw refusal('BAD_REQUEST', result.code, 'class_duration_unavailable');
  }
  return finishWrite(classroomId, await allowVmInternetAndNotify(classroomId, result.allowance));
}

export async function blockVmInternetForTenant(
  viewer: TenantClassroomViewer
): Promise<ClassroomVmInternetStatus> {
  await assertViewerAccess(viewer);
  const { classroomId } = viewer;
  return finishWrite(classroomId, await blockVmInternetAndNotify(classroomId));
}

export async function setVmInternetDefaultForTenant({
  organizationId,
  classroomId,
  blocked,
}: TenantClassroom & { blocked: boolean }): Promise<ClassroomVmInternetStatus> {
  await assertOrgClassroomAccess(organizationId, classroomId);
  return finishWrite(classroomId, await setVmInternetDefaultAndNotify(classroomId, blocked));
}
