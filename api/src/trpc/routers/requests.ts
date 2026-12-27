import { z } from 'zod';
import {
  ApprovalDuration,
  ApprovalScope,
  ClearRequestHistoryDTO,
  RequestAccessUndo,
  RevokeAccessMode,
} from '../../openpath/domain.js';
import { router, tenantAdminProcedure, tenantMemberProcedure } from '../trpc.js';

import {
  allowTenantRequest,
  approveTenantRequest,
  clearTenantRequestHistory,
  createTenantRequest,
  deleteTenantRequest,
  getTenantRequestStats,
  listAccessibleRequestGroups,
  listTenantRequests,
  rejectTenantRequest,
  restoreTenantRequestAccess,
  revokeTenantRequestAccess,
  setTenantRequestDuration,
} from '../../services/requests.service.js';
import { refusal } from '../../lib/trpc-errors.js';

export const requestsRouter = router({
  create: tenantMemberProcedure
    .input(
      z.object({
        domain: z.string().trim().min(1),
        groupId: z.string().optional(),
        reason: z.string().optional(),
        requesterEmail: z.string().email().optional(),
        source: z.enum(['manual', 'firefox-extension', 'web']).optional(),
        machineHostname: z.string().max(255).optional(),
        originHost: z.string().max(255).optional(),
        originPage: z.string().max(2048).optional(),
        clientVersion: z.string().max(50).optional(),
        errorType: z.string().max(100).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      if (!input.groupId) {
        throw refusal(
          'BAD_REQUEST',
          'groupId is required for tenant requests',
          'missing_request_fields'
        );
      }

      return createTenantRequest({
        ctx,
        input: {
          domain: input.domain,
          groupId: input.groupId,
          reason: input.reason,
          requesterEmail: input.requesterEmail,
          source: input.source,
          machineHostname: input.machineHostname,
          originHost: input.originHost,
          originPage: input.originPage,
          clientVersion: input.clientVersion,
          errorType: input.errorType,
        },
      });
    }),

  listGroups: tenantMemberProcedure.query(async ({ ctx }) => {
    return listAccessibleRequestGroups(ctx);
  }),

  stats: tenantMemberProcedure.query(async ({ ctx }) => {
    return getTenantRequestStats(ctx);
  }),

  list: tenantMemberProcedure
    .input(
      z.object({
        status: z.enum(['pending', 'approved', 'rejected']).optional(),
        scope: z.enum(['own', 'all']).optional(),
      })
    )
    .query(async ({ ctx, input }) => {
      return listTenantRequests(ctx, input.status, input.scope);
    }),

  approve: tenantMemberProcedure
    .input(
      z.object({
        id: z.string(),
        scope: ApprovalScope.optional(),
        unblock: z.boolean().optional(),
        duration: ApprovalDuration.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return approveTenantRequest(ctx, input.id, {
        scope: input.scope,
        unblock: input.unblock,
        duration: input.duration,
      });
    }),

  reject: tenantMemberProcedure
    .input(z.object({ id: z.string(), reason: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      return rejectTenantRequest(ctx, input.id, input.reason);
    }),

  allow: tenantMemberProcedure
    .input(
      z.object({
        id: z.string(),
        scope: ApprovalScope.optional(),
        unblock: z.boolean().optional(),
        duration: ApprovalDuration.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return allowTenantRequest(ctx, input.id, {
        scope: input.scope,
        unblock: input.unblock,
        duration: input.duration,
      });
    }),

  setDuration: tenantMemberProcedure
    .input(z.object({ id: z.string(), duration: ApprovalDuration }))
    .mutation(async ({ ctx, input }) => {
      return setTenantRequestDuration(ctx, input.id, input.duration);
    }),

  revoke: tenantMemberProcedure
    .input(z.object({ id: z.string(), mode: RevokeAccessMode }))
    .mutation(async ({ ctx, input }) => {
      return revokeTenantRequestAccess(ctx, input.id, input.mode);
    }),

  restore: tenantMemberProcedure
    .input(z.object({ id: z.string(), undo: RequestAccessUndo }))
    .mutation(async ({ ctx, input }) => {
      return restoreTenantRequestAccess(ctx, input.id, input.undo);
    }),

  clearHistory: tenantMemberProcedure
    .input(ClearRequestHistoryDTO)
    .mutation(async ({ ctx, input }) => {
      return clearTenantRequestHistory(ctx, input.ids);
    }),

  delete: tenantAdminProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      return deleteTenantRequest(ctx, input.id);
    }),
});
