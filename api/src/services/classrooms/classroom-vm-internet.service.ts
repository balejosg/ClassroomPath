import { TRPCError } from '@trpc/server';

import { getMachinesByClassroomId } from '../../db/openpath-repos/classrooms.repo.js';
import {
  allowVmInternetAndNotify,
  blockVmInternetAndNotify,
  getVmInternetRow,
  setVmInternetDefaultAndNotify,
} from '../../db/openpath-repos/classroom-vm-internet.repo.js';
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';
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

// Same rules and response as OpenPath's classroom-vm-internet.service.ts, so the
// shared SPA works unchanged. Every entry point checks first that the classroom
// belongs to the caller's organization.

interface TenantClassroom {
  organizationId: string;
  classroomId: string;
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
  return new TRPCError({ code: 'NOT_FOUND', message: 'Classroom not found' });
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

export async function getVmInternetForTenant({
  organizationId,
  classroomId,
}: TenantClassroom): Promise<ClassroomVmInternetStatus> {
  await assertOrgClassroomAccess(organizationId, classroomId);
  return buildStatus(classroomId);
}

export async function allowVmInternetForTenant({
  organizationId,
  classroomId,
  duration,
}: TenantClassroom & { duration: VmInternetAllowDuration }): Promise<ClassroomVmInternetStatus> {
  await assertOrgClassroomAccess(organizationId, classroomId);

  const now = new Date();
  const classContext =
    duration === 'class' ? await resolveClassroomClassContext(classroomId, now) : null;
  const result = resolveAllowance(duration, now, classContext);
  if (!result.ok) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: result.code });
  }
  return finishWrite(classroomId, await allowVmInternetAndNotify(classroomId, result.allowance));
}

export async function blockVmInternetForTenant({
  organizationId,
  classroomId,
}: TenantClassroom): Promise<ClassroomVmInternetStatus> {
  await assertOrgClassroomAccess(organizationId, classroomId);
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
