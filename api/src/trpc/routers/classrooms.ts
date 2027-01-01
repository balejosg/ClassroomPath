import { annotateRequestLog } from '../../openpath/request-log.js';
import { z } from 'zod';
import { TRPCError } from '@trpc/server';
import {
  router,
  teacherOrAdminProcedure,
  tenantAdminProcedure,
  tenantMemberProcedure,
} from '../trpc.js';
import {
  getTenantClassroomById,
  listActiveClassroomExemptions,
  listTenantClassroomMachines,
  listTenantClassrooms,
} from '../../services/classrooms/classroom-access.service.js';
import {
  createClassroomExemptionForTenant,
  createOperationalClassroomExemptionForTenant,
  createClassroomForTenant,
  deleteClassroomExemptionForTenant,
  deleteClassroomForTenant,
  deleteClassroomMachineForTenant,
  setActiveGroupForTenant,
  updateClassroomForTenant,
} from '../../services/classrooms/classroom-write.service.js';

import {
  listFavoriteClassroomsForTenant,
  setFavoriteClassroomForTenant,
} from '../../services/classrooms/classroom-favorites.service.js';
import {
  cancelMachineDecommissionForTenant,
  forgetClassroomMachinesForTenant,
  forgetMachineForTenant,
  requestClassroomMachinesDecommissionForTenant,
  requestMachineDecommissionForTenant,
} from '../../services/classrooms/classroom-machine-removal.service.js';
import {
  allowVmInternetForTenant,
  blockVmInternetForTenant,
  getVmInternetForTenant,
  setVmInternetDefaultForTenant,
} from '../../services/classrooms/classroom-vm-internet.service.js';
import {
  previewExclusiveTeacherForTenant,
  setExclusiveTeacherForTenant,
} from '../../services/classrooms/classroom-exclusive-access.service.js';
import { assertClassroomAccess } from '../../lib/tenant-access.js';
import type { Reason } from '../../lib/reasons.js';
import { refusal } from '../../lib/trpc-errors.js';
import {
  ClassroomAppError,
  approveAppRequestAndNotify,
  getAppRequestClassroomId,
  getApprovedAppClassroomId,
  listAppRequestsForClassrooms,
  listApprovedAppsForClassroom,
  rejectAppRequest,
  removeApprovedAppAndNotify,
} from '../../db/openpath-repos/classroom-apps.repo.js';
import { getOrganizationBillingStatus } from '../../services/billing.service.js';
import {
  getAccessibleClassroomIds,
  getOrgClassroomIds,
  getOwnClassroomIdsForUser,
} from '../../services/org-classroom-membership.service.js';

const CreateClassroomSchema = z.object({
  name: z.string().min(1).max(100),
  displayName: z.string().min(1).max(255).optional(),
  defaultGroupId: z.string().optional(),
  captivePortalDomains: z.array(z.string()).max(10).optional(),
});

const UpdateClassroomSchema = z.object({
  id: z.string(),
  displayName: z.string().min(1).max(255).optional(),
  defaultGroupId: z.string().nullable().optional(),
  captivePortalDomains: z.array(z.string()).max(10).optional(),
});

// Same names and input as OpenPath's admin-only machine removal procedures, so
// the shared SPA works unchanged. Admin-only (tenantAdminProcedure); each
// service asserts the classroom belongs to the caller's organization.
const MachineRemovalSchema = z.object({
  machineId: z.string().min(1),
  classroomId: z.string().min(1),
});

const ClassroomBulkRemovalSchema = z.object({
  classroomId: z.string().min(1),
});

const ListApprovedAppsSchema = z.object({
  classroomId: z.string().min(1),
});

const ListAppRequestsSchema = z.object({
  classroomId: z.string().min(1).optional(),
  status: z.enum(['pending', 'approved', 'rejected']).optional(),
  scope: z.enum(['own', 'all']).optional(),
});

const ApproveAppRequestSchema = z.object({
  requestId: z.string().min(1),
});

const RejectAppRequestSchema = z.object({
  requestId: z.string().min(1),
  note: z.string().max(500).optional(),
});

const RemoveApprovedAppSchema = z.object({
  approvedAppId: z.string().min(1),
});

// Same names and input as OpenPath's procedures, so the shared SPA works unchanged.
const VmInternetSchema = z.object({
  classroomId: z.string().min(1),
});

