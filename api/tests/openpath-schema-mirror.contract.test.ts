import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  discoverMirroredTables,
  extractColumnSpecs,
  extractTableColumns,
  extractTableColumnSpecs,
  findColumnDrifts,
  findExtraMirrorColumns,
  findMissingColumns,
  findUnallowlistedColumnDrifts,
  findUnallowlistedMissingColumns,
  type SchemaMirrorAllowlist,
  type SchemaMirrorDriftAllowlist,
} from './helpers/schema-mirror-diff.js';

// Pure source-text contract test: no DB connection, no drizzle runtime.
//
// ClassroomPath re-declares (mirrors) OpenPath's `machine_exemptions` table in
// api/src/db/openpath.ts and writes exemptions directly to the shared DB. When
// OpenPath adds a column to that table (e.g. `group_id`), CP's mirror can
// silently lack it and SaaS teachers won't get the feature. This test parses
// both schema files as text and asserts every OpenPath column is also
// declared in CP's mirror. See api/tests/helpers/schema-mirror-diff.ts for why
// this is text-parsing rather than a runtime import of both schema modules.

const currentFilePath = fileURLToPath(import.meta.url);
const apiDir = dirname(dirname(currentFilePath));
const projectRoot = dirname(apiDir);

const OPENPATH_SCHEMA_PATH = resolve(projectRoot, 'upstream/openpath/domain-db/src/schema.ts');
const CP_MIRROR_PATH = resolve(projectRoot, 'api/src/db/openpath.ts');

void describe('discoverMirroredTables', () => {
  void it('discovers every table declared in api/src/db/openpath.ts', () => {
    const mirroredTables = discoverMirroredTables(CP_MIRROR_PATH);
    const sqlNames = mirroredTables.map((table) => table.sqlName).sort();

    assert.deepStrictEqual(sqlNames, [
      'classrooms',
      'email_verification_tokens',
      'health_reports',
      'machine_exemptions',
      'machines',
      'password_reset_tokens',
      'push_subscriptions',
      'requests',
      'role_groups',
      'roles',
      'schedules',
      'user_favorite_classrooms',
      'users',
      'whitelist_groups',
      'whitelist_rules',
    ]);
  });
});

void describe('findUnallowlistedMissingColumns', () => {
  void it('filters out a column that is allowlisted with a reason', () => {
    const missing = findUnallowlistedMissingColumns(['a', 'b', 'c'], ['a', 'c'], 'fake_table', {
      fake_table: [{ column: 'b', reason: 'test fixture: intentionally omitted' }],
    });

    assert.deepStrictEqual(missing, []);
  });

  void it('still flags a column that is missing but not allowlisted', () => {
    const missing = findUnallowlistedMissingColumns(['a', 'b', 'c'], ['a'], 'fake_table', {
      fake_table: [{ column: 'b', reason: 'test fixture: intentionally omitted' }],
    });

    assert.deepStrictEqual(missing, ['c']);
  });

  void it('throws on a stale allowlist entry (column is no longer missing)', () => {
    assert.throws(
      () =>
        findUnallowlistedMissingColumns(['a', 'b', 'c'], ['a', 'b', 'c'], 'fake_table', {
          fake_table: [{ column: 'b', reason: 'test fixture: no longer missing' }],
        }),
      /Stale allowlist entry/
    );
  });
});

