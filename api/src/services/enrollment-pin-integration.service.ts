import type { OpenPathForwardRequest } from '../lib/openpath/headers.js';
import {
  openPathGateway,
  type OpenPathClassroomEnrollmentPinState,
  type OpenPathGateway,
} from '../lib/openpath/gateway.js';
import { assertOrgClassroomAccess } from '../lib/tenant-access.js';

export type EnrollmentPinIntegrationGateway = Pick<
  OpenPathGateway,
  | 'getActiveClassroomEnrollmentPin'
  | 'generateClassroomEnrollmentPin'
  | 'revokeClassroomEnrollmentPin'
>;

export interface EnrollmentPinIntegrationInput {
  organizationId: string;
  classroomId: string;
  token: string | null;
  req?: OpenPathForwardRequest;
}

export interface EnrollmentPinIntegrationDependencies {
  gateway?: EnrollmentPinIntegrationGateway;
  assertClassroomAccess?: typeof assertOrgClassroomAccess;
}

async function resolveContext(
  input: EnrollmentPinIntegrationInput,
  dependencies: EnrollmentPinIntegrationDependencies
): Promise<EnrollmentPinIntegrationGateway> {
  const assertClassroomAccess = dependencies.assertClassroomAccess ?? assertOrgClassroomAccess;
  const gateway = dependencies.gateway ?? openPathGateway;
  await assertClassroomAccess(input.organizationId, input.classroomId);
  return gateway;
}

export async function getClassroomPathEnrollmentPin(
  input: EnrollmentPinIntegrationInput,
  dependencies: EnrollmentPinIntegrationDependencies = {}
): Promise<OpenPathClassroomEnrollmentPinState> {
  const gateway = await resolveContext(input, dependencies);
  return gateway.getActiveClassroomEnrollmentPin({
    req: input.req,
    token: input.token,
    input: { classroomId: input.classroomId },
  });
}

export async function generateClassroomPathEnrollmentPin(
  input: EnrollmentPinIntegrationInput,
  dependencies: EnrollmentPinIntegrationDependencies = {}
): Promise<OpenPathClassroomEnrollmentPinState> {
  const gateway = await resolveContext(input, dependencies);
  return gateway.generateClassroomEnrollmentPin({
    req: input.req,
    token: input.token,
    input: { classroomId: input.classroomId },
  });
}

export async function revokeClassroomPathEnrollmentPin(
  input: EnrollmentPinIntegrationInput,
  dependencies: EnrollmentPinIntegrationDependencies = {}
): Promise<OpenPathClassroomEnrollmentPinState> {
  const gateway = await resolveContext(input, dependencies);
  return gateway.revokeClassroomEnrollmentPin({
    req: input.req,
    token: input.token,
    input: { classroomId: input.classroomId },
  });
}
