import { readFileSync } from 'node:fs';

import { stripComments } from './strip-comments.js';

// Shared text-parsing helpers for OpenPath <-> ClassroomPath Drizzle schema-mirror
// contract tests (see api/tests/openpath-schema-mirror.contract.test.ts).
//
// Deliberately text-based, not a runtime import of both schema modules: importing
// api/src/db/openpath.ts executes `new Pool(...)` and `drizzle(pool)` as import-time
// side effects (api/src/db/openpath.ts:23-34), opening a real Postgres connection
// pool just to read table metadata. Parsing both schema files as text avoids that
// side effect entirely -- no database, no env vars, no drizzle-orm runtime
// compatibility needed between the two independently-versioned schema modules.

// drizzle-orm/pg-core column builder functions. Only calls to these functions
// carry a DB column name as their first argument; everything else
// (.references(), .default(...), sql`` templates, index/constraint names)
// must be ignored so it isn't mistaken for a column name.
const COLUMN_BUILDER_NAMES = [
  'varchar',
  'text',
  'timestamp',
  'boolean',
  'integer',
  'uuid',
  'time',
  'serial',
  'bigserial',
  'smallserial',
  'bigint',
  'numeric',
  'decimal',
  'date',
  'smallint',
  'real',
  'doublePrecision',
  'json',
  'jsonb',
  'char',
  'point',
  'line',
  'interval',
  'bytea',
  'cidr',
  'inet',
  'macaddr',
];

/**
 * Finds the index of the bracket matching the one at `openIndex`, skipping
 * over the contents of string/template literals so unrelated parens/braces
 * inside quoted text (sql`` templates, default values, etc.) don't throw off
 * the balance count. Also skips `//` line comments and `/* *\/` block
 * comments so an apostrophe in prose (e.g. "the agent's health payload")
 * inside a doc comment isn't mistaken for the start of a string literal --
 * without this, such a comment would desync the quote-skipping logic and
 * corrupt the depth count for the rest of the file.
 */
export function findMatchingBracket(text: string, openIndex: number): number {
  const openChar = text[openIndex];
  const closeChar = openChar === '(' ? ')' : openChar === '{' ? '}' : null;
  if (!closeChar) {
    throw new Error(`Unsupported bracket character: ${openChar}`);
  }

  let depth = 0;
  let i = openIndex;

  while (i < text.length) {
    const ch = text[i];

    if (ch === '/' && text[i + 1] === '/') {
      i += 2;
      while (i < text.length && text[i] !== '\n') i++;
      continue;
    }

    if (ch === '/' && text[i + 1] === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i += 2;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }

    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) return i;
    }

    i++;
  }

  throw new Error(`No matching '${closeChar}' found for '${openChar}' at index ${openIndex}`);
}

/**
 * Extracts the raw text of a `pgTable('tableName', { ...columns... }, ...)`
 * call's column-definitions object (the first `{ ... }` argument), given the
 * full source text of a Drizzle schema file.
 */
export function extractPgTableColumnsBlock(source: string, tableName: string): string {
  const callRegex = new RegExp(`pgTable\\(\\s*['"]${tableName}['"]`);
  const callMatch = callRegex.exec(source);
  if (!callMatch) {
    throw new Error(`Could not find pgTable('${tableName}', ...) declaration`);
  }

  const openParenIndex = source.indexOf('(', callMatch.index);
  const openBraceIndex = source.indexOf('{', openParenIndex);
  const closeBraceIndex = findMatchingBracket(source, openBraceIndex);

  return source.slice(openBraceIndex, closeBraceIndex + 1);
}

/**
 * Extracts the snake_case DB column names declared inside a Drizzle
 * column-defs block, e.g. `machineId: varchar('machine_id', ...)` ->
 * 'machine_id'. Robust to multiline formatting and inline comments since it
 * only looks for `<builderFn>('<name>'` occurrences.
 */
export function extractColumnNames(columnsBlock: string): string[] {
  const builderPattern = new RegExp(
    `\\b(?:${COLUMN_BUILDER_NAMES.join('|')})\\(\\s*['"]([a-zA-Z][a-zA-Z0-9_]*)['"]`,
    'g'
  );

  const columns: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = builderPattern.exec(columnsBlock)) !== null) {
    columns.push(match[1]);
  }

  return columns;
}

