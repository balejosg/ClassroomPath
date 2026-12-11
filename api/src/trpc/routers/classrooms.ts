import { z } from 'zod';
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
import { assertOrgClassroomAccess } from '../../lib/tenant-access.js';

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

const CreateOperationalExemptionSchema = z.object({
  machineId: z.string().min(1),
  classroomId: z.string().min(1),
  durationHours: z.number().int().min(1).max(24),
  reason: z.string().trim().min(3).max(500),
  groupId: z.string().min(1).nullable().optional(),
});

export const classroomsRouter = router({
  list: tenantMemberProcedure.query(async ({ ctx }) => {
    return listTenantClassrooms({ organizationId: ctx.organizationId });
  }),

  listFavorites: tenantMemberProcedure.query(async ({ ctx }) => {
    return listFavoriteClassroomsForTenant({
      organizationId: ctx.organizationId,
      userId: ctx.user.sub,
    });
  }),

  setFavorite: tenantMemberProcedure
    .input(z.object({ classroomId: z.string().min(1), favorite: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      return setFavoriteClassroomForTenant({
        organizationId: ctx.organizationId,
        userId: ctx.user.sub,
        classroomId: input.classroomId,
        favorite: input.favorite,
      });
    }),

  getById: tenantMemberProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      await assertOrgClassroomAccess(ctx.organizationId, input.id);
      return getTenantClassroomById({ classroomId: input.id });
    }),

  listMachines: teacherOrAdminProcedure
    .input(z.object({ classroomId: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      return listTenantClassroomMachines({
        organizationId: ctx.organizationId,
        classroomId: input.classroomId,
      });
    }),

  listExemptions: teacherOrAdminProcedure
    .input(z.object({ classroomId: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      await assertOrgClassroomAccess(ctx.organizationId, input.classroomId);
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

  create: teacherOrAdminProcedure.input(CreateClassroomSchema).mutation(async ({ ctx, input }) => {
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
