import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

import { evaluateOperatorConfig, OPERATOR_CONFIG_VARS } from '../scripts/check-operator-config.mjs';
import {
  PLACEHOLDER_HOSTS,
  assertRealOperatorHost,
  isPlaceholderConfigValue,
  isPlaceholderHost,
  parseEnvText,
  readEnvFileIfPresent,
  readEnvLocalEntries,
} from '../scripts/lib/env-local.mjs';

// Mirrors the real operator vars needed for a full production promotion (staging + production +
// windows pre-promotion evidence), so tests can start from a known-complete baseline and remove
// individual keys to simulate gaps.
const COMPLETE_ENV = {
  CLASSROOMPATH_DEPLOY_ROOT: '/srv/classroompath',
  STAGING_HOST: 'staging-host.internal',
  STAGING_USER: 'deploy',
  STAGING_SSH_KEY: '~/.ssh/classroompath_staging',
  DEPLOY_USER: 'deploy',
  PRODUCTION_RECOVERY_SHA: 'a'.repeat(40),
  PRODUCTION_RECOVERY_SOURCE_ROOT: '/srv/classroompath-recovery-source',
  PROXMOX_SSH_ALIAS: 'proxmox-alias',
  PROXMOX_HOST: 'proxmox.internal',
  WINDOWS_RUNNER_VMID: '121',
};

test('evaluateOperatorConfig returns empty gaps for a complete env', () => {
  const gaps = evaluateOperatorConfig(COMPLETE_ENV);
  assert.deepEqual(gaps, []);
});

test('evaluateOperatorConfig reports every missing var in one pass, not just the first', () => {
  // Mirrors the T8 incident: PROXMOX_SSH_ALIAS, WINDOWS_RUNNER_VMID, and PROXMOX_HOST were all
  // missing but were discovered one-at-a-time across 3 failed deploy attempts.
  const env = { ...COMPLETE_ENV };
  delete (env as Record<string, string | undefined>).PROXMOX_SSH_ALIAS;
  delete (env as Record<string, string | undefined>).WINDOWS_RUNNER_VMID;
  delete (env as Record<string, string | undefined>).PROXMOX_HOST;

  const gaps = evaluateOperatorConfig(env);
  const names = gaps.map((gap) => gap.name).sort();

  assert.deepEqual(names, ['PROXMOX_HOST', 'PROXMOX_SSH_ALIAS', 'WINDOWS_RUNNER_VMID'].sort());
  assert.ok(gaps.every((gap) => gap.reason === 'missing'));
});

test('evaluateOperatorConfig flags an .example.invalid placeholder value', () => {
  const env = { ...COMPLETE_ENV, DEPLOY_USER: 'deploy' };
  const withPlaceholder = { ...env, STAGING_HOST: 'staging-host.example.invalid' };

  const gaps = evaluateOperatorConfig(withPlaceholder);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].name, 'STAGING_HOST');
  assert.equal(gaps[0].reason, 'placeholder');
});

test('evaluateOperatorConfig treats an empty-string value as missing, not placeholder', () => {
  const env = { ...COMPLETE_ENV, DEPLOY_USER: '' };

  const gaps = evaluateOperatorConfig(env);

  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].name, 'DEPLOY_USER');
  assert.equal(gaps[0].reason, 'missing');
});

test('OPERATOR_CONFIG_VARS declares a non-empty required-var set grouped by stage', () => {
  const required = OPERATOR_CONFIG_VARS.filter((entry) => entry.required);
  assert.ok(required.length > 0, 'expected at least one required operator var');

  for (const entry of OPERATOR_CONFIG_VARS) {
    assert.equal(typeof entry.name, 'string');
    assert.equal(typeof entry.stage, 'string');
    assert.equal(typeof entry.required, 'boolean');
    assert.equal(typeof entry.purpose, 'string');
    assert.ok(entry.purpose.length > 0);
  }

  const stages = new Set(OPERATOR_CONFIG_VARS.map((entry) => entry.stage));
  assert.ok(stages.has('staging'));
  assert.ok(stages.has('production'));
  assert.ok(stages.has('windows-evidence'));
  for (const name of ['PRODUCTION_RECOVERY_SHA', 'PRODUCTION_RECOVERY_SOURCE_ROOT']) {
    assert.equal(
      OPERATOR_CONFIG_VARS.find((entry) => entry.name === name)?.required,
      true,
      `${name} must be checked before promotion`
    );
  }
});

test('package.json exposes verify:operator-config script', () => {
  const packageJson = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
  assert.equal(
    packageJson.scripts['verify:operator-config'],
    'node scripts/check-operator-config.mjs'
  );
});