const AllowVmInternetSchema = VmInternetSchema.extend({
  duration: z.enum(['class', '1h', '2h', 'end_of_day']),
});

const SetVmInternetDefaultSchema = VmInternetSchema.extend({
  blocked: z.boolean(),
});

const PreviewExclusiveTeacherSchema = z.object({
  classroomId: z.string().min(1),
  teacherId: z.string().min(1),
});

const SetExclusiveTeacherSchema = z.object({
  classroomId: z.string().min(1),
  // Null shares the classroom again.
  teacherId: z.string().min(1).nullable(),
  // Reservations of other teachers that the administrator agreed to delete.
  confirmedReservationIds: z.array(z.string().min(1)).max(1000).default([]),
});

const APP_ERROR_REASONS = {
  NOT_FOUND: 'app_request_not_found',
  BAD_REQUEST: 'invalid_app_request',
  NEVER_APPROVABLE: 'app_never_approvable',
  CONFLICT: 'app_request_conflict',
} as const satisfies Record<ClassroomAppError['code'], Reason>;

function throwClassroomAppError(error: unknown): never {
  if (error instanceof TRPCError) {
    throw error;
  }
  if (error instanceof ClassroomAppError) {
    const code = error.code === 'NEVER_APPROVABLE' ? 'BAD_REQUEST' : error.code;
    throw refusal(code, error.message, APP_ERROR_REASONS[error.code]);
  }
  throw new TRPCError({
    code: 'INTERNAL_SERVER_ERROR',
    message: 'Application operation failed',
  });
}

function resolveApprovedBy(user: { email?: string | null; sub: string }): string {
  const email = (user.email ?? '').trim();
  return email.length > 0 ? email : user.sub;
}

const CreateOperationalExemptionSchema = z
  .object({
    machineId: z.string().min(1),
    classroomId: z.string().min(1),
    durationHours: z.number().int().min(1).max(24).optional(),
    durationMinutes: z
      .number()
      .int()
      .min(5)
      .max(24 * 60)
      .optional(),
    reason: z.string().trim().min(3).max(500),
    groupId: z.string().min(1).nullable().optional(),
  })
  .refine((input) => input.durationHours !== undefined || input.durationMinutes !== undefined, {
    message: 'Either durationHours or durationMinutes is required',
    path: ['durationHours'],
  });

