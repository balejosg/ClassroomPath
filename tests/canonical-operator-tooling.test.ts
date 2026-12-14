import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop() as string, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    'git',
    ['-C', cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  ).trim();
}

function commitFile(cwd: string, name: string) {
  writeFileSync(join(cwd, name), `${name}\n`);
  git(cwd, 'add', '.');
  git(cwd, 'commit', '--quiet', '--no-verify', '-m', name);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'classroompath-canonical-tooling-'));
  tempDirs.push(root);
  const origin = join(root, 'origin.git');
  const operator = join(root, 'operator');
  const teammate = join(root, 'teammate');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
  execFileSync('git', ['init', '--quiet', '--initial-branch=main', operator]);
  git(operator, 'remote', 'add', 'origin', origin);
  mkdirSync(join(operator, 'scripts'));
  for (const script of ['require-canonical-operator-tooling.sh', 'require-main-branch.sh']) {
    cpSync(join(projectRoot, 'scripts', script), join(operator, 'scripts', script));
  }
  commitFile(operator, 'first');
  git(operator, 'push', '--quiet', 'origin', 'main');
  execFileSync('git', ['clone', '--quiet', origin, teammate]);
  return { operator, teammate };
}

function checkTooling(cwd: string) {
  return spawnSync('bash', ['scripts/require-canonical-operator-tooling.sh'], {
    cwd,
    encoding: 'utf8',
  });
}

test('operator tooling at origin/main is canonical', () => {
  const { operator } = createFixture();
  assert.equal(checkTooling(operator).status, 0);
});

test('a push to main after the promotion started does not invalidate its tooling', () => {
  const { operator, teammate } = createFixture();
  commitFile(teammate, 'second');
  git(teammate, 'push', '--quiet', 'origin', 'main');

  const result = checkTooling(operator);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /origin\/main has moved on/u);
});

test('operator tooling with unpushed commits is rejected', () => {
  const { operator } = createFixture();
  commitFile(operator, 'unpushed');

  const result = checkTooling(operator);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /operator tooling is not canonical origin\/main/u);
});

test('operator tooling that diverged from main is rejected', () => {
  const { operator, teammate } = createFixture();
  commitFile(teammate, 'second');
  git(teammate, 'push', '--quiet', 'origin', 'main');
  commitFile(operator, 'diverged');

  assert.notEqual(checkTooling(operator).status, 0);
});
