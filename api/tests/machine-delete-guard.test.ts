import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// An administrator removing a machine must also record its token hash, so this
// repo never deletes `machines` rows itself: it calls removeMachines from
// domain-db. Deleting a classroom cascades to its machines, so it is guarded too.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const SCANNED = ['api/src', 'api/scripts', 'scripts'];
const EMPTY_CLASSROOM = 'api/src/db/openpath-repos/classrooms.repo.ts';

const DELETIONS = [
  /\.delete\(\s*(?:\w+\.)?(?:machines|classrooms)\b/g,
  /\bdelete\s+from\s+(?:only\s+)?(?:public\.)?(?:\$\{\s*(?:\w+\.)?|["'])?(?:machines|classrooms)\b/gi,
  /\btruncate\b[^;\n]*\b(?:machines|classrooms)\b/gi,
  /\b(?:machines|classrooms)\s+as\s+(?!unknown\b)\w+\s*[,}]/g,
];

function findDeletions(source: string): number[] {
  return DELETIONS.flatMap((pattern) => [...source.matchAll(pattern)].map((match) => match.index));
}

/** Offsets of the body of a top-level exported function. */
function functionRange(source: string, name: string): [number, number] {
  const start = source.indexOf(`export async function ${name}(`);
  assert.notEqual(start, -1, `${name} should exist`);
  const end = source.indexOf('\nexport ', start + 1);
  return [start, end === -1 ? source.length : end];
}

function sourceFiles(directory: string): string[] {
  return readdirSync(path.join(repoRoot, directory), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(?:ts|js|mjs|sql)$/.test(file) && !file.includes('node_modules'))
    .map((file) => path.posix.join(directory, file.split(path.sep).join('/')));
}

describe('machine deletion guard', () => {
  test('recognises the ways of deleting machines', () => {
    for (const source of [
      'await openpathDb.delete(machines).where(eq(machines.id, id));',
      'tx\n  .delete(\n    schema.machines\n  )',
      'sql`DELETE FROM machines WHERE id = ${id}`',
      'sql`delete from ${machines} where false`',
      'TRUNCATE TABLE sessions, machines CASCADE',
      "import { machines as hosts } from '../openpath.js';",
      'await openpathDb.delete(classrooms);',
    ]) {
      assert.notDeepEqual(findDeletions(source), [], source);
    }
    for (const source of [
      'await openpathDb.delete(machineExemptions);',
      'DELETE FROM machine_exemptions',
      'openpathDb.select().from(machines)',
    ]) {
      assert.deepEqual(findDeletions(source), [], source);
    }
  });

  test('machines are only removed through domain-db', () => {
    const offenders: string[] = [];

    for (const file of SCANNED.flatMap(sourceFiles)) {
      const source = readFileSync(path.join(repoRoot, file), 'utf8');
      const range =
        file === EMPTY_CLASSROOM ? functionRange(source, 'deleteClassroomById') : undefined;
      let excused = 0;

      for (const offset of findDeletions(source)) {
        if (range && offset >= range[0] && offset < range[1] && excused === 0) {
          excused += 1;
          continue;
        }
        const line = source.slice(0, offset).split('\n').length;
        offenders.push(`${file}:${line.toString()}`);
      }
    }

    assert.deepEqual(offenders, []);
  });
});
