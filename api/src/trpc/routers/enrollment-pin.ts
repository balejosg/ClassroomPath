import { z } from 'zod';

import { router, tenantAdminProcedure } from '../trpc.js';
import {
  generateClassroomPathEnrollmentPin,
  getClassroomPathEnrollmentPin,
  revokeClassroomPathEnrollmentPin,
} from '../../services/enrollment-pin-integration.service.js';

const adminProcedure = tenantAdminProcedure;

const classroomPinInput = z.object({
  classroomId: z.string().min(1).max(128),
});

function setNoStoreHeaders(ctx: {
  res: { setHeader?: (name: string, value: string) => void };
}): void {
  if (typeof ctx.res?.setHeader !== 'function') return;
  ctx.res.setHeader('Cache-Control', 'no-store, max-age=0');
  ctx.res.setHeader('Pragma', 'no-cache');
}

export const enrollmentPinRouter = router({
  getActivePin: adminProcedure.input(classroomPinInput).query(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    return getClassroomPathEnrollmentPin({
      organizationId: ctx.organizationId,
      classroomId: input.classroomId,
      token: ctx.token,
      req: ctx.req,
    });
  }),

  generatePin: adminProcedure.input(classroomPinInput).mutation(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    return generateClassroomPathEnrollmentPin({
      organizationId: ctx.organizationId,
      classroomId: input.classroomId,
      token: ctx.token,
      req: ctx.req,
    });
  }),

  revokePin: adminProcedure.input(classroomPinInput).mutation(async ({ ctx, input }) => {
    setNoStoreHeaders(ctx);
    return revokeClassroomPathEnrollmentPin({
      organizationId: ctx.organizationId,
      classroomId: input.classroomId,
      token: ctx.token,
      req: ctx.req,
    });
  }),
});
