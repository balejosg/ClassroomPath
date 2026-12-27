import { annotateRequestLog, currentRequestLog, readReason } from '../openpath/request-log.js';
import { getTRPCErrorFromUnknown, initTRPC } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import type { Context } from './context.js';
import { hasExpiredRoleForUser } from '../db/openpath-repos/roles.repo.js';
import { getSingleMembershipOrThrow } from '../lib/tenant-memberships.js';
import { getRequestId } from '../lib/request-id.js';
import { annotateStaffUser, errorOrigin, logger } from '../lib/logger.js';
import { refusal } from '../lib/trpc-errors.js';
import { assertOrganizationEntitled } from '../services/billing.service.js';
import {
  requireOrgAdminTenantProcedureContext,
  requireTeacherOrAdminTenantProcedureContext,
  requireTenantProcedureContext,
} from './tenant-procedure-helpers.js';

export interface TrpcMeta {
  tenantScoped?: boolean;
}

const t = initTRPC
  .context<Context>()
  .meta<TrpcMeta>()
  .create({
    errorFormatter({ shape, ctx }) {
      return {
        ...shape,
        data: {
          ...shape.data,
          requestId: ctx ? getRequestId(ctx.req) : undefined,
        },
      };
    },
  });

// So that `logTrpcError` records only what failed before reaching a procedure.
const recordedErrors = new WeakSet<Error>();

// Every exported procedure derives from this one.
const recordedProcedure = t.procedure.use(async ({ path, next }) => {
  const finish = currentRequestLog()?.startTrpcCall(path);
  const result = await next();
  if (result.ok) {
    finish?.('OK');
  } else {
    recordedErrors.add(result.error);
    finish?.(result.error.code, readReason(result.error));
  }
  return result;
});

export const router = t.router;
export const publicProcedure = recordedProcedure;

export const protectedProcedure = recordedProcedure.use(async ({ ctx, next }) => {
  if (!ctx.user) {
    if (ctx.authFailure) {
      // OpenPath checks the session: it said no, or it did not answer.
      throw refusal(
        ctx.authFailure.code,
        ctx.authFailure.message,
        ctx.authFailure.code === 'UNAUTHORIZED' ? 'upstream_refused' : 'upstream_unavailable'
      );
    }

    throw refusal('UNAUTHORIZED', 'Not authenticated', 'not_signed_in');
  }
  return next({ ctx: { ...ctx, user: ctx.user } });
});

export const adminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  const roles = ctx.user.roles?.map((r) => r.role) || [];
  if (!roles.includes('admin')) {
    throw refusal('FORBIDDEN', 'Admin access required', 'role_not_allowed');
  }
  if (await hasExpiredRoleForUser(ctx.user.sub)) {
    throw refusal('FORBIDDEN', 'Role has expired', 'role_expired');
  }
  return next({ ctx });
});

export const tenantProcedure = protectedProcedure
  .meta({ tenantScoped: true })
  .use(async ({ ctx, next }) => {
    const membership = await getSingleMembershipOrThrow(ctx.user.sub);

    if (!membership) {
      throw refusal('FORBIDDEN', 'No organization membership found', 'no_organization_membership');
    }

    if (await hasExpiredRoleForUser(ctx.user.sub)) {
      throw refusal('FORBIDDEN', 'Role has expired', 'role_expired');
    }

    await assertOrganizationEntitled(membership.organizationId);
    annotateStaffUser(ctx.user.sub, [membership.role]);

    return next({
      ctx: {
        ...ctx,
        organizationId: membership.organizationId,
        userRole: membership.role,
      },
    });
  });

export const tenantMemberProcedure = tenantProcedure.use(async ({ ctx, next }) => {
  return next({ ctx: requireTenantProcedureContext(ctx) });
});

export const teacherOrAdminProcedure = tenantProcedure.use(async ({ ctx, next }) => {
  return next({ ctx: requireTeacherOrAdminTenantProcedureContext(ctx) });
});

export function createTenantAdminProcedure(message = 'Admin access required') {
  return tenantProcedure.use(async ({ ctx, next }) => {
    return next({
      ctx: requireOrgAdminTenantProcedureContext(ctx, message),
    });
  });
}

export const tenantAdminProcedure = createTenantAdminProcedure();

/** For the adapter's `onError`: a refusal with a reason is told by the request line alone. */
export function logTrpcError(params: {
  path?: string;
  ctx?: Context;
  error: Error;
  /** The router's procedures, to tell a real name from one the caller made up. */
  procedures?: object;
}): void {
  const { path, procedures } = params;
  const error = getTRPCErrorFromUnknown(params.error);

  if (!recordedErrors.has(error)) {
    const known = path !== undefined && procedures !== undefined && Object.hasOwn(procedures, path);
    currentRequestLog()?.startTrpcCall(known ? path : 'unknown')(error.code, readReason(error));
  }

  const meta = {
    requestId: params.ctx ? getRequestId(params.ctx.req) : undefined,
    path,
    code: error.code,
    error: error.message,
  };

  if (getHTTPStatusCodeFromError(error) < 500) {
    // Without a reason, only the error text says what was wrong.
    if (readReason(error) === undefined && error.code !== 'UNAUTHORIZED') {
      logger.warn('tRPC request failed', meta);
    }
    return;
  }

  const stack = (error.cause instanceof Error ? error.cause.stack : undefined) ?? error.stack;
  const origin = errorOrigin(error);
  annotateRequestLog(origin);
  logger.error('tRPC request failed', { ...meta, ...origin, stack });
}