export const classroomsRouter = router({
  list: tenantMemberProcedure.query(async ({ ctx }) => {
    return listTenantClassrooms({
      organizationId: ctx.organizationId,
      userRole: ctx.userRole,
      userId: ctx.user.sub,
    });
  }),

  listFavorites: tenantMemberProcedure.query(async ({ ctx }) => {
    return listFavoriteClassroomsForTenant({
      organizationId: ctx.organizationId,
      userRole: ctx.userRole,
      userId: ctx.user.sub,
    });
  }),

  setFavorite: tenantMemberProcedure
    .input(z.object({ classroomId: z.string().min(1), favorite: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return setFavoriteClassroomForTenant({
        organizationId: ctx.organizationId,
        userRole: ctx.userRole,
        userId: ctx.user.sub,
        classroomId: input.classroomId,
        favorite: input.favorite,
      });
    }),

  getById: tenantMemberProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      await assertClassroomAccess(ctx, input.id);
      return getTenantClassroomById({ classroomId: input.id });
    }),

  listMachines: teacherOrAdminProcedure
    .input(z.object({ classroomId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      return listTenantClassroomMachines({
        organizationId: ctx.organizationId,
        userRole: ctx.userRole,
        userId: ctx.user.sub,
        classroomId: input.classroomId,
      });
    }),

  listExemptions: teacherOrAdminProcedure
    .input(z.object({ classroomId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      await assertClassroomAccess(ctx, input.classroomId);
      return listActiveClassroomExemptions({ classroomId: input.classroomId });
    }),

  createExemption: teacherOrAdminProcedure
    .input(
      z.object({
        machineId: z.string().min(1),
        classroomId: z.string().min(1),
        scheduleId: z.string().uuid(),
        groupId: z.string().min(1).nullable().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return createClassroomExemptionForTenant({ ctx, input });
    }),

  createOperationalExemption: teacherOrAdminProcedure
    .input(CreateOperationalExemptionSchema)
    .mutation(async ({ ctx, input }) => {
      return createOperationalClassroomExemptionForTenant({ ctx, input });
    }),

  deleteExemption: teacherOrAdminProcedure
    .input(z.object({ id: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      await deleteClassroomExemptionForTenant({ ctx, id: input.id });
      return { success: true };
    }),

  setActiveGroup: teacherOrAdminProcedure
    .input(
      z
        .object({
          id: z.string(),
          groupId: z.string().nullable(),
          unrestricted: z.boolean().optional(),
        })
        .refine((input) => !(input.unrestricted === true && input.groupId !== null), {
          message: 'unrestricted cannot be combined with a groupId',
          path: ['unrestricted'],
        })
    )
    .mutation(async ({ ctx, input }) => {
      return setActiveGroupForTenant({
        ctx,
        classroomId: input.id,
        groupId: input.groupId,
        unrestricted: input.unrestricted,
      });
    }),

  deleteMachine: tenantAdminProcedure
    .input(z.object({ id: z.string(), classroomId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await deleteClassroomMachineForTenant({ ctx, input });
      return { success: true };
    }),

  requestMachineDecommission: tenantAdminProcedure
    .input(MachineRemovalSchema)
    .mutation(async ({ ctx, input }) => {
      return requestMachineDecommissionForTenant({ ctx, input });
    }),

  cancelMachineDecommission: tenantAdminProcedure
    .input(MachineRemovalSchema)
    .mutation(async ({ ctx, input }) => {
      await cancelMachineDecommissionForTenant({ ctx, input });
      return { success: true };
    }),

  forgetMachine: tenantAdminProcedure
    .input(MachineRemovalSchema)
    .mutation(async ({ ctx, input }) => {
      await forgetMachineForTenant({ ctx, input });
      return { success: true };
    }),

  requestClassroomMachinesDecommission: tenantAdminProcedure
    .input(ClassroomBulkRemovalSchema)
    .mutation(async ({ ctx, input }) => {
      return requestClassroomMachinesDecommissionForTenant({
        ctx,
        classroomId: input.classroomId,
      });
    }),

  forgetClassroomMachines: tenantAdminProcedure
    .input(ClassroomBulkRemovalSchema)
    .mutation(async ({ ctx, input }) => {
      return forgetClassroomMachinesForTenant({ ctx, classroomId: input.classroomId });
    }),

  listApprovedApps: teacherOrAdminProcedure
    .input(ListApprovedAppsSchema)
    .query(async ({ ctx, input }) => {
      await assertClassroomAccess(ctx, input.classroomId);
      try {
        return await listApprovedAppsForClassroom(input.classroomId);
      } catch (error: unknown) {
        throwClassroomAppError(error);
      }
    }),

  listAppRequests: teacherOrAdminProcedure
    .input(ListAppRequestsSchema)
    .query(async ({ ctx, input }) => {
      let classroomIds: string[];
      if (input.classroomId !== undefined) {
        await assertClassroomAccess(ctx, input.classroomId);
        classroomIds = [input.classroomId];
      } else {
        classroomIds =
          input.scope === 'own'
            ? await getOwnClassroomIdsForUser({
                organizationId: ctx.organizationId,
                userRole: ctx.userRole,
                userId: ctx.user.sub,
              })
            : await getAccessibleClassroomIds({
                organizationId: ctx.organizationId,
                userRole: ctx.userRole,
                userId: ctx.user.sub,
              });
        if (classroomIds.length === 0) {
          return [];
        }
      }
      try {
        return await listAppRequestsForClassrooms({
          classroomIds,
          status: input.status,
        });
      } catch (error: unknown) {
        throwClassroomAppError(error);
      }
    }),

  approveAppRequest: teacherOrAdminProcedure
    .input(ApproveAppRequestSchema)
    .mutation(async ({ ctx, input }) => {
      const classroomId = await getAppRequestClassroomId(input.requestId);
      if (classroomId === null) {
        throw refusal('NOT_FOUND', 'Application request not found', 'app_request_not_found');
      }
      await assertClassroomAccess(ctx, classroomId);
      annotateRequestLog({ 'openpath.request.id': input.requestId });
      try {
        const approved = await approveAppRequestAndNotify(
          input.requestId,
          resolveApprovedBy(ctx.user)
        );
        const rows = await listApprovedAppsForClassroom(approved.classroomId);
        const row = rows.find((entry) => entry.id === approved.approvedAppId);
        if (!row) {
          throw new TRPCError({
            code: 'INTERNAL_SERVER_ERROR',
            message: 'Approved application not found',
          });
        }
        return row;
      } catch (error: unknown) {
        throwClassroomAppError(error);
      }
    }),

  rejectAppRequest: teacherOrAdminProcedure
    .input(RejectAppRequestSchema)
    .mutation(async ({ ctx, input }) => {
      const classroomId = await getAppRequestClassroomId(input.requestId);
      if (classroomId === null) {
        throw refusal('NOT_FOUND', 'Application request not found', 'app_request_not_found');
      }
      await assertClassroomAccess(ctx, classroomId);
      annotateRequestLog({ 'openpath.request.id': input.requestId });
      try {
        await rejectAppRequest(input.requestId, resolveApprovedBy(ctx.user), input.note);
        return { ok: true as const };
      } catch (error: unknown) {
        throwClassroomAppError(error);
      }
    }),

  removeApprovedApp: teacherOrAdminProcedure
    .input(RemoveApprovedAppSchema)
    .mutation(async ({ ctx, input }) => {
      const classroomId = await getApprovedAppClassroomId(input.approvedAppId);
      if (classroomId === null) {
        throw refusal('NOT_FOUND', 'Approved application not found', 'app_request_not_found');
      }
      await assertClassroomAccess(ctx, classroomId);
      try {
        await removeApprovedAppAndNotify(input.approvedAppId);
        return { ok: true as const };
      } catch (error: unknown) {
        throwClassroomAppError(error);
      }
    }),

  previewExclusiveTeacher: tenantAdminProcedure
    .input(PreviewExclusiveTeacherSchema)
    .query(async ({ ctx, input }) => {
      return previewExclusiveTeacherForTenant({ organizationId: ctx.organizationId, ...input });
    }),

  setExclusiveTeacher: tenantAdminProcedure
    .input(SetExclusiveTeacherSchema)
    .mutation(async ({ ctx, input }) => {
      return setExclusiveTeacherForTenant({ organizationId: ctx.organizationId, ...input });
    }),

  getVmInternet: teacherOrAdminProcedure.input(VmInternetSchema).query(async ({ ctx, input }) => {
    return getVmInternetForTenant({
      organizationId: ctx.organizationId,
      userRole: ctx.userRole,
      userId: ctx.user.sub,
      ...input,
    });
  }),

  allowVmInternet: teacherOrAdminProcedure
    .input(AllowVmInternetSchema)
    .mutation(async ({ ctx, input }) => {
      return allowVmInternetForTenant({
        organizationId: ctx.organizationId,
        userRole: ctx.userRole,
        userId: ctx.user.sub,
        ...input,
      });
    }),

  blockVmInternet: teacherOrAdminProcedure
    .input(VmInternetSchema)
    .mutation(async ({ ctx, input }) => {
      return blockVmInternetForTenant({
        organizationId: ctx.organizationId,
        userRole: ctx.userRole,
        userId: ctx.user.sub,
        ...input,
      });
    }),

  setVmInternetDefault: tenantAdminProcedure
    .input(SetVmInternetDefaultSchema)
    .mutation(async ({ ctx, input }) => {
      return setVmInternetDefaultForTenant({ organizationId: ctx.organizationId, ...input });
    }),

  create: teacherOrAdminProcedure.input(CreateClassroomSchema).mutation(async ({ ctx, input }) => {
    const billing = await getOrganizationBillingStatus(ctx.organizationId);
    if (billing.classroomLimit !== null) {
      const classroomIds = await getOrgClassroomIds({ organizationId: ctx.organizationId });
      if (classroomIds.length >= billing.classroomLimit) {
        throw refusal('FORBIDDEN', 'Classroom limit reached', 'classroom_limit_reached');
      }
    }
    return createClassroomForTenant({ ctx, input });
  }),

  update: teacherOrAdminProcedure.input(UpdateClassroomSchema).mutation(async ({ ctx, input }) => {
    return updateClassroomForTenant({ ctx, input });
  }),

  delete: teacherOrAdminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await deleteClassroomForTenant({ ctx, classroomId: input.id });
      return { success: true };
    }),
});
