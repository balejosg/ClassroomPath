import { and, eq } from 'drizzle-orm';
import { nanoid } from 'nanoid';

import { db } from '../../db/index.js';
import {
  createClassroom,
  getClassroomById,
  updateCaptivePortalDomainsIfSupported,
} from '../../db/openpath-repos/classrooms.repo.js';
import { deleteOrphanClassroomWithoutLink } from '../../db/openpath-repos/organization-privacy.repo.js';
import { isPgForeignKeyViolation } from '../../lib/pg-errors.js';
import * as schema from '../../db/schema.js';
import { runUpstreamFirstProvisioningWorkflow } from '../../lib/cross-system-workflow-engine.js';
import type {
  getMutationResult,
  getOrCreateMutationOperation,
} from '../../lib/cross-system-mutations.js';

type MutationOperation = Awaited<ReturnType<typeof getOrCreateMutationOperation>>;
type StoredClassroomCreateResult = NonNullable<
  ReturnType<
    typeof getMutationResult<{
      classroomId: string;
    }>
  >
>;

export async function runCreateClassroomWorkflow(params: {
  captivePortalDomains: string[];
  defaultGroupId?: string | null;
  displayName: string;
  operation: MutationOperation;
  organizationId: string;
  scopedName: string;
  storedResult: StoredClassroomCreateResult | null;
}) {
  let classroom = params.storedResult
    ? await getClassroomById(params.storedResult.classroomId)
    : undefined;

  const workflow = await runUpstreamFirstProvisioningWorkflow({
    operation: params.operation,
    initialResult: params.storedResult,
    initialState: { classroom },
    metadata: params.operation.metadata as Record<string, unknown>,
    createUpstream: async () => {
      const classroomId = nanoid();
      const createdClassroom = await createClassroom({
        id: classroomId,
        name: params.scopedName,
        displayName: params.displayName,
        defaultGroupId: params.defaultGroupId,
      });

      const updatedCaptivePortalDomains =
        params.captivePortalDomains.length > 0 &&
        (await updateCaptivePortalDomainsIfSupported(classroomId, params.captivePortalDomains));
      const classroomForState = updatedCaptivePortalDomains
        ? ((await getClassroomById(classroomId)) ?? createdClassroom)
        : createdClassroom;

      return {
        organizationId: params.organizationId,
        result: { classroomId },
        state: { classroom: classroomForState },
      };
    },
    linkLocal: async ({ result, state }) => {
      if (!result || !state.classroom) {
        return;
      }

      const existingLink = await db
        .select({ id: schema.cpOrganizationClassrooms.id })
        .from(schema.cpOrganizationClassrooms)
        .where(
          and(
            eq(schema.cpOrganizationClassrooms.organizationId, params.organizationId),
            eq(schema.cpOrganizationClassrooms.classroomId, state.classroom.id)
          )
        )
        .limit(1);

      if (existingLink.length === 0) {
        try {
          await db.insert(schema.cpOrganizationClassrooms).values({
            id: nanoid(),
            organizationId: params.organizationId,
            classroomId: state.classroom.id,
          });
        } catch (error) {
          if (isPgForeignKeyViolation(error)) {
            try {
              await deleteOrphanClassroomWithoutLink(db, state.classroom.id);
            } catch {
              // Never replace the original foreign-key failure.
            }
          }
          throw error;
        }
      }

      return {
        organizationId: params.organizationId,
        result,
      };
    },
    complete: async ({ result }) => {
      if (!result) {
        return;
      }

      return {
        organizationId: params.organizationId,
        result,
      };
    },
  });

  classroom = workflow.state.classroom;
  return classroom;
}