test('parseEnvText ignores comments/blank lines, preserves embedded equals, and strips only paired quotes', () => {
  const parsed = parseEnvText(
    [
      '# operator overrides',
      '',
      'STAGING_HOST="staging.internal"',
      "SINGLE_QUOTED='value'",
      'BASE64_VALUE=YWJjZA==',
      'URL_WITH_QUERY=https://example.test/path?x=1&y=2',
      "UNPAIRED_LEADING='foo",
      'UNPAIRED_TRAILING=foo"',
      `MISMATCHED='foo"`,
      '  SPACED_KEY  =  spaced value  ',
      'EMPTY_VALUE=',
      'NO_EQUALS_LINE',
      '',
    ].join('\n')
  );

  assert.deepEqual(parsed, {
    STAGING_HOST: 'staging.internal',
    SINGLE_QUOTED: 'value',
    BASE64_VALUE: 'YWJjZA==',
    URL_WITH_QUERY: 'https://example.test/path?x=1&y=2',
    UNPAIRED_LEADING: "'foo",
    UNPAIRED_TRAILING: 'foo"',
    MISMATCHED: `'foo"`,
    SPACED_KEY: 'spaced value',
    EMPTY_VALUE: '',
  });
});

test('readEnvLocalEntries returns {} for a missing file and parses an existing .env.local', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'classroompath-env-local-'));
  const missingPath = join(tempDir, 'missing.env');
  const envPath = join(tempDir, '.env.local');
  writeFileSync(envPath, 'STAGING_HOST="staging.internal"\nTOKEN=a=b=c\n', 'utf8');

  assert.deepEqual(readEnvLocalEntries(missingPath), {});
  assert.deepEqual(readEnvLocalEntries(envPath), {
    STAGING_HOST: 'staging.internal',
    TOKEN: 'a=b=c',
  });
});

test('readEnvFileIfPresent fills only absent keys and preserves existing values, including empty ones', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'classroompath-env-local-merge-'));
  const envPath = join(tempDir, '.env.local');
  writeFileSync(
    envPath,
    [
      'STAGING_HOST=from-file',
      'EMPTY_PRESENT=from-file',
      'ADDED_KEY="from-file"',
      'COMMENTED=#not-a-comment-strip',
      '',
    ].join('\n'),
    'utf8'
  );
  const original = {
    STAGING_HOST: 'from-env',
    EMPTY_PRESENT: '',
  };

  const merged = readEnvFileIfPresent(original, envPath);

  assert.equal(merged.STAGING_HOST, 'from-env');
  assert.equal(merged.EMPTY_PRESENT, '');
  assert.equal(merged.ADDED_KEY, 'from-file');
  assert.equal(merged.COMMENTED, '#not-a-comment-strip');
  assert.equal('ADDED_KEY' in original, false);
  assert.equal(
    readEnvFileIfPresent({ STAGING_HOST: '' }, join(tempDir, 'missing.env')).STAGING_HOST,
    ''
  );
});

test('isPlaceholderHost detects reserved .invalid hosts and accepts real hosts', () => {
  for (const host of [
    'staging-host.example.invalid',
    'X.EXAMPLE.INVALID',
    'foo.invalid',
    'invalid',
    '  foo.invalid  ',
  ]) {
    assert.equal(isPlaceholderHost(host), true, host);
  }
  for (const host of [
    '192.0.2.10',
    'staging.internal',
    'prod.eu',
    'staging.example.com',
    'invalid.example.com',
    '',
  ]) {
    assert.equal(isPlaceholderHost(host), false, host);
  }
});

test('isPlaceholderConfigValue also flags .example values but accepts real hosts', () => {
  for (const value of [
    'staging-host.example.invalid',
    'classroompath.example',
    'foo.example',
    'bar.invalid',
    'X.EXAMPLE.INVALID',
  ]) {
    assert.equal(isPlaceholderConfigValue(value), true, value);
  }
  for (const value of [
    'staging.internal',
    'prod.eu',
    '192.0.2.10',
    'staging.example.com',
    'notinvalid',
    '',
  ]) {
    assert.equal(isPlaceholderConfigValue(value), false, value);
  }
});

test('assertRealOperatorHost rejects empty and placeholder hosts and trims real hosts', () => {
  assert.match(PLACEHOLDER_HOSTS.STAGING, /\.example\.invalid$/);
  assert.throws(() => assertRealOperatorHost(''), /STAGING_HOST is required/u);
  assert.throws(() => assertRealOperatorHost('   '), /STAGING_HOST is required/u);
  assert.throws(
    () => assertRealOperatorHost('staging-host.example.invalid'),
    /STAGING_HOST resolved to placeholder host 'staging-host\.example\.invalid'/u
  );
  assert.throws(
    () =>
      assertRealOperatorHost('', {
        source: 'DEPLOY_HOST',
        missingMessage: 'DEPLOY_HOST custom missing',
      }),
    /DEPLOY_HOST custom missing/u
  );
  assert.throws(
    () =>
      assertRealOperatorHost('foo.invalid', {
        source: 'DEPLOY_HOST',
        placeholderMessage: (value) => `custom placeholder ${value}`,
      }),
    /custom placeholder foo\.invalid/u
  );
  assert.equal(assertRealOperatorHost('  staging.internal  '), 'staging.internal');
});
