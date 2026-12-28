/**
 * ClassroomPath groups integration tests (/cp/trpc/groups.*)
 */

import { TEST_JWT_SECRET } from '../helpers/test-env.js';

import { test, describe } from 'node:test';
import assert from 'node:assert';

import {
  trpcQuery,
  trpcMutate,
  parseTRPC,
  bearerAuth,
  assertStatus,
  resetDb,
  uniqueEmail,
} from '../test-utils.js';
import { useIntegrationServer } from './harness.js';
import { createTenantScenario } from './scenario-builder.js';
import { db } from '../../src/db/index.js';
import * as cpSchema from '../../src/db/schema.js';
import { openpathDb, openpathSchema } from '../../src/db/openpath.js';
import { and, eq, inArray } from 'drizzle-orm';

const integration = useIntegrationServer({ resetBeforeStart: true });

function buildScenario() {
  return createTenantScenario({ baseUrl: integration.baseUrl, jwtSecret: TEST_JWT_SECRET });
}

describe('ClassroomPath groups integration (/cp/trpc)', async () => {
  test('groups.create returns CONFLICT when name/slug already exists', async () => {
    await resetDb();

    const scenario = buildScenario();

    const { actor: admin } = await scenario.createOrgAdmin({
      userId: 'groups-admin',
      organizationName: 'Groups Test Org',
    });

    await scenario.createGroup({ token: admin.token, name: 'dup-group', displayName: 'Dup Group' });

    const dupResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'dup-group', displayName: 'Dup Group 2' },
      bearerAuth(admin.token)
    );
    assertStatus(dupResp, 409);
    const { code, error } = await parseTRPC(dupResp);
    assert.strictEqual(code, 'CONFLICT');
    assert.ok((error ?? '').toLowerCase().includes('ya existe'));
  });

  test('groups.create recreates a deleted group with the same name and a fresh internal id', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'groups-recreate-admin',
      organizationName: 'Groups Recreate Org',
    });

    const firstResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'reusable-group', displayName: 'Reusable Group' },
      bearerAuth(admin.token)
    );
    assertStatus(firstResp, 200);
    const { data: firstGroup } = (await parseTRPC(firstResp)) as { data: any };

    const addRuleResp = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: firstGroup.id, type: 'whitelist', value: 'old-rule.example' },
      bearerAuth(admin.token)
    );
    assertStatus(addRuleResp, 200);

    const deleteResp = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: firstGroup.id },
      bearerAuth(admin.token)
    );
    assertStatus(deleteResp, 200);

    const secondResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'reusable-group', displayName: 'Reusable Group' },
      bearerAuth(admin.token)
    );
    assertStatus(secondResp, 200);
    const { data: secondGroup } = (await parseTRPC(secondResp)) as { data: any };

    assert.ok(secondGroup?.id);
    assert.notStrictEqual(String(secondGroup.id), String(firstGroup.id));
    assert.strictEqual(String(secondGroup.name), 'reusable-group');

    const listResp = await trpcQuery(
      integration.baseUrl,
      'groups.list',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(listResp, 200);
    const { data: groups } = (await parseTRPC(listResp)) as { data: any[] };
    const matching = groups.filter((group) => group.name === 'reusable-group');
    assert.strictEqual(matching.length, 1);
    assert.strictEqual(String(matching[0]?.id), String(secondGroup.id));

    const rulesResp = await trpcQuery(
      integration.baseUrl,
      'groups.listRules',
      { groupId: secondGroup.id },
      bearerAuth(admin.token)
    );
    assertStatus(rulesResp, 200);
    const { data: rules } = (await parseTRPC(rulesResp)) as { data: any[] };
    assert.strictEqual(rules.length, 0);

    const links = await db
      .select()
      .from(cpSchema.cpOrganizationGroups)
      .where(
        and(
          eq(cpSchema.cpOrganizationGroups.organizationId, organization.organizationId),
          eq(cpSchema.cpOrganizationGroups.publicName, 'reusable-group')
        )
      );
    assert.strictEqual(links.length, 1);
    assert.strictEqual(String(links[0]?.groupId), String(secondGroup.id));
  });

  test('groups.create CONFLICT on a duplicate leaves the existing group and operation row untouched', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'groups-duplicate-admin',
      organizationName: 'Groups Duplicate Org',
    });

    const createResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'untouched-group', displayName: 'Untouched Group' },
      bearerAuth(admin.token)
    );
    assertStatus(createResp, 200);
    const { data: created } = (await parseTRPC(createResp)) as { data: any };

    const [groupBefore] = await openpathDb
      .select()
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, String(created.id)));
    const [linkBefore] = await db
      .select()
      .from(cpSchema.cpOrganizationGroups)
      .where(eq(cpSchema.cpOrganizationGroups.groupId, String(created.id)));
    const [operationBefore] = await db
      .select()
      .from(cpSchema.cpMutationOperations)
      .where(
        and(
          eq(cpSchema.cpMutationOperations.operationType, 'groups.create_group'),
          eq(
            cpSchema.cpMutationOperations.idempotencyKey,
            `${organization.organizationId}:untouched-group`
          )
        )
      );

    const duplicateResp = await trpcMutate(
      integration.baseUrl,
      'groups.create',
      { name: 'untouched-group', displayName: 'Untouched Group Copy' },
      bearerAuth(admin.token)
    );
    assertStatus(duplicateResp, 409);
    assert.strictEqual((await parseTRPC(duplicateResp)).code, 'CONFLICT');

    const [groupAfter] = await openpathDb
      .select()
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, String(created.id)));
    const [linkAfter] = await db
      .select()
      .from(cpSchema.cpOrganizationGroups)
      .where(eq(cpSchema.cpOrganizationGroups.groupId, String(created.id)));
    const [operationAfter] = await db
      .select()
      .from(cpSchema.cpMutationOperations)
      .where(
        and(
          eq(cpSchema.cpMutationOperations.operationType, 'groups.create_group'),
          eq(
            cpSchema.cpMutationOperations.idempotencyKey,
            `${organization.organizationId}:untouched-group`
          )
        )
      );

    assert.deepStrictEqual(groupAfter, groupBefore);
    assert.deepStrictEqual(linkAfter, linkBefore);
    assert.deepStrictEqual(operationAfter, operationBefore);
  });

  test('groups.create transfers deletion ownership when another teacher reuses a deleted name', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'groups-owner-admin',
      organizationName: 'Groups Owner Org',
    });
    const firstTeacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'groups-owner-first-teacher',
    });
    const secondTeacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'groups-owner-second-teacher',
    });

    const createGroupAs = async (token: string): Promise<string> => {
      const response = await trpcMutate(
        integration.baseUrl,
        'groups.create',
        { name: 'owner-reuse-group', displayName: 'Owner Reuse Group' },
        bearerAuth(token)
      );
      assertStatus(response, 200);
      const { data } = (await parseTRPC(response)) as { data: any };
      return String(data.id);
    };

    const firstGroupId = await createGroupAs(firstTeacher.token);
    const deleteFirst = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: firstGroupId },
      bearerAuth(firstTeacher.token)
    );
    assertStatus(deleteFirst, 200);

    const secondGroupId = await createGroupAs(secondTeacher.token);
    assert.notStrictEqual(secondGroupId, firstGroupId);

    const firstTeacherDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: secondGroupId },
      bearerAuth(firstTeacher.token)
    );
    assertStatus(firstTeacherDelete, 403);

    const [operation] = await db
      .select()
      .from(cpSchema.cpMutationOperations)
      .where(
        and(
          eq(cpSchema.cpMutationOperations.operationType, 'groups.create_group'),
          eq(
            cpSchema.cpMutationOperations.idempotencyKey,
            `${organization.organizationId}:owner-reuse-group`
          )
        )
      );
    assert.strictEqual(operation?.userId, secondTeacher.userId);

    const secondTeacherDelete = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: secondGroupId },
      bearerAuth(secondTeacher.token)
    );
    assertStatus(secondTeacherDelete, 200);
  });

  test('groups.create allows the same public slug in different organizations and keeps upstream names isolated', async () => {
    await resetDb();

    const scenario = buildScenario();

    const { actor: adminA, organization: orgA } = await scenario.createOrgAdmin({
      userId: 'groups-admin-a',
      organizationName: 'Groups Test Org A',
    });
    const { actor: adminB, organization: orgB } = await scenario.createOrgAdmin({
      userId: 'groups-admin-b',
      organizationName: 'Groups Test Org B',
    });

    const groupA = await scenario.createGroup({
      token: adminA.token,
      name: 'shared-public-slug',
      displayName: 'Shared Public Slug A',
    });
    const groupB = await scenario.createGroup({
      token: adminB.token,
      name: 'shared-public-slug',
      displayName: 'Shared Public Slug B',
    });

    assert.notStrictEqual(groupA.id, groupB.id);
    assert.strictEqual(groupA.name, 'shared-public-slug');
    assert.strictEqual(groupB.name, 'shared-public-slug');

    const orgLinks = await db
      .select({
        organizationId: cpSchema.cpOrganizationGroups.organizationId,
        publicName: cpSchema.cpOrganizationGroups.publicName,
      })
      .from(cpSchema.cpOrganizationGroups)
      .where(eq(cpSchema.cpOrganizationGroups.publicName, 'shared-public-slug'));

    assert.deepStrictEqual(
      orgLinks.map((row) => row.organizationId).sort(),
      [orgA.organizationId, orgB.organizationId].sort()
    );

    const upstreamGroups = await openpathDb
      .select({
        id: openpathSchema.whitelistGroups.id,
        name: openpathSchema.whitelistGroups.name,
      })
      .from(openpathSchema.whitelistGroups)
      .where(inArray(openpathSchema.whitelistGroups.id, [groupA.id, groupB.id]));

    assert.strictEqual(upstreamGroups.length, 2);
    assert.notStrictEqual(upstreamGroups[0].name, upstreamGroups[1].name);
    assert.ok(upstreamGroups.every((group) => group.name.startsWith('cpg-')));
  });

  test('groups.create allows the same public slug in different organizations', async () => {
    await resetDb();

    const scenario = buildScenario();

    const { actor: adminA } = await scenario.createOrgAdmin({
      userId: 'groups-admin-a',
      organizationName: 'Groups Test Org A',
    });
    const { actor: adminB } = await scenario.createOrgAdmin({
      userId: 'groups-admin-b',
      organizationName: 'Groups Test Org B',
    });

    const groupA = await scenario.createGroup({
      token: adminA.token,
      name: 'shared-slug',
      displayName: 'Shared Slug A',
    });
    const groupB = await scenario.createGroup({
      token: adminB.token,
      name: 'shared-slug',
      displayName: 'Shared Slug B',
    });

    assert.strictEqual(groupA.name, 'shared-slug');
    assert.strictEqual(groupB.name, 'shared-slug');
    assert.notStrictEqual(groupA.id, groupB.id);

    const storedGroups = await openpathDb
      .select({
        id: openpathSchema.whitelistGroups.id,
        name: openpathSchema.whitelistGroups.name,
      })
      .from(openpathSchema.whitelistGroups)
      .where(inArray(openpathSchema.whitelistGroups.id, [groupA.id, groupB.id]));

    assert.strictEqual(storedGroups.length, 2);
    const byId = new Map(storedGroups.map((group) => [group.id, group.name]));
    assert.notStrictEqual(byId.get(groupA.id), byId.get(groupB.id));
    assert.notStrictEqual(byId.get(groupA.id), 'shared-slug');
    assert.notStrictEqual(byId.get(groupB.id), 'shared-slug');

    const lookupA = await trpcQuery(
      integration.baseUrl,
      'groups.getByName',
      { name: 'shared-slug' },
      bearerAuth(adminA.token)
    );
    assertStatus(lookupA, 200);
    const { data: dataA } = (await parseTRPC(lookupA)) as { data: any };
    assert.strictEqual(dataA?.id, groupA.id);
    assert.strictEqual(dataA?.name, 'shared-slug');

    const lookupB = await trpcQuery(
      integration.baseUrl,
      'groups.getByName',
      { name: 'shared-slug' },
      bearerAuth(adminB.token)
    );
    assertStatus(lookupB, 200);
    const { data: dataB } = (await parseTRPC(lookupB)) as { data: any };
    assert.strictEqual(dataB?.id, groupB.id);
    assert.strictEqual(dataB?.name, 'shared-slug');
  });

  test('groups.clone blocks inactive sources and exercises rules + templates flows', async () => {
    await resetDb();

    const scenario = buildScenario();

    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'groups-admin-2',
      organizationName: 'Groups Test Org',
    });
    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'groups-teacher',
    });

    // Admin creates a group and makes it instance_public so teachers can view/clone it.
    const source = await scenario.createGroup({
      token: admin.token,
      name: 'library-source-group',
      displayName: 'Library Source Group',
    });

    const [sourceRow] = await openpathDb
      .select({ ownerUserId: openpathSchema.whitelistGroups.ownerUserId })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, source.id));
    assert.strictEqual(sourceRow?.ownerUserId, admin.userId);

    await scenario.updateGroup({
      token: admin.token,
      id: source.id,
      visibility: 'instance_public',
    });

    // Add a rule (and trigger duplicate createOrGet branch).
    const createRule1 = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: source.id, type: 'whitelist', value: 'example.com' },
      bearerAuth(admin.token)
    );
    assertStatus(createRule1, 200);

    const createRuleDup = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: source.id, type: 'whitelist', value: 'example.com' },
      bearerAuth(admin.token)
    );
    assertStatus(createRuleDup, 200);
    const dupData = (await parseTRPC(createRuleDup)) as { data: any };
    assert.strictEqual(dupData.data?.created, false);

    // Teacher sees it in the library.
    const libraryResp = await trpcQuery(
      integration.baseUrl,
      'groups.libraryList',
      undefined,
      bearerAuth(teacher.token)
    );
    assertStatus(libraryResp, 200);
    const { data: libraryData } = (await parseTRPC(libraryResp)) as { data: any };
    assert.ok(Array.isArray(libraryData));
    assert.ok(libraryData.some((g: any) => g.id === source.id));

    // Teacher clones it (covers group-copy.service actorRole=teacher branch).
    const cloneResp = await trpcMutate(
      integration.baseUrl,
      'groups.clone',
      { sourceGroupId: source.id, name: 'teacher-clone-1', displayName: 'Teacher Clone 1' },
      bearerAuth(teacher.token)
    );
    assertStatus(cloneResp, 200);
    const { data: cloneData } = (await parseTRPC(cloneResp)) as { data: any };
    assert.ok(cloneData?.id, 'clone should return new group id');
    const clonedGroupId = String(cloneData.id);
    const [clonedRow] = await openpathDb
      .select({ ownerUserId: openpathSchema.whitelistGroups.ownerUserId })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, clonedGroupId));
    assert.strictEqual(clonedRow?.ownerUserId, teacher.userId);

    // Exercise list/get endpoints on the cloned group.
    const listTeacher = await trpcQuery(
      integration.baseUrl,
      'groups.list',
      undefined,
      bearerAuth(teacher.token)
    );
    assertStatus(listTeacher, 200);
    const { data: teacherGroups } = (await parseTRPC(listTeacher)) as { data: any };
    assert.ok(Array.isArray(teacherGroups));
    assert.ok(teacherGroups.some((g: any) => g.id === clonedGroupId));

    const getById = await trpcQuery(
      integration.baseUrl,
      'groups.getById',
      { id: clonedGroupId },
      bearerAuth(teacher.token)
    );
    assertStatus(getById, 200);

    const getByName = await trpcQuery(
      integration.baseUrl,
      'groups.getByName',
      { name: 'teacher-clone-1' },
      bearerAuth(teacher.token)
    );
    assertStatus(getByName, 200);

    // Rules list + update + delete flows.
    const rulesList = await trpcQuery(
      integration.baseUrl,
      'groups.listRulesPaginated',
      { groupId: clonedGroupId, limit: 50, offset: 0 },
      bearerAuth(teacher.token)
    );
    assertStatus(rulesList, 200);
    const { data: rulesPage } = (await parseTRPC(rulesList)) as { data: any };
    assert.ok(Array.isArray(rulesPage?.rules));
    const firstRuleId = String(rulesPage.rules[0]?.id ?? '');
    assert.ok(firstRuleId, 'expected at least one cloned rule');

    const updateRuleResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: firstRuleId, groupId: clonedGroupId, comment: 'updated' },
      bearerAuth(teacher.token)
    );
    assertStatus(updateRuleResp, 200);

    const bulkCreate = await trpcMutate(
      integration.baseUrl,
      'groups.bulkCreateRules',
      { groupId: clonedGroupId, type: 'whitelist', values: ['a.com', 'a.com', 'b.com'] },
      bearerAuth(teacher.token)
    );
    assertStatus(bulkCreate, 200);

    const grouped = await trpcQuery(
      integration.baseUrl,
      'groups.listRulesGrouped',
      { groupId: clonedGroupId, limit: 10, offset: 0 },
      bearerAuth(teacher.token)
    );
    assertStatus(grouped, 200);

    const delRuleResp = await trpcMutate(
      integration.baseUrl,
      'groups.deleteRule',
      { id: firstRuleId, groupId: clonedGroupId },
      bearerAuth(teacher.token)
    );
    assertStatus(delRuleResp, 200);
    const { undo } = ((await parseTRPC(delRuleResp)) as { data: { undo: any[] } }).data;
    assert.strictEqual(undo.length, 1);

    // Undo, but never bound to a classroom that is not the organization's.
    const restore = (rules: unknown[]) =>
      trpcMutate(integration.baseUrl, 'groups.restoreRules', { rules }, bearerAuth(teacher.token));
    const foreignClassroom = {
      ...undo[0],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      boundClassroomId: 'classroom-of-nobody',
    };
    assertStatus(await restore([foreignClassroom]), 404);
    const restoreResp = await restore(undo);
    assertStatus(restoreResp, 200);
    const { data: restoredData } = (await parseTRPC(restoreResp)) as { data: unknown };
    assert.deepStrictEqual(restoredData, { restored: 1 });

    // Bulk delete (teacher path).
    const afterRules = await trpcQuery(
      integration.baseUrl,
      'groups.listRulesPaginated',
      { groupId: clonedGroupId, limit: 50, offset: 0 },
      bearerAuth(teacher.token)
    );
    assertStatus(afterRules, 200);
    const { data: afterRulesPage } = (await parseTRPC(afterRules)) as { data: any };
    const ids = (afterRulesPage.rules as any[]).slice(0, 2).map((r) => String(r.id));
    const bulkDelete = await trpcMutate(
      integration.baseUrl,
      'groups.bulkDeleteRules',
      { ids },
      bearerAuth(teacher.token)
    );
    assertStatus(bulkDelete, 200);

    // System stats endpoints (admin + teacher branches).
    const statsAdmin = await trpcQuery(
      integration.baseUrl,
      'groups.stats',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(statsAdmin, 200);
    const statsTeacher = await trpcQuery(
      integration.baseUrl,
      'groups.stats',
      undefined,
      bearerAuth(teacher.token)
    );
    assertStatus(statsTeacher, 200);

    const systemStatus = await trpcQuery(
      integration.baseUrl,
      'groups.systemStatus',
      undefined,
      bearerAuth(admin.token)
    );
    assertStatus(systemStatus, 200);

    // Templates: publish from group (admin-only) and import as teacher.
    const publishTpl = await trpcMutate(
      integration.baseUrl,
      'templates.publishFromGroup',
      { groupId: clonedGroupId },
      bearerAuth(admin.token)
    );
    assertStatus(publishTpl, 200);
    const { data: tplData } = (await parseTRPC(publishTpl)) as { data: any };
    assert.ok(tplData?.id, 'publishFromGroup should return template id');
    const templateId = String(tplData.id);

    const importTpl = await trpcMutate(
      integration.baseUrl,
      'templates.import',
      { templateId, name: 'tpl-import-1', displayName: 'Imported' },
      bearerAuth(teacher.token)
    );
    assertStatus(importTpl, 200);
    const { data: importedData } = (await parseTRPC(importTpl)) as { data: any };
    assert.ok(importedData?.id, 'templates.import should return group id');
    const [importedRow] = await openpathDb
      .select({ ownerUserId: openpathSchema.whitelistGroups.ownerUserId })
      .from(openpathSchema.whitelistGroups)
      .where(eq(openpathSchema.whitelistGroups.id, String(importedData.id)));
    assert.strictEqual(importedRow?.ownerUserId, teacher.userId);

    // Disable the original source group and ensure cloning now fails with CONFLICT.
    await scenario.updateGroup({ token: admin.token, id: source.id, enabled: false });
    const cloneInactive = await trpcMutate(
      integration.baseUrl,
      'groups.clone',
      { sourceGroupId: source.id, name: 'teacher-clone-inactive' },
      bearerAuth(teacher.token)
    );
    assertStatus(cloneInactive, 409);
    const inactiveErr = await parseTRPC(cloneInactive);
    assert.strictEqual(inactiveErr.code, 'CONFLICT');
  });

  test('groups.clone copies a teacher-owned group faithfully, as many times as needed', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin, organization } = await scenario.createOrgAdmin({
      userId: 'groups-admin-own-clone',
      organizationName: 'Groups Own Clone Org',
    });
    const teacher = await scenario.addTeacher({
      adminToken: admin.token,
      organizationId: organization.organizationId,
      userId: 'groups-teacher-own-clone',
    });
    const source = await scenario.createGroup({
      token: teacher.token,
      name: 'own-group',
      displayName: 'Own Group',
    });
    await openpathDb.insert(openpathSchema.whitelistRules).values([
      { id: 'own-enabled', groupId: source.id, type: 'whitelist', value: 'enabled.example' },
      {
        id: 'own-disabled',
        groupId: source.id,
        type: 'whitelist',
        value: 'disabled.example',
        enabled: 0,
        comment: 'paused',
      },
      {
        id: 'own-temporary',
        groupId: source.id,
        type: 'whitelist',
        value: 'temporary.example',
        expiresAt: new Date(Date.now() + 60 * 60_000),
      },
    ]);

    const clone = async (): Promise<{ id: string; name: string }> => {
      const response = await trpcMutate(
        integration.baseUrl,
        'groups.clone',
        { sourceGroupId: source.id, name: 'own-group-copia', displayName: 'Own Group Copia' },
        bearerAuth(teacher.token)
      );
      assertStatus(response, 200);
      return ((await parseTRPC(response)) as { data: { id: string; name: string } }).data;
    };

    const first = await clone();
    assert.strictEqual(first.name, 'own-group-copia');
    const copiedRules = await openpathDb
      .select({
        value: openpathSchema.whitelistRules.value,
        enabled: openpathSchema.whitelistRules.enabled,
        comment: openpathSchema.whitelistRules.comment,
        expiresAt: openpathSchema.whitelistRules.expiresAt,
      })
      .from(openpathSchema.whitelistRules)
      .where(eq(openpathSchema.whitelistRules.groupId, first.id));
    assert.deepStrictEqual(
      copiedRules.sort((a, b) => a.value.localeCompare(b.value)),
      [
        { value: 'disabled.example', enabled: 0, comment: 'paused', expiresAt: null },
        { value: 'enabled.example', enabled: 1, comment: null, expiresAt: null },
      ]
    );

    const second = await clone();
    assert.strictEqual(second.name, 'own-group-copia-2');

    const deleted = await trpcMutate(
      integration.baseUrl,
      'groups.delete',
      { id: first.id },
      bearerAuth(teacher.token)
    );
    assertStatus(deleted, 200);
    const third = await clone();
    assert.strictEqual(third.name, first.name);
    assert.notStrictEqual(third.id, first.id);
  });

  test('rule create, add, bulkCreate, and update normalize URLs and return exact HTTP status codes', async () => {
    await resetDb();

    const scenario = buildScenario();
    const { actor: admin } = await scenario.createOrgAdmin({
      userId: 'groups-rules-admin',
      organizationName: 'Groups Rules Org',
    });

    const groupA = await scenario.createGroup({
      token: admin.token,
      name: 'rules-group-a',
      displayName: 'Rules Group A',
    });
    const groupB = await scenario.createGroup({
      token: admin.token,
      name: 'rules-group-b',
      displayName: 'Rules Group B',
    });

    // createRule cleans URL and returns created: true, then duplicate returns 200 { created: false }.
    const createdResp = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: groupA.id, type: 'whitelist', value: '  HTTPS://Example.ORG/  ' },
      bearerAuth(admin.token)
    );
    assertStatus(createdResp, 200);
    const createdParsed = (await parseTRPC(createdResp)) as { data: any };
    assert.strictEqual(createdParsed.data?.created, true);
    assert.strictEqual(createdParsed.data?.value, 'example.org');
    const ruleId = String(createdParsed.data.id);

    const dupCreateResp = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: groupA.id, type: 'whitelist', value: 'example.org' },
      bearerAuth(admin.token)
    );
    assertStatus(dupCreateResp, 200);
    const dupCreateParsed = (await parseTRPC(dupCreateResp)) as { data: any };
    assert.strictEqual(dupCreateParsed.data?.created, false);
    assert.strictEqual(dupCreateParsed.data?.id, ruleId);

    // addRule preserves trailing slash for allowed_path.
    const addPathResp = await trpcMutate(
      integration.baseUrl,
      'groups.addRule',
      { groupId: groupA.id, type: 'allowed_path', value: '  https://YouTube.COM/Course/  ' },
      bearerAuth(admin.token)
    );
    assertStatus(addPathResp, 200);
    const addPathParsed = (await parseTRPC(addPathResp)) as { data: any };
    assert.strictEqual(addPathParsed.data?.value, 'youtube.com/course/');

    // updateRule cleans pasted URL (the reported wikipedia case).
    const updateWikiResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: ruleId, groupId: groupA.id, value: 'https://www.wikipedia.org/' },
      bearerAuth(admin.token)
    );
    assertStatus(updateWikiResp, 200);
    const updateWikiParsed = (await parseTRPC(updateWikiResp)) as { data: any };
    assert.strictEqual(updateWikiParsed.data?.value, 'www.wikipedia.org');

    // bulkCreateRules cleans & deduplicates URLs.
    const bulkCleanResp = await trpcMutate(
      integration.baseUrl,
      'groups.bulkCreateRules',
      {
        groupId: groupA.id,
        type: 'whitelist',
        values: ['https://khanacademy.org/', 'KHANACADEMY.ORG'],
      },
      bearerAuth(admin.token)
    );
    assertStatus(bulkCleanResp, 200);
    const bulkCleanParsed = (await parseTRPC(bulkCleanResp)) as { data: any };
    assert.strictEqual(bulkCleanParsed.data?.count ?? bulkCleanParsed.data, 1);

    // Invalid createRule -> 400 BAD_REQUEST.
    const badCreateResp = await trpcMutate(
      integration.baseUrl,
      'groups.createRule',
      { groupId: groupA.id, type: 'whitelist', value: 'not a domain' },
      bearerAuth(admin.token)
    );
    assertStatus(badCreateResp, 400);
    assert.strictEqual((await parseTRPC(badCreateResp)).code, 'BAD_REQUEST');

    // Invalid bulkCreateRules -> 400 BAD_REQUEST with 0 partial inserts.
    const badBulkResp = await trpcMutate(
      integration.baseUrl,
      'groups.bulkCreateRules',
      {
        groupId: groupB.id,
        type: 'whitelist',
        values: ['never-inserted.org', 'not a domain'],
      },
      bearerAuth(admin.token)
    );
    assertStatus(badBulkResp, 400);
    assert.strictEqual((await parseTRPC(badBulkResp)).code, 'BAD_REQUEST');

    const groupBRulesResp = await trpcQuery(
      integration.baseUrl,
      'groups.listRules',
      { groupId: groupB.id },
      bearerAuth(admin.token)
    );
    assertStatus(groupBRulesResp, 200);
    const groupBRules = ((await parseTRPC(groupBRulesResp)) as { data: any[] }).data;
    assert.strictEqual(groupBRules.length, 0);

    // Invalid updateRule -> 400 BAD_REQUEST.
    const badUpdateResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: ruleId, groupId: groupA.id, value: 'not a domain' },
      bearerAuth(admin.token)
    );
    assertStatus(badUpdateResp, 400);
    assert.strictEqual((await parseTRPC(badUpdateResp)).code, 'BAD_REQUEST');

    // Duplicate on updateRule -> 409 CONFLICT.
    const conflictUpdateResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: ruleId, groupId: groupA.id, value: 'HTTPS://KHANACADEMY.ORG/' },
      bearerAuth(admin.token)
    );
    assertStatus(conflictUpdateResp, 409);
    assert.strictEqual((await parseTRPC(conflictUpdateResp)).code, 'CONFLICT');

    // Nonexistent ruleId or ruleId from another group -> 404 NOT_FOUND.
    const missingUpdateResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: 'nonexistent-rule-id', groupId: groupA.id, value: 'fresh.org' },
      bearerAuth(admin.token)
    );
    assertStatus(missingUpdateResp, 404);
    assert.strictEqual((await parseTRPC(missingUpdateResp)).code, 'NOT_FOUND');

    const wrongGroupUpdateResp = await trpcMutate(
      integration.baseUrl,
      'groups.updateRule',
      { id: ruleId, groupId: groupB.id, value: 'fresh.org' },
      bearerAuth(admin.token)
    );
    assertStatus(wrongGroupUpdateResp, 404);
    assert.strictEqual((await parseTRPC(wrongGroupUpdateResp)).code, 'NOT_FOUND');
  });
});