void describe('openpath machine_exemptions schema mirror contract', () => {
  const openpathColumns = extractTableColumns(OPENPATH_SCHEMA_PATH, 'machine_exemptions');
  const cpMirrorColumns = extractTableColumns(CP_MIRROR_PATH, 'machine_exemptions');

  void it('parses a non-empty column set from both schema files', () => {
    assert.ok(
      openpathColumns.length > 0,
      'Expected to parse at least one column from upstream OpenPath machine_exemptions'
    );
    assert.ok(
      cpMirrorColumns.length > 0,
      'Expected to parse at least one column from the ClassroomPath machine_exemptions mirror'
    );
  });

  void it('parses the columns known to exist on machine_exemptions', () => {
    for (const expected of ['machine_id', 'group_id', 'source', 'expires_at']) {
      assert.ok(
        openpathColumns.includes(expected),
        `Expected OpenPath machine_exemptions columns to include '${expected}', got: ${openpathColumns.join(', ')}`
      );
      assert.ok(
        cpMirrorColumns.includes(expected),
        `Expected ClassroomPath machine_exemptions mirror columns to include '${expected}', got: ${cpMirrorColumns.join(', ')}`
      );
    }
  });

  void it('self-check: the comparison helper flags a column dropped from the mirror', () => {
    const mirrorWithoutGroupId = cpMirrorColumns.filter((column) => column !== 'group_id');
    const missing = findMissingColumns(openpathColumns, mirrorWithoutGroupId);

    assert.deepStrictEqual(
      missing,
      ['group_id'],
      'Sanity check: findMissingColumns should flag a column removed from the mirror'
    );
  });

  void it('every OpenPath machine_exemptions column exists in the ClassroomPath mirror', () => {
    const missing = findMissingColumns(openpathColumns, cpMirrorColumns);

    assert.deepStrictEqual(
      missing,
      [],
      `ClassroomPath's machine_exemptions mirror (api/src/db/openpath.ts) is missing column(s) ` +
        `present in OpenPath's source of truth (upstream/openpath/domain-db/src/schema.ts): ` +
        `${missing.join(', ')}. Add the missing column(s) to CP's mirror so SaaS teachers get the feature.`
    );
  });
});

const ALLOWLISTED_MISSING_COLUMNS: SchemaMirrorAllowlist = {
  roles: [
    {
      column: 'updated_at',
      reason:
        'CP never reads or writes roles.updated_at. Role rows are mutated via targeted UPDATEs ' +
        '(group membership changes, revoke) that do not track a last-modified timestamp on the CP side.',
    },
  ],
  whitelist_groups: [
    {
      column: 'visibility',
      reason:
        'CP tracks group visibility itself via its own cp_organization_groups.visibility column ' +
        '(api/src/db/schema.ts:207, organization-scoped), not via OpenPath single-tenant ' +
        'whitelist_groups.visibility. Two different visibility models for two different sharing scopes.',
    },
    {
      column: 'owner_user_id',
      reason:
        'Same rationale as visibility above: CP does not use OpenPath single-tenant group-ownership. ' +
        'Ownership within a CP organization is derived from cp_organization_groups plus role membership.',
    },
  ],
};

const ALLOWLISTED_COLUMN_DRIFTS: SchemaMirrorDriftAllowlist = {};

void describe('extractColumnSpecs & drift comparator (self-check)', () => {
  void it('parses comments with commas/apostrophes, .$type<{...}>(), .references(...), and ignores modifier order', () => {
    const upstreamBlock = `{
      // agent's primary identifier, with comma
      id: varchar('id', { length: 50 }).primaryKey(),
      /* block comment with 'apostrophe', and, commas */
      hostname: varchar('hostname', { length: 255 }).notNull().unique(),
      configPosture: jsonb('config_posture').$type<{ a: string; b: number; }>(),
      groupId: varchar('group_id', { length: 50 }).notNull().references(() => groups.id, { onDelete: 'cascade' }),
      tags: text('tags').array().default(sql\`'{}'::text[]\`).notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    }`;
    const mirrorBlock = `{
      id: varchar('id', { length: 50 }).primaryKey(),
      hostname: varchar('hostname', { length: 255 }).unique().notNull(),
      configPosture: jsonb('config_posture').$type<Record<string, unknown>>(),
      groupId: varchar('group_id', { length: 50 }).notNull(),
      tags: text('tags').notNull().default(sql\`'{}'::text[]\`).array(),
      createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    }`;

    const upstreamSpecs = extractColumnSpecs(upstreamBlock);
    const mirrorSpecs = extractColumnSpecs(mirrorBlock);

    assert.strictEqual(upstreamSpecs.length, 6);
    assert.deepStrictEqual(findColumnDrifts(upstreamSpecs, mirrorSpecs), []);
  });

  void it('detects drifts in length, notNull, builder, isArray, withTimezone, and defaultExpr', () => {
    const upstreamSpecs = extractColumnSpecs(`{
      a: varchar('a', { length: 50 }).notNull(),
      b: text('b').array(),
      c: timestamp('c', { withTimezone: true }).defaultNow(),
    }`);
    const mirrorSpecs = extractColumnSpecs(`{
      a: varchar('a', { length: 100 }),
      b: varchar('b', { length: 255 }),
      c: timestamp('c', { withTimezone: false }).default('now'),
    }`);

    const drifts = findColumnDrifts(upstreamSpecs, mirrorSpecs);
    const fields = drifts.map((d) => `${d.column}.${d.field}`).sort();
    assert.deepStrictEqual(fields, [
      'a.length',
      'a.notNull',
      'b.builder',
      'b.isArray',
      'b.length',
      'c.defaultExpr',
      'c.withTimezone',
    ]);
  });

  void it('detects extra mirror columns not present in upstream', () => {
    assert.deepStrictEqual(findExtraMirrorColumns(['a', 'b'], ['a', 'b', 'extra_col']), [
      'extra_col',
    ]);
  });

  void it('throws on a stale drift allowlist entry', () => {
    const specs = extractColumnSpecs(`{ id: varchar('id', { length: 50 }).primaryKey() }`);
    assert.throws(
      () =>
        findUnallowlistedColumnDrifts(specs, specs, 'fake_table', {
          fake_table: [{ column: 'id', field: 'length', reason: 'stale test entry' }],
        }),
      /Stale drift allowlist entry/
    );
  });
});

