import { z } from 'zod';

import { protectedProcedure, router } from '../trpc.js';
import { assertPlatformAdmin } from '../../services/billing/billing-utils.js';
import {
  deleteOrganization,
  previewOrganizationDeletion,
} from '../../services/privacy/organization-deletion.service.js';
import { exportOrganization } from '../../services/privacy/organization-export.service.js';
import { searchOrganizations } from '../../services/privacy/organization-search.service.js';

const platformAdminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
  assertPlatformAdmin(ctx.user);
  return next({ ctx });
});

const SearchOrganizationsSchema = z.object({
  query: z.string().trim().min(2).max(255),
});

const OrganizationIdSchema = z.object({
  organizationId: z.string().min(1).max(50),
});

const DeleteOrganizationSchema = OrganizationIdSchema.extend({
  confirmationName: z.string().min(1).max(255),
});

export const platformRouter = router({
  searchOrganizations: platformAdminProcedure
    .input(SearchOrganizationsSchema)
    .query(async ({ input }) => searchOrganizations({ query: input.query })),

  previewOrganizationDeletion: platformAdminProcedure
    .input(OrganizationIdSchema)
    .query(async ({ input }) => previewOrganizationDeletion(input.organizationId)),

  exportOrganization: platformAdminProcedure
    .input(OrganizationIdSchema)
    .mutation(async ({ ctx, input }) =>
      exportOrganization({
        organizationId: input.organizationId,
        actedBy: ctx.user.sub,
      })
    ),

  deleteOrganization: platformAdminProcedure
    .input(DeleteOrganizationSchema)
    .mutation(async ({ ctx, input }) =>
      deleteOrganization({
        organizationId: input.organizationId,
        confirmationName: input.confirmationName,
        actedBy: ctx.user.sub,
      })
    ),
});
