import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';

import { hasPendingRequestWithSameAudience } from '../db/openpath-repos/classroom-exclusive-access.repo.js';
import { insertRequest, listPendingRequestsByDomain } from '../db/openpath-repos/requests.repo.js';
import { logger } from '../lib/logger.js';
import { normalizeRequestHost } from '../openpath/domain.js';
import type { TenantProcedureContext } from '../trpc/tenant-procedure-helpers.js';
import {
  annotateRequest,
  assertCanManageGroup,
  assertGroupBelongsToTenant,
  presentTenantRequest,
} from './request-shared.service.js';
import { notifyTenantTeachersOfNewRequest } from './push.service.js';
import { refusal } from '../lib/trpc-errors.js';

export async function createTenantRequest(params: {
  ctx: TenantProcedureContext;
  input: {
    domain: string;
    groupId: string;
    reason?: string;
    requesterEmail?: string;
    source?: 'manual' | 'firefox-extension' | 'web';
    machineHostname?: string;
    originHost?: string;
    originPage?: string;
    clientVersion?: string;
    errorType?: string;
  };
}) {
  await assertGroupBelongsToTenant(params.ctx, params.input.groupId);
  await assertCanManageGroup(params.ctx, params.input.groupId);
  const normalizedDomain = normalizeRequestHost(params.input.domain);

  if (!normalizedDomain) {
    throw refusal('BAD_REQUEST', 'Invalid domain', 'invalid_domain');
  }

  const pending = await listPendingRequestsByDomain(normalizedDomain, params.input.groupId);

  // A request from an exclusive classroom must not swallow the same one from a
  // shared classroom: other teachers would never see it.
  if (await hasPendingRequestWithSameAudience(pending, params.input.machineHostname)) {
    throw refusal('CONFLICT', 'Pending request exists for this domain', 'request_already_pending');
  }

  const created = await insertRequest({
    id: `req_${nanoid(8)}`,
    domain: normalizedDomain.toLowerCase(),
    reason: params.input.reason ?? 'No reason provided',
    requesterEmail:
      params.input.requesterEmail ?? params.ctx.user.email ?? 'anonymous@tenant.local',
    groupId: params.input.groupId,
    status: 'pending',
    source: params.input.source ?? 'manual',
    machineHostname: params.input.machineHostname ?? null,
    originHost: params.input.originHost ?? null,
    originPage: params.input.originPage ?? null,
    clientVersion: params.input.clientVersion ?? null,
    errorType: params.input.errorType ?? null,
  });

  if (!created) {
    throw new TRPCError({
      code: 'INTERNAL_SERVER_ERROR',
      message: 'Failed to create request',
    });
  }

  annotateRequest(created);

  void notifyTenantTeachersOfNewRequest(created).catch((error) => {
    // Push delivery is best-effort and must not block request creation.
    logger.warn('Failed to notify teachers of new domain request', {
      requestId: created.id,
      error: error instanceof Error ? error.message : String(error),
    });
  });

  return presentTenantRequest(created);
}