void describe('openpath schema mirror contract (all mirrored tables)', () => {
  const mirroredTables = discoverMirroredTables(CP_MIRROR_PATH);

  for (const { exportName, sqlName } of mirroredTables) {
    void describe(`table: ${sqlName} (mirror export '${exportName}')`, () => {
      const upstreamColumns = extractTableColumns(OPENPATH_SCHEMA_PATH, sqlName);
      const mirrorColumns = extractTableColumns(CP_MIRROR_PATH, sqlName);
      const upstreamSpecs = extractTableColumnSpecs(OPENPATH_SCHEMA_PATH, sqlName);
      const mirrorSpecs = extractTableColumnSpecs(CP_MIRROR_PATH, sqlName);

      void it('parses a non-empty column set from both schema files', () => {
        assert.ok(
          upstreamColumns.length > 0,
          `Expected to parse at least one column from upstream OpenPath '${sqlName}'`
        );
        assert.ok(
          mirrorColumns.length > 0,
          `Expected to parse at least one column from the ClassroomPath '${exportName}' mirror`
        );
      });

      void it('every upstream column exists in the mirror, or is allowlisted with a reason', () => {
        const missing = findUnallowlistedMissingColumns(
          upstreamColumns,
          mirrorColumns,
          sqlName,
          ALLOWLISTED_MISSING_COLUMNS
        );

        assert.deepStrictEqual(
          missing,
          [],
          `ClassroomPath's OpenPath mirror (api/src/db/openpath.ts, export '${exportName}') is ` +
            `missing column(s) present in OpenPath's source of truth ` +
            `(upstream/openpath/domain-db/src/schema.ts, table '${sqlName}'): ${missing.join(', ')}. ` +
            `Fix: either (a) add the missing column(s) to the '${exportName}' table in ` +
            `api/src/db/openpath.ts, matching the upstream column definition, then rerun this test; ` +
            `or (b) if ClassroomPath genuinely never needs the column, add an entry with a reason to ` +
            `ALLOWLISTED_MISSING_COLUMNS['${sqlName}'] in ` +
            `api/tests/openpath-schema-mirror.contract.test.ts.`
        );
      });

      void it('has zero extra columns in the mirror that do not exist in upstream', () => {
        const extra = findExtraMirrorColumns(upstreamColumns, mirrorColumns);

        assert.deepStrictEqual(
          extra,
          [],
          `ClassroomPath's OpenPath mirror (api/src/db/openpath.ts, export '${exportName}') ` +
            `declares extra column(s) not present in upstream '${sqlName}': ${extra.join(', ')}.`
        );
      });

      void it('has zero unallowlisted ColumnSpec drifts from upstream', () => {
        const drifts = findUnallowlistedColumnDrifts(
          upstreamSpecs,
          mirrorSpecs,
          sqlName,
          ALLOWLISTED_COLUMN_DRIFTS
        );

        assert.deepStrictEqual(
          drifts,
          [],
          `ClassroomPath's OpenPath mirror (api/src/db/openpath.ts, export '${exportName}') ` +
            `has column drift(s) vs upstream '${sqlName}': ${JSON.stringify(drifts)}`
        );
      });
    });
  }
});
