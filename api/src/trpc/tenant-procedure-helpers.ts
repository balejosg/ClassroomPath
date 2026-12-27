import type { Context } from './context.js';
import { requireTeacherOrAdmin } from '../lib/tenant-access.js';
import { refusal } from '../lib/trpc-errors.js';

type AuthenticatedProcedureContext = Context & {
  user: NonNullable<Context['user']>;
};

export type TenantProcedureContext = AuthenticatedProcedureContext & {
  organizationId: string;
  userRole: string;
};

export type TeacherOrAdminTenantProcedureContext = TenantProcedureContext & {
  userRole: 'admin' | 'teacher';
};

export type AdminTenantProcedureContext = TenantProcedureContext & {
  userRole: 'admin';
};

export function assertTenantProcedureContext(ctx: Context): asserts ctx is TenantProcedureContext {
  if (!ctx.user) {
    throw refusal('UNAUTHORIZED', 'Not authenticated', 'not_signed_in');
  }

  if (!ctx.organizationId || !ctx.userRole) {
    throw refusal('FORBIDDEN', 'Missing tenant context', 'no_organization_membership');
  }
}

export function requireTenantProcedureContext(ctx: Context): TenantProcedureContext {
  assertTenantProcedureContext(ctx);
  return ctx;
}

export function assertTeacherOrAdminTenantProcedureContext(
  ctx: Context
): asserts ctx is TeacherOrAdminTenantProcedureContext {
  assertTenantProcedureContext(ctx);
  requireTeacherOrAdmin(ctx);
}

export function requireTeacherOrAdminTenantProcedureContext(
  ctx: Context
): TeacherOrAdminTenantProcedureContext {
  assertTeacherOrAdminTenantProcedureContext(ctx);
  return ctx;
}

export function assertOrgAdminTenantProcedureContext(
  ctx: Context,
  message = 'Admin access required'
): asserts ctx is AdminTenantProcedureContext {
  assertTenantProcedureContext(ctx);

  if (ctx.userRole !== 'admin') {
    throw refusal('FORBIDDEN', message, 'role_not_allowed');
  }
}

export function requireOrgAdminTenantProcedureContext(
  ctx: Context,
  message = 'Admin access required'
): AdminTenantProcedureContext {
  assertOrgAdminTenantProcedureContext(ctx, message);
  return ctx;
}