/**
 * Reads a Drizzle schema file from disk and extracts the DB column names
 * declared on the named `pgTable(...)`. Generic over table name so it works
 * for any table declared in either the upstream OpenPath schema or the
 * ClassroomPath mirror -- not just `machine_exemptions`.
 */
export function extractTableColumns(filePath: string, tableName: string): string[] {
  const source = readFileSync(filePath, 'utf8');
  const columnsBlock = extractPgTableColumnsBlock(source, tableName);
  return extractColumnNames(columnsBlock);
}

export function findMissingColumns(sourceColumns: string[], mirrorColumns: string[]): string[] {
  const mirrorSet = new Set(mirrorColumns);
  return sourceColumns.filter((column) => !mirrorSet.has(column));
}

export interface MirroredTable {
  /** The exported Drizzle table const name in the CP mirror, e.g. 'whitelistRules'. */
  exportName: string;
  /** The SQL table name passed to pgTable(...), e.g. 'whitelist_rules'. */
  sqlName: string;
}

/**
 * Discovers every table CP mirrors from OpenPath by scanning
 * api/src/db/openpath.ts for `export const <name> = pgTable('<sql_name>', ...)`
 * declarations. Adding a 13th mirrored table to that file is automatically
 * picked up here -- no test-file changes needed to cover it in the per-table
 * loop (though the fixed table-name list asserted in
 * api/tests/openpath-schema-mirror.contract.test.ts's own
 * 'discoverMirroredTables' regression test will need updating, by design --
 * that test pins the exact current table set so an accidental table
 * rename/removal is caught too).
 */
