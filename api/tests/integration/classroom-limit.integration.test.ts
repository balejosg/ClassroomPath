import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { eq } from 'drizzle-orm';

import { db, schema } from '../../src/db/index.js';
import { getOrCreateMutationOperation } from '../../src/lib/cross-system-mutations.js';
import { retryOrganizationMutationOperation } from '../../src/services/cross-system-reconciliation.service.js';
import {
  assertStatus,
  bearerAuth,
  parseTRPC,
  resetDb,
  trpcMutate,
  trpcQuery,
} from '../test-utils.js';
import { useIntegrationServer } from './harness.js';
import { createTenantScenario } from './scenario-builder.js';

const integration = useIntegrationServer({ resetBeforeStart: true });

function buildScenario() {
  return createTenantScenario({ baseUrl: integration.baseUrl, jwtSecret: TEST_JWT_SECRET });
}

async function setPlan(organizationId: string, classroomLimit: number, productKind = 'annual') {
  await db
    .update(schema.cpOrganizationEntitlements)
    .set({ classroomLimit, productKind })
    .where(eq(schema.cpOrganizationEntitlements.organizationId, organizationId));
}

async function createClassroom(token: string, name: string): Promise<Response> {
  return trpcMutate(
    integration.baseUrl,
    'classrooms.create',
    { name, displayName: name },
    bearerAuth(token)
  );
}

describe('Classrooms per-school limit', { concurrency: 1 }, () => {
  beforeEach(async () => {
    await resetDb();
  });

  test('rejects creating over the plan limit and allows it again after deleting a classroom', async () => {
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'limit-admin',
      organizationName: 'Limit School',
    });
    await setPlan(organization.organizationId, 1);

    const first = await createClassroom(admin.token, 'Only Classroom');
    assertStatus(first, 200);
    const firstData = (await parseTRPC(first)) as { data?: { id?: string } };
    assert.ok(firstData.data?.id);

    const second = await createClassroom(admin.token, 'Second Classroom');
    assertStatus(second, 403);
    const secondError = await parseTRPC(second);
    assert.equal(secondError.code, 'FORBIDDEN');
    assert.equal(secondError.error, 'Classroom limit reached');

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(listResp, 200);
    const list = (await parseTRPC(listResp)) as { data?: unknown[] };
    assert.equal(list.data?.length, 1);

    const deleted = await trpcMutate(
      integration.baseUrl,
      'classrooms.delete',
      { id: firstData.data.id },
      bearerAuth(admin.token)
    );
    assertStatus(deleted, 200);

    const third = await createClassroom(admin.token, 'Third Classroom');
    assertStatus(third, 200);
  });

  test('classrooms from another organization do not count toward the limit', async () => {
    const scenario = buildScenario();
    const { actor: adminA, organization: orgA } = await scenario.createOrgAdmin({
      userId: 'limit-admin-a',
      organizationName: 'School A',
    });
    const { actor: adminB, organization: orgB } = await scenario.createOrgAdmin({
      userId: 'limit-admin-b',
      organizationName: 'School B',
    });
    await setPlan(orgA.organizationId, 1);
    await setPlan(orgB.organizationId, 1);

    assertStatus(await createClassroom(adminB.token, 'School B Classroom'), 200);
    assertStatus(await createClassroom(adminA.token, 'School A First'), 200);
    assertStatus(await createClassroom(adminA.token, 'School A Second'), 403);
  });

  test('a legacy public_campaign plan with 12 still creates the fifth classroom with 4 used', async () => {
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'limit-campaign-admin',
      organizationName: 'Campaign School',
    });
    await setPlan(organization.organizationId, 12, 'public_campaign');

    for (let index = 1; index <= 4; index += 1) {
      assertStatus(await createClassroom(admin.token, `Campaign ${String(index)}`), 200);
    }
    assertStatus(await createClassroom(admin.token, 'Campaign 5'), 200);
  });

  test('retrying an unfinished creation succeeds even when the limit is reached', async () => {
    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'limit-retry-admin',
      organizationName: 'Retry School',
    });
    await setPlan(organization.organizationId, 1);

    assertStatus(await createClassroom(admin.token, 'Existing Classroom'), 200);

    const operation = await getOrCreateMutationOperation({
      operationType: 'classrooms.create_classroom',
      idempotencyKey: `${organization.organizationId}:unfinished-classroom`,
      organizationId: organization.organizationId,
      userId: admin.userId,
      metadata: {
        publicName: 'unfinished-classroom',
        displayName: 'Unfinished Classroom',
        defaultGroupId: null,
      },
    });

    const created = await retryOrganizationMutationOperation({
      organizationId: organization.organizationId,
      operationId: operation.id,
      actedBy: admin.userId,
    });
    assert.ok((created as { id?: string } | null)?.id);

    const links = await db
      .select()
      .from(schema.cpOrganizationClassrooms)
      .where(eq(schema.cpOrganizationClassrooms.organizationId, organization.organizationId));
    assert.equal(links.length, 2);

    const listResp = await trpcQuery(
      integration.baseUrl,
      'classrooms.list',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(listResp, 200);
    const list = (await parseTRPC(listResp)) as {
      data?: Array<{ displayName?: string }>;
    };
    assert.equal(list.data?.length, 2);
    assert.ok(list.data?.some((classroom) => classroom.displayName === 'Unfinished Classroom'));
  });
});
