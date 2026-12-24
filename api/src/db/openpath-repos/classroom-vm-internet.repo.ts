import {
  clearClassroomVmInternetAllowance,
  getClassroomVmInternet,
  setClassroomVmInternetAllowance,
  setClassroomVmInternetDefault,
  type ClassroomVmInternetRow,
  type DbExecutor,
  type VmInternetAllowance,
} from '../../openpath/domain-db.js';
import { openpathDb } from '../openpath.js';
import { notifyClassroomMachinesRefresh } from './classrooms.repo.js';

// Owning module for the classrooms.vm_internet_* columns. Persistence is
// delegated to @openpath/domain-db/classroom-vm-internet. Every write changes
// the agent client-config without changing the group, so each one wakes every
// machine in the classroom. Writes return false when the classroom is missing.

const domainDbExecutor = openpathDb as unknown as DbExecutor;

export async function getVmInternetRow(
  classroomId: string
): Promise<ClassroomVmInternetRow | null> {
  return getClassroomVmInternet(domainDbExecutor, classroomId);
}

async function notifyIfWritten(classroomId: string, written: boolean): Promise<boolean> {
  if (written) await notifyClassroomMachinesRefresh(classroomId);
  return written;
}

export async function allowVmInternetAndNotify(
  classroomId: string,
  allowance: VmInternetAllowance
): Promise<boolean> {
  return notifyIfWritten(
    classroomId,
    await setClassroomVmInternetAllowance(domainDbExecutor, { classroomId, allowance })
  );
}

export async function blockVmInternetAndNotify(classroomId: string): Promise<boolean> {
  return notifyIfWritten(
    classroomId,
    await clearClassroomVmInternetAllowance(domainDbExecutor, { classroomId })
  );
}

export async function setVmInternetDefaultAndNotify(
  classroomId: string,
  blocked: boolean
): Promise<boolean> {
  return notifyIfWritten(
    classroomId,
    await setClassroomVmInternetDefault(domainDbExecutor, { classroomId, blocked })
  );
}
