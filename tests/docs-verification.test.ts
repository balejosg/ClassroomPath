import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveRegressionPlan } from '../scripts/lib/regression-plan.mjs';
import { readProjectJson, runProjectCommand, readProjectText } from './helpers/ops-contracts.ts';

type PackageDefinition = {
  scripts?: Record<string, string>;
};

const currentFilePath = fileURLToPath(import.meta.url);
const testDir = dirname(currentFilePath);
const projectRoot = resolve(testDir, '..');
const verifyDocsScriptPath = resolve(projectRoot, 'scripts/verify-docs.mjs');

describe('docs verification contracts', () => {
  test('package and regression plans wire the maintained-doc verifier', () => {
    const packageJson = readProjectJson<PackageDefinition>('package.json');
    const ciPlan = resolveRegressionPlan('ci');

    assert.ok(existsSync(verifyDocsScriptPath), 'scripts/verify-docs.mjs should exist');
    assert.equal(packageJson.scripts?.['verify:docs'], 'node scripts/verify-docs.mjs');
    assert.ok(
      ciPlan.includes('tests/docs-verification.test.ts'),
      'CI regression should include docs-verification.test.ts'
    );
  });

  test('canonical index lists every maintained ADR explicitly', () => {
    const docsIndex = readProjectText('docs/INDEX.md');

    assert.ok(
      docsIndex.includes('docs/adr/0001-cross-system-mutation-ledger.md'),
      'docs/INDEX.md should link ADR 0001 explicitly'
    );
    assert.ok(
      docsIndex.includes('docs/adr/0002-release-risk-gating.md'),
      'docs/INDEX.md should link ADR 0002 explicitly'
    );
    assert.ok(
      docsIndex.includes('docs/evaluation/es/guia-evaluacion-centros.md'),
      'docs/INDEX.md should link the maintained Spanish evaluation guide explicitly'
    );
    assert.ok(
      docsIndex.includes('maintained Spanish exception'),
      'docs/INDEX.md should document the maintained Spanish exception'
    );
  });

  test('verify-docs passes for the maintained ClassroomPath doc set', () => {
    const result = runProjectCommand('node', ['scripts/verify-docs.mjs']);

    assert.equal(result.status, 0, result.stderr || result.stdout || 'verify-docs should pass');
  });

  test('verify-docs rejects non-ASCII in tracked docs and AGENTS files regardless of status', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'cp-verify-docs-'));

    try {
      mkdirSync(join(tempRoot, 'docs'), { recursive: true });
      mkdirSync(join(tempRoot, 'tests', 'fixtures'), { recursive: true });
      writeFileSync(join(tempRoot, 'docs', 'INDEX.md'), '# Index\n', 'utf-8');
      writeFileSync(join(tempRoot, 'docs', 'unmaintained.md'), 'caf\u00e9\n', 'utf-8');
      writeFileSync(join(tempRoot, 'AGENTS.md'), 'note \u2014 dash\n', 'utf-8');
      writeFileSync(join(tempRoot, 'tests', 'fixtures', 'fixture.md'), 'fixture \u00e9\n', 'utf-8');

      assert.equal(runProjectCommand('git', ['init', '-q'], { cwd: tempRoot }).status, 0);
      assert.equal(runProjectCommand('git', ['add', '-A'], { cwd: tempRoot }).status, 0);

      const result = runProjectCommand('node', [verifyDocsScriptPath], { cwd: tempRoot });

      assert.notEqual(result.status, 0, 'verify-docs should fail on non-ASCII docs');
      assert.match(result.stderr, /docs\/unmaintained\.md: expected ASCII-only/);
      assert.match(result.stderr, /AGENTS\.md: expected ASCII-only/);
      assert.doesNotMatch(result.stderr, /fixture\.md/);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
    }
  });

  test('test inventory lists every tests/**/*.test.ts file', () => {
    const inventory = readProjectText('docs/test-inventory.md');
    const testFiles = readdirSync(join(projectRoot, 'tests'), { recursive: true })
      .map((entry) => String(entry).replaceAll('\\', '/'))
      .filter((entry) => entry.endsWith('.test.ts'))
      .map((entry) => `tests/${entry}`);
    const missing = testFiles.filter((file) => {
      const relativeToTests = file.slice('tests/'.length);
      const basename = relativeToTests.split('/').pop() ?? relativeToTests;
      return !inventory.includes(relativeToTests) && !inventory.includes(basename);
    });

    assert.deepEqual(missing, [], 'docs/test-inventory.md should list every test file');
    assert.ok(
      inventory.includes('> Status: maintained'),
      'docs/test-inventory.md should declare maintained status'
    );
  });
});