export function discoverMirroredTables(mirrorFilePath: string): MirroredTable[] {
  const source = readFileSync(mirrorFilePath, 'utf8');
  const declarationPattern =
    /export const (\w+)\s*=\s*pgTable\(\s*['"]([a-zA-Z_][a-zA-Z0-9_]*)['"]/g;

  const tables: MirroredTable[] = [];
  let match: RegExpExecArray | null;
  while ((match = declarationPattern.exec(source)) !== null) {
    tables.push({ exportName: match[1], sqlName: match[2] });
  }

  return tables;
}

export interface AllowlistedColumn {
  column: string;
  reason: string;
}

/**
 * Per-table allowlist of upstream columns CP's mirror intentionally omits.
 * Keyed by SQL table name (e.g. 'whitelist_rules'). Every entry requires a
 * `reason` explaining why CP does not need the column, so the allowlist
 * stays self-documenting and reviewable in a diff.
 */
export type SchemaMirrorAllowlist = Record<string, AllowlistedColumn[]>;

/**
 * Like findMissingColumns, but filters out columns explicitly allowlisted
 * for the given SQL table name. Throws if the allowlist references a column
 * that is not actually missing, so a fixed allowlist entry cannot silently
 * rot: once someone adds the column to the mirror, this forces the entry to
 * be removed instead of it becoming a stale, misleading comment.
 */
export function findUnallowlistedMissingColumns(
  sourceColumns: string[],
  mirrorColumns: string[],
  sqlTableName: string,
  allowlist: SchemaMirrorAllowlist
): string[] {
  const missing = findMissingColumns(sourceColumns, mirrorColumns);
  const allowlistedEntries = allowlist[sqlTableName] ?? [];
  const allowlistedColumns = new Set(allowlistedEntries.map((entry) => entry.column));

  const staleEntries = allowlistedEntries.filter((entry) => !missing.includes(entry.column));
  if (staleEntries.length > 0) {
    const staleColumns = staleEntries.map((entry) => entry.column).join(', ');
    throw new Error(
      `Stale allowlist entry for table '${sqlTableName}': column(s) ${staleColumns} are listed in ` +
        `ALLOWLISTED_MISSING_COLUMNS but are no longer missing from the mirror. Remove the stale ` +
        `entr${staleEntries.length === 1 ? 'y' : 'ies'} from ALLOWLISTED_MISSING_COLUMNS in ` +
        `api/tests/openpath-schema-mirror.contract.test.ts.`
    );
  }

  return missing.filter((column) => !allowlistedColumns.has(column));
}

export interface ColumnSpec {
  sqlName: string;
  propertyName: string;
  builder: string;
  length: number | null;
  withTimezone: boolean | null;
  isArray: boolean;
  notNull: boolean;
  defaultExpr: string | null;
}

export type ColumnSpecField =
  | 'propertyName'
  | 'builder'
  | 'length'
  | 'withTimezone'
  | 'isArray'
  | 'notNull'
  | 'defaultExpr';

export interface ColumnDrift {
  column: string;
  field: ColumnSpecField;
  upstream: string | number | boolean | null;
  mirror: string | number | boolean | null;
}

export interface AllowlistedColumnDrift {
  column: string;
  field: ColumnSpecField;
  reason: string;
}

export type SchemaMirrorDriftAllowlist = Record<string, AllowlistedColumnDrift[]>;

const COLUMN_BUILDER_SET = new Set(COLUMN_BUILDER_NAMES);

function skipAngleBrackets(text: string, openIndex: number): number {
  let depth = 0;
  let i = openIndex;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < text.length && text[i] !== quote) {
        if (text[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '=' && text[i + 1] === '>') {
      i += 2;
      continue;
    }
    if (ch === '<') {
      depth++;
    } else if (ch === '>') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  throw new Error(`No matching '>' found for '<' at index ${openIndex}`);
}

function splitTopLevelEntries(innerBlock: string): string[] {
  const entries: string[] = [];
  let start = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < innerBlock.length) {
    const ch = innerBlock[i];

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < innerBlock.length && innerBlock[i] !== quote) {
        if (innerBlock[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }

    if (ch === '<' && innerBlock.slice(Math.max(0, i - 5), i) === '$type') {
      i = skipAngleBrackets(innerBlock, i) + 1;
      continue;
    }

    if (ch === '(') parenDepth++;
    else if (ch === ')') parenDepth--;
    else if (ch === '{') braceDepth++;
    else if (ch === '}') braceDepth--;
    else if (ch === '[') bracketDepth++;
    else if (ch === ']') bracketDepth--;
    else if (ch === ',' && parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
      const entry = innerBlock.slice(start, i).trim();
      if (entry) entries.push(entry);
      start = i + 1;
    }

    i++;
  }

  const tail = innerBlock.slice(start).trim();
  if (tail) entries.push(tail);
  return entries;
}

function parseChainedMethods(chain: string): Array<{ name: string; argsText: string }> {
  const methods: Array<{ name: string; argsText: string }> = [];
  let i = 0;

  while (i < chain.length) {
    while (i < chain.length && /\s/.test(chain[i])) i++;
    if (i >= chain.length) break;
    if (chain[i] !== '.') {
      i++;
      continue;
    }
    i++; // skip '.'

    while (i < chain.length && /\s/.test(chain[i])) i++;
    const nameStart = i;
    while (i < chain.length && /[a-zA-Z0-9_$]/.test(chain[i])) i++;
    const name = chain.slice(nameStart, i);
    if (!name) continue;

    while (i < chain.length && /\s/.test(chain[i])) i++;
    if (chain[i] === '<') {
      i = skipAngleBrackets(chain, i) + 1;
      while (i < chain.length && /\s/.test(chain[i])) i++;
    }

    if (chain[i] === '(') {
      const closeParen = findMatchingBracket(chain, i);
      const argsText = chain.slice(i + 1, closeParen);
      methods.push({ name, argsText });
      i = closeParen + 1;
    }
  }

  return methods;
}

export function extractColumnSpecs(columnsBlock: string): ColumnSpec[] {
  const cleaned = stripComments(columnsBlock).trim();
  const inner = cleaned.startsWith('{') && cleaned.endsWith('}') ? cleaned.slice(1, -1) : cleaned;

  const entries = splitTopLevelEntries(inner);
  const specs: ColumnSpec[] = [];

  for (const entry of entries) {
    const headerMatch = /^([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(/.exec(
      entry
    );
    if (!headerMatch) continue;

    const propertyName = headerMatch[1];
    const builder = headerMatch[2];
    if (!COLUMN_BUILDER_SET.has(builder)) continue;

    const openParenIndex = entry.indexOf('(', headerMatch[0].length - 1);
    const closeParenIndex = findMatchingBracket(entry, openParenIndex);
    const builderArgs = entry.slice(openParenIndex + 1, closeParenIndex);

    const sqlNameMatch = /^\s*['"]([a-zA-Z][a-zA-Z0-9_]*)['"]/.exec(builderArgs);
    if (!sqlNameMatch) continue;
    const sqlName = sqlNameMatch[1];

    const lengthMatch = /\blength\s*:\s*(\d+)/.exec(builderArgs);
    const length = lengthMatch ? Number(lengthMatch[1]) : null;

    const tzMatch = /\bwithTimezone\s*:\s*(true|false)/.exec(builderArgs);
    const withTimezone = tzMatch ? tzMatch[1] === 'true' : null;

    const chain = entry.slice(closeParenIndex + 1);
    const methods = parseChainedMethods(chain);

    const isArray = methods.some((m) => m.name === 'array');
    const notNull = methods.some((m) => m.name === 'notNull' || m.name === 'primaryKey');

    let defaultExpr: string | null = null;
    if (methods.some((m) => m.name === 'defaultNow')) {
      defaultExpr = 'defaultNow()';
    } else if (methods.some((m) => m.name === 'defaultRandom')) {
      defaultExpr = 'defaultRandom()';
    } else {
      const defMethod = methods.find((m) => m.name === 'default');
      if (defMethod) {
        defaultExpr = `default(${defMethod.argsText.trim().replace(/\s+/g, ' ')})`;
      }
    }

    specs.push({
      sqlName,
      propertyName,
      builder,
      length,
      withTimezone,
      isArray,
      notNull,
      defaultExpr,
    });
  }

  return specs;
}

export function extractTableColumnSpecs(filePath: string, tableName: string): ColumnSpec[] {
  const source = readFileSync(filePath, 'utf8');
  const columnsBlock = extractPgTableColumnsBlock(source, tableName);
  return extractColumnSpecs(columnsBlock);
}

export function findExtraMirrorColumns(sourceColumns: string[], mirrorColumns: string[]): string[] {
  const sourceSet = new Set(sourceColumns);
  return mirrorColumns.filter((column) => !sourceSet.has(column));
}

const COMPARED_FIELDS: readonly ColumnSpecField[] = [
  'propertyName',
  'builder',
  'length',
  'withTimezone',
  'isArray',
  'notNull',
  'defaultExpr',
];

export function findColumnDrifts(
  sourceSpecs: ColumnSpec[],
  mirrorSpecs: ColumnSpec[]
): ColumnDrift[] {
  const mirrorBySqlName = new Map(mirrorSpecs.map((spec) => [spec.sqlName, spec]));
  const drifts: ColumnDrift[] = [];

  for (const sourceSpec of sourceSpecs) {
    const mirrorSpec = mirrorBySqlName.get(sourceSpec.sqlName);
    if (!mirrorSpec) continue;

    for (const field of COMPARED_FIELDS) {
      if (sourceSpec[field] !== mirrorSpec[field]) {
        drifts.push({
          column: sourceSpec.sqlName,
          field,
          upstream: sourceSpec[field],
          mirror: mirrorSpec[field],
        });
      }
    }
  }

  return drifts;
}

export function findUnallowlistedColumnDrifts(
  sourceSpecs: ColumnSpec[],
  mirrorSpecs: ColumnSpec[],
  sqlTableName: string,
  allowlist: SchemaMirrorDriftAllowlist
): ColumnDrift[] {
  const drifts = findColumnDrifts(sourceSpecs, mirrorSpecs);
  const allowlistedEntries = allowlist[sqlTableName] ?? [];
  const driftKeys = new Set(drifts.map((drift) => `${drift.column}:${drift.field}`));

  const staleEntries = allowlistedEntries.filter(
    (entry) => !driftKeys.has(`${entry.column}:${entry.field}`)
  );
  if (staleEntries.length > 0) {
    const staleList = staleEntries.map((entry) => `${entry.column}.${entry.field}`).join(', ');
    throw new Error(
      `Stale drift allowlist entry for table '${sqlTableName}': ${staleList} are listed in ` +
        `ALLOWLISTED_COLUMN_DRIFTS but no longer drift from upstream. Remove the stale ` +
        `entr${staleEntries.length === 1 ? 'y' : 'ies'} from ALLOWLISTED_COLUMN_DRIFTS in ` +
        `api/tests/openpath-schema-mirror.contract.test.ts.`
    );
  }

  const allowlistedKeys = new Set(
    allowlistedEntries.map((entry) => `${entry.column}:${entry.field}`)
  );
  return drifts.filter((drift) => !allowlistedKeys.has(`${drift.column}:${drift.field}`));
}
