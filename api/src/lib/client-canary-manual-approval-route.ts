/**
 * Express route handlers for the internal client-canary automation endpoints.
 *
 * Exposes three handlers: clientCanaryManualBillingApprovalHandler (approves a
 * pending manual billing request identified by the [client-canary] marker in
 * its organizationName or note), clientCanaryGroupDiagnosticsHandler
 * (returns group state, whitelist rules, and per-host expected-host analysis
 * for a given OpenPath group), and clientCanaryCleanupHandler (deletes the
 * data of a canary-scoped organization and/or synthetic user). All handlers
 * are mounted under /cp/internal/client-canary/ in
 * api/src/lib/gateway/application-routes.ts.
 *
 * Non-obvious constraint: authentication reads the configured token exclusively
 * via config.clientCanaryAdminToken -- reading the admin-token environment
 * variable directly is intentionally avoided (and asserted against in this
 * module's test, which scans this file as raw text) so that the module
 * respects the singleton config.
 */
import { timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { eq } from 'drizzle-orm';

import { db, schema } from '../db/index.js';
import { getGroupById } from '../db/openpath-repos/groups.repo.js';
import { getRecentRequestsForGroup } from '../db/openpath-repos/requests.repo.js';
import { getRecentRulesForGroup } from '../db/openpath-repos/whitelist-rules.repo.js';
import { approveManualBillingRequest } from '../services/billing.service.js';
import {
  cleanupClientCanaryData,
  ClientCanaryCleanupScopeError,
} from '../services/client-canary-cleanup.service.js';
import { config } from '../config.js';

const GROUP_DIAGNOSTICS_LIMIT = 200;

const CANARY_MARKER = '[client-canary]';

function trimToNull(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function firstString(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function extractPresentedToken(
  authorization: string | undefined,
  headerToken: unknown
): string | null {
  const bearerPrefix = 'Bearer ';
  if (authorization?.startsWith(bearerPrefix)) {
    return trimToNull(authorization.slice(bearerPrefix.length));
  }

  return typeof headerToken === 'string' ? trimToNull(headerToken) : null;
}

function tokenMatches(expected: string, presented: string | null): boolean {
  if (!presented) {
    return false;
  }

  const expectedBuffer = Buffer.from(expected);
  const presentedBuffer = Buffer.from(presented);
  return (
    expectedBuffer.length === presentedBuffer.length &&
    timingSafeEqual(expectedBuffer, presentedBuffer)
  );
}

function isCanaryRequest(request: { organizationName: string; note: string | null }): boolean {
  return (
    request.organizationName.includes(CANARY_MARKER) || (request.note ?? '').includes(CANARY_MARKER)
  );
}

function extractExpectedHosts(hostQuery: unknown): string[] {
  const rawValues = Array.isArray(hostQuery) ? hostQuery : [hostQuery];
  return [
    ...new Set(
      rawValues
        .flatMap((value) => (typeof value === 'string' ? value.split(',') : []))
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
    ),
  ].slice(0, 20);
}

function serializeTimestamp(value: Date | string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  return value instanceof Date ? value.toISOString() : String(value);
}

function expectedHostState(
  expectedHosts: string[],
  rows: {
    rules: { value: string; type: string }[];
    requests: { domain: string; status: string | null; createdAt: Date | string | null }[];
  }
) {
  return Object.fromEntries(
    expectedHosts.map((host) => {
      const normalizedHost = host.toLowerCase();
      const matchingRules = rows.rules.filter(
        (rule) => rule.type === 'whitelist' && rule.value.toLowerCase() === normalizedHost
      );
      const matchingRequests = rows.requests.filter(
        (request) => request.domain.toLowerCase() === normalizedHost
      );

      return [
        host,
        {
          whitelistRulePresent: matchingRules.length > 0,
          requestCount: matchingRequests.length,
          requestStatuses: matchingRequests.map((request) => ({
            status: request.status,
            createdAt: serializeTimestamp(request.createdAt),
          })),
        },
      ];
    })
  );
}

export const clientCanaryManualBillingApprovalHandler: RequestHandler = async (req, res, next) => {
  try {
    const configuredToken = config.clientCanaryAdminToken;
    const presentedToken = extractPresentedToken(
      req.get('authorization'),
      req.get('x-classroompath-canary-token')
    );

    if (!configuredToken || !tokenMatches(configuredToken, presentedToken)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }

    const requestId = trimToNull(firstString(req.params.requestId));
    if (!requestId) {
      res.status(400).json({ error: 'request_id_required' });
      return;
    }

    const [request] = await db
      .select({
        id: schema.cpBillingManualRequests.id,
        organizationName: schema.cpBillingManualRequests.organizationName,
        note: schema.cpBillingManualRequests.note,
        status: schema.cpBillingManualRequests.status,
      })
      .from(schema.cpBillingManualRequests)
      .where(eq(schema.cpBillingManualRequests.id, requestId))
      .limit(1);

    if (!request) {
      res.status(404).json({ error: 'manual_request_not_found' });
      return;
    }

    if (request.status !== 'pending') {
      res.status(409).json({ error: 'manual_request_not_pending' });
      return;
    }

    if (!isCanaryRequest(request)) {
      res.status(403).json({ error: 'manual_request_not_canary_scoped' });
      return;
    }

    const result = await approveManualBillingRequest({
      requestId,
      reviewedBy: 'system:client-canary',
      resolutionNote: 'Automated production client canary manual billing approval',
    });

    res.json({
      status: 'approved',
      organizationId: result.organizationId,
    });
  } catch (error) {
    next(error);
  }
};

export const clientCanaryGroupDiagnosticsHandler: RequestHandler = async (req, res, next) => {
  try {
    const configuredToken = config.clientCanaryAdminToken;
    const presentedToken = extractPresentedToken(
      req.get('authorization'),
      req.get('x-classroompath-canary-token')
    );

    if (!configuredToken || !tokenMatches(configuredToken, presentedToken)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }

    const groupId = trimToNull(firstString(req.params.groupId));
    if (!groupId) {
      res.status(400).json({ error: 'group_id_required' });
      return;
    }

    const expectedHosts = extractExpectedHosts(req.query.host);
    const groupRow = await getGroupById(groupId);

    if (!groupRow) {
      res.status(404).json({ error: 'group_not_found' });
      return;
    }

    const group = {
      id: groupRow.id,
      name: groupRow.name,
      displayName: groupRow.displayName,
      enabled: groupRow.enabled,
    };

    const [ruleRows, requestRows] = await Promise.all([
      getRecentRulesForGroup(groupId, GROUP_DIAGNOSTICS_LIMIT),
      getRecentRequestsForGroup(groupId, GROUP_DIAGNOSTICS_LIMIT),
    ]);

    const rules = ruleRows.map((rule) => ({
      ...rule,
      createdAt: serializeTimestamp(rule.createdAt),
    }));
    const groupRequests = requestRows.map((request) => ({
      ...request,
      createdAt: serializeTimestamp(request.createdAt),
      updatedAt: serializeTimestamp(request.updatedAt),
      resolvedAt: serializeTimestamp(request.resolvedAt),
    }));

    res.json({
      status: 'ok',
      groupId,
      collectedAt: new Date().toISOString(),
      expectedHosts,
      group,
      rules,
      requests: groupRequests,
      expectedHostState: expectedHostState(expectedHosts, {
        rules: ruleRows,
        requests: requestRows,
      }),
    });
  } catch (error) {
    next(error);
  }
};

export const clientCanaryCleanupHandler: RequestHandler = async (req, res, next) => {
  try {
    const configuredToken = config.clientCanaryAdminToken;
    const presentedToken = extractPresentedToken(
      req.get('authorization'),
      req.get('x-classroompath-canary-token')
    );

    if (!configuredToken || !tokenMatches(configuredToken, presentedToken)) {
      res.status(403).json({ error: 'forbidden' });
      return;
    }

    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const organizationId =
      typeof body.organizationId === 'string' ? trimToNull(body.organizationId) : null;
    const email = typeof body.email === 'string' ? trimToNull(body.email) : null;

    if (!organizationId && !email) {
      res.status(400).json({ error: 'cleanup_target_required' });
      return;
    }

    try {
      const result = await cleanupClientCanaryData({ organizationId, email });
      res.json(result);
    } catch (error) {
      if (error instanceof ClientCanaryCleanupScopeError) {
        res.status(403).json({ error: 'cleanup_target_not_canary_scoped' });
        return;
      }
      throw error;
    }
  } catch (error) {
    next(error);
  }
};
