import type { ClassroomAppRequest, ClassroomApprovedApp } from '../../openpath/shared.js';
import { getPublisherOrganization, hasInterpreterWarning } from '../../openpath/shared.js';
import {
  ClassroomAppError,
  approveClassroomAppRequest,
  getClassroomAppRequestClassroomId,
  getClassroomApprovedAppClassroomId,
  listClassroomAppRequests,
  listClassroomApprovedApps,
  rejectClassroomAppRequest,
  removeClassroomApprovedApp,
  type ClassroomAppRequestStatus,
  type DbExecutor,
} from '../../openpath/domain-db.js';
import { logger } from '../../lib/logger.js';
import { openpathDb } from '../openpath.js';
import { getMachinesByClassroomId } from './classrooms.repo.js';
import { notifyOpenPathMachinesRefresh } from './publish.js';

// Owning module for classroom_app_requests and classroom_approved_apps writes.
// Persistence is delegated to @openpath/domain-db/classroom-apps through the
// shared OpenPath executor. Approving or removing an app changes the agent
// client-config without changing the group, so both notify every machine in
// the classroom; rejecting a request does not change policy and does not wake
// the agents.

export { ClassroomAppError };

const domainDbExecutor = openpathDb as unknown as DbExecutor;

type ApprovedAppRow = Awaited<ReturnType<typeof listClassroomApprovedApps>>[number];
type AppRequestRow = Awaited<ReturnType<typeof listClassroomAppRequests>>[number];

function toApprovedAppDto(row: ApprovedAppRow): ClassroomApprovedApp {
  return {
    id: row.id,
    classroomId: row.classroomId,
    publisherName: row.publisherName,
    productName: row.productName,
    approvedBy: row.approvedBy,
    approvedAt: (row.approvedAt ?? new Date(0)).toISOString(),
    sourceRequestId: row.sourceRequestId ?? null,
    publisherOrganization: getPublisherOrganization(row.publisherName),
    interpreterWarning: hasInterpreterWarning(row.productName),
  };
}

function toAppRequestDto(row: AppRequestRow): ClassroomAppRequest {
  return {
    id: row.id,
    classroomId: row.classroomId,
    publisherName: row.publisherName,
    productName: row.productName,
    displayName: row.displayName,
    sampleBinary: row.sampleBinary,
    reason: row.reason ?? null,
    clientVersion: row.clientVersion ?? null,
    status: row.status as ClassroomAppRequestStatus,
    requestCount: row.requestCount,
    machineHostnames: [...row.machineHostnames],
    createdAt: (row.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (row.updatedAt ?? new Date(0)).toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolvedBy: row.resolvedBy ?? null,
    resolutionNote: row.resolutionNote ?? null,
    publisherOrganization: getPublisherOrganization(row.publisherName),
    interpreterWarning: hasInterpreterWarning(row.productName),
  };
}

// Best-effort wake-up after the write has committed: a failure here must not
// turn a saved approval or removal into an error, because agents also pick the
// change up on their next poll.
async function notifyClassroomMachines(classroomId: string): Promise<void> {
  try {
    const machines = await getMachinesByClassroomId(classroomId);
    const hostnames = machines
      .map((machine) => machine.hostname)
      .filter((hostname) => hostname.trim().length > 0);
    await notifyOpenPathMachinesRefresh(hostnames);
  } catch (err) {
    logger.warn('Failed to notify classroom machines after an app list change', {
      classroomId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function listApprovedAppsForClassroom(
  classroomId: string
): Promise<ClassroomApprovedApp[]> {
  const rows = await listClassroomApprovedApps(domainDbExecutor, classroomId);
  return rows.map(toApprovedAppDto);
}

export async function listAppRequestsForClassrooms(input: {
  classroomIds: string[];
  status?: ClassroomAppRequestStatus | undefined;
}): Promise<ClassroomAppRequest[]> {
  const rows = await listClassroomAppRequests(domainDbExecutor, input);
  return rows.map(toAppRequestDto);
}

export async function getAppRequestClassroomId(requestId: string): Promise<string | null> {
  return await getClassroomAppRequestClassroomId(domainDbExecutor, requestId);
}

export async function getApprovedAppClassroomId(approvedAppId: string): Promise<string | null> {
  return await getClassroomApprovedAppClassroomId(domainDbExecutor, approvedAppId);
}

export async function approveAppRequestAndNotify(
  requestId: string,
  approvedBy: string
): Promise<{ classroomId: string; approvedAppId: string }> {
  const approved = await approveClassroomAppRequest(domainDbExecutor, { requestId, approvedBy });
  await notifyClassroomMachines(approved.classroomId);
  return approved;
}

export async function rejectAppRequest(
  requestId: string,
  resolvedBy: string,
  note?: string | undefined
): Promise<{ classroomId: string }> {
  return await rejectClassroomAppRequest(domainDbExecutor, { requestId, resolvedBy, note });
}

export async function removeApprovedAppAndNotify(
  approvedAppId: string
): Promise<{ classroomId: string }> {
  const removed = await removeClassroomApprovedApp(domainDbExecutor, { approvedAppId });
  await notifyClassroomMachines(removed.classroomId);
  return removed;
}
