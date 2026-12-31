import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { afterEach, describe, test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import { collectReleaseStatusEvidence } from '../scripts/lib/release-status-collector.mjs';
import { readProjectJson, readProjectText, sanitizeGitEnv } from './helpers/ops-contracts.ts';

type ReadonlyContract = {
  commands: string[];
  envKeys: string[];
  envCommand: string;
};

type WorkflowStepLike = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, unknown>;
  with?: Record<string, unknown>;
};

type WorkflowJobLike = {
  environment?: string | { name?: string };
  uses?: string;
  with?: Record<string, unknown>;
  steps?: WorkflowStepLike[];
  [key: string]: unknown;
};

type WorkflowLike = {
  jobs?: Record<string, WorkflowJobLike>;
};

const projectRoot = resolve(import.meta.dirname, '..');
const temporaryRoots: string[] = [];

const EXPECTED_COMMANDS = [
  'true',
  'uname -m',
  "cat '{root}/release-state/current-images.env'",
  "cat '{root}/release-state/deployment-phase.env'",
  'cat "{root}/release-state/current-images.env"',
  'cat "{root}/release-state/deployment-phase.env"',
  'test -f {root}/release-state/current-images.env && cat {root}/release-state/current-images.env',
  "test -r '{root}/release-state/current-images.env' && grep -q '^APP_SHA=' '{root}/release-state/current-images.env'",
  "test -f '{root}/release-state/current-images.env'",
  'classroompath-read smoke-release-state',
  'classroompath-read host-readiness linux/amd64',
  'classroompath-read host-readiness linux/arm64',
] as const;
const EXPECTED_ENV_KEYS = [
  'CP_BILLING_MODE',
  'CP_CLIENT_CANARY_ADMIN_TOKEN',
  'STRIPE_WEBHOOK_SECRET',
  'OPENPATH_LINUX_AGENT_VERSION',
  'OPENPATH_LINUX_AGENT_APT_SUITE',
] as const;
const EXPECTED_ENV_COMMAND =
  "grep '^{key}=' '{root}/app/config/.env' | sed 's/^{key}=//' | head -n1";
const PRODUCTION_JOBS = [
  ['deploy.yml', 'deploy-production'],
  ['deploy.yml', 'rollback-production'],
  ['deploy.yml', 'production-deploy-diagnostics'],
] as const;

function readContract(): ReadonlyContract {
  return readProjectJson<ReadonlyContract>('config/production-readonly-commands.json');
}

function contractCommandSet(root: string): Set<string> {
  const contract = readContract();
  const allowed = new Set<string>();
  for (const command of contract.commands) {
    allowed.add(command.replaceAll('{root}', root));
  }
  for (const key of contract.envKeys) {
    allowed.add(contract.envCommand.replaceAll('{root}', root).replaceAll('{key}', key));
  }
  return allowed;
}

function assertContractCommand(root: string, command: string, context: string): void {
  const allowed = contractCommandSet(root);
  assert.ok(
    allowed.has(command),
    `${context} sent a command missing from config/production-readonly-commands.json: ${command}`
  );
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temporaryRoots.push(dir);
  return dir;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, { encoding: 'utf8', mode: 0o755 });
  chmodSync(path, 0o755);
}

function writeFixtureFile(path: string, content: string): string {
  writeFileSync(path, content, 'utf8');
  return path;
}

function writeDeployTargets(dir: string): string {
  const path = join(dir, 'deploy-targets.json');
  writeFileSync(
    path,
    JSON.stringify({
      staging: {
        publicUrl: 'https://staging.example.test',
        canaryPublicUrl: 'https://staging.example.test',
        gatewayHealthUrl: 'https://staging.example.test/cp/health',
        readyUrl: 'https://staging.example.test/cp/ready',
        apiHealthUrl: 'https://staging.example.test/health',
        apiConfigUrl: 'https://staging.example.test/api/config',
        containerPlatform: 'linux/amd64',
      },
      production: {
        publicUrl: 'https://production.example.test',
        canaryPublicUrl: 'https://production.example.test',
        gatewayHealthUrl: 'https://production.example.test/cp/health',
        readyUrl: 'https://production.example.test/cp/ready',
        apiHealthUrl: 'https://production.example.test/health',
        apiConfigUrl: 'https://production.example.test/api/config',
        containerPlatform: 'linux/arm64',
      },
    }),
    'utf8'
  );
  return path;
}

function makeFakeSsh(dir: string, body: string): { binDir: string; logFile: string } {
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  const logFile = join(dir, 'ssh.log');
  writeFileSync(logFile, '', 'utf8');
  writeExecutable(
    join(binDir, 'ssh'),
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'last="${!#}"',
      'key=""',
      'previous=""',
      'for argument in "$@"; do',
      '  if [ "$previous" = "-i" ]; then key="$argument"; fi',
      '  previous="$argument"',
      'done',
      'printf \'%s\\t%s\\n\' "$key" "$last" >> "$FAKE_SSH_LOG"',
      body,
      '',
    ].join('\n')
  );
  return { binDir, logFile };
}

function readSshLog(logFile: string): Array<{ key: string; command: string }> {
  return readFileSync(logFile, 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const separator = line.indexOf('\t');
      assert.ok(separator >= 0, `malformed fake ssh log line: ${line}`);
      return { key: line.slice(0, separator), command: line.slice(separator + 1) };
    });
}

function productionCommandsFromLog(logFile: string, productionKey: string): string[] {
  return readSshLog(logFile)
    .filter((entry) => resolve(entry.key) === resolve(productionKey))
    .map((entry) => entry.command);
}

function assertNoDirectRemoteShell(script: string, context: string): void {
  const offending = script.split(/\r?\n/u).filter((rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) return false;
    return /(?:^|[;&|(]\s*|\$\()\s*(?:sudo\s+)?(?:ssh|scp)(?:\s|$)/u.test(line);
  });
  assert.deepEqual(
    offending,
    [],
    `${context} must use the shared github-actions-remote.sh helpers instead of direct ssh/scp`
  );
}

function normalizedEnvironment(job: WorkflowJobLike): string {
  if (typeof job.environment === 'string') return job.environment;
  if (job.environment && typeof job.environment === 'object') {
    return String(job.environment.name ?? '');
  }
  return '';
}

function workflowFiles(): string[] {
  return readdirSync(resolve(projectRoot, '.github/workflows'))
    .filter((entry) => /\.ya?ml$/u.test(entry))
    .sort()
    .map((entry) => `.github/workflows/${entry}`);
}

function actionFiles(): string[] {
  const actionsRoot = resolve(projectRoot, '.github/actions');
  return readdirSync(actionsRoot)
    .sort()
    .map((entry) => `.github/actions/${entry}/action.yml`)
    .filter((relativePath) => existsSync(resolve(projectRoot, relativePath)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripShellQuotes(token: string): string {
  if (
    token.length >= 2 &&
    ((token.startsWith('"') && token.endsWith('"')) ||
      (token.startsWith("'") && token.endsWith("'")))
  ) {
    return token.slice(1, -1);
  }
  return token;
}

function isCommentLineAt(script: string, index: number): boolean {
  const lineStart = script.lastIndexOf('\n', index - 1) + 1;
  return /^\s*#/u.test(script.slice(lineStart, index));
}

function extractShellCalls(script: string, functionName: string): string[][] {
  const calls: string[][] = [];
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_])${escapeRegExp(functionName)}(?![A-Za-z0-9_])`,
    'gu'
  );
  for (const match of script.matchAll(pattern)) {
    if (match.index === undefined || isCommentLineAt(script, match.index)) continue;
    let index = match.index + functionName.length;
    const args: string[] = [];
    let done = false;
    while (!done && index < script.length) {
      while (index < script.length) {
        if (script[index] === '\\') {
          if (script[index + 1] === '\n') {
            index += 2;
            continue;
          }
          if (script[index + 1] === '\r' && script[index + 2] === '\n') {
            index += 3;
            continue;
          }
        }
        if (script[index] === ' ' || script[index] === '\t' || script[index] === '\r') {
          index += 1;
          continue;
        }
        if (script[index] === '\n') {
          done = true;
          break;
        }
        break;
      }
      if (done || index >= script.length) break;
      const character = script[index];
      if (
        character === ')' ||
        character === ';' ||
        character === '&' ||
        character === '|' ||
        character === '>' ||
        character === '<'
      ) {
        break;
      }
      if (character === '"' || character === "'") {
        const quote = character;
        const tokenStart = index;
        index += 1;
        while (index < script.length) {
          if (quote === '"' && script[index] === '\\' && index + 1 < script.length) {
            index += 2;
            continue;
          }
          if (script[index] === quote) {
            index += 1;
            break;
          }
          index += 1;
        }
        args.push(script.slice(tokenStart, index));
        continue;
      }
      const tokenStart = index;
      while (index < script.length && !/[\s)'";&|<>]/u.test(script[index] ?? '')) {
        index += 1;
      }
      if (index === tokenStart) break;
      args.push(script.slice(tokenStart, index));
    }
    calls.push(args);
  }
  return calls;
}

function countFunctionOccurrences(script: string, functionName: string): number {
  const pattern = new RegExp(
    `(?<![A-Za-z0-9_])${escapeRegExp(functionName)}(?![A-Za-z0-9_])`,
    'gu'
  );
  let count = 0;
  for (const match of script.matchAll(pattern)) {
    if (match.index !== undefined && !isCommentLineAt(script, match.index)) count += 1;
  }
  return count;
}

function extractShellAssignments(script: string): Map<string, string> {
  const assignments = new Map<string, string>();
  const pattern = /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/gmu;
  for (const match of script.matchAll(pattern)) {
    const name = match[1];
    const value = match[2];
    if (!name || value === undefined) continue;
    assignments.set(name, stripShellQuotes(value.trim()));
  }
  return assignments;
}

function resolveShellToken(rawToken: string, assignments: Map<string, string>): string {
  let value = stripShellQuotes(rawToken);
  for (let depth = 0; depth < 10; depth += 1) {
    let changed = false;
    const next = value.replace(
      /\$\{([A-Za-z_][A-Za-z0-9_]*)([^}]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/gu,
      (
        full,
        bracedName: string | undefined,
        _modifier: string | undefined,
        plainName: string | undefined
      ) => {
        const name = bracedName || plainName || '';
        if (!assignments.has(name)) return full;
        changed = true;
        return assignments.get(name) ?? '';
      }
    );
    value = next;
    if (!changed) break;
  }
  return value;
}

function extractReadEnvKeys(
  script: string,
  options: { allowDynamicRemoteKey?: boolean } = {}
): string[] {
  const calls = extractShellCalls(script, 'github_actions_remote_read_env_key');
  const occurrences = countFunctionOccurrences(script, 'github_actions_remote_read_env_key');
  assert.equal(
    calls.length,
    occurrences,
    'every github_actions_remote_read_env_key call must be extractable'
  );
  const assignments = extractShellAssignments(script);
  return calls.map((args, index) => {
    assert.ok(
      args.length >= 5,
      `github_actions_remote_read_env_key call #${index + 1} must have at least 5 arguments`
    );
    const rawKey = stripShellQuotes(args[4] ?? '').trim();
    if (rawKey === '$REMOTE_KEY' || rawKey === '${REMOTE_KEY}') {
      assert.ok(
        options.allowDynamicRemoteKey,
        'dynamic $REMOTE_KEY is only allowed where every caller supplies remote-key'
      );
      return '$REMOTE_KEY';
    }
    const resolvedKey = resolveShellToken(rawKey, assignments).trim();
    assert.match(
      resolvedKey,
      /^[A-Za-z_][A-Za-z0-9_]*$/u,
      `github_actions_remote_read_env_key call #${index + 1} does not use a readable key`
    );
    return resolvedKey;
  });
}

let cachedRemoteSshFunctions: string[] | null = null;

function githubActionsRemoteSshFunctions(): string[] {
  if (cachedRemoteSshFunctions) return cachedRemoteSshFunctions;
  const source = readProjectText('scripts/lib/github-actions-remote.sh');
  const bodies = new Map<string, string>();
  const functionPattern = /^([A-Za-z_][A-Za-z0-9_]*)\(\)\s*\{([\s\S]*?)^\}/gmu;
  for (const match of source.matchAll(functionPattern)) {
    const name = match[1];
    const body = match[2];
    if (!name || body === undefined) continue;
    bodies.set(
      name,
      body
        .split(/\r?\n/u)
        .filter((line) => !line.trim().startsWith('#'))
        .join('\n')
    );
  }
  const sshFunctions = new Set<string>();
  for (const [name, body] of bodies) {
    if (/^\s*ssh(?:\s|$)/mu.test(body)) sshFunctions.add(name);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, body] of bodies) {
      if (sshFunctions.has(name)) continue;
      for (const candidate of sshFunctions) {
        const callPattern = new RegExp(`\\b${escapeRegExp(candidate)}\\b`, 'u');
        if (callPattern.test(body)) {
          sshFunctions.add(name);
          changed = true;
          break;
        }
      }
    }
  }
  cachedRemoteSshFunctions = [...sshFunctions].sort();
  return cachedRemoteSshFunctions;
}

const ALLOWED_REMOTE_SSH_FUNCTIONS = new Set([
  'github_actions_remote_ssh',
  'github_actions_remote_read_file',
  'github_actions_remote_read_env_key',
]);
const ALLOWED_READ_FILE_SUFFIXES = [
  '/release-state/current-images.env',
  '/release-state/deployment-phase.env',
];

function contractCommandMatches(command: string): boolean {
  const contract = readContract();
  return contract.commands.some((template) => {
    if (!template.includes('{root}')) return template === command;
    const pattern = template
      .split('{root}')
      .map((part) => escapeRegExp(part))
      .join('[^\\s\'"]+');
    return new RegExp(`^${pattern}$`, 'u').test(command);
  });
}

type ReadOnlyStepOptions = {
  allowDynamicRemoteKey?: boolean;
  allowStagingKeyCalls?: boolean;
};

function assertReadOnlyRemoteStep(
  script: string,
  context: string,
  options: ReadOnlyStepOptions = {}
): void {
  assertNoDirectRemoteShell(script, context);
  for (const name of githubActionsRemoteSshFunctions()) {
    if (ALLOWED_REMOTE_SSH_FUNCTIONS.has(name)) continue;
    const callPattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(name)}(?![A-Za-z0-9_])`, 'u');
    assert.ok(
      !callPattern.test(script),
      `${context} must not use ${name}; only contract-backed remote read helpers are allowed`
    );
  }

  const assignments = extractShellAssignments(script);
  for (const args of extractShellCalls(script, 'github_actions_remote_ssh')) {
    assert.ok(
      args.length >= 5,
      `${context} github_actions_remote_ssh call must provide an extractable remote command`
    );
    const remoteCommand = resolveShellToken(args[4] ?? '', assignments);
    assert.ok(
      contractCommandMatches(remoteCommand),
      `${context} sends remote command outside the read-only contract: ${remoteCommand}`
    );
  }

  for (const args of extractShellCalls(script, 'github_actions_remote_read_file')) {
    assert.ok(
      args.length >= 5,
      `${context} github_actions_remote_read_file call must provide an extractable path`
    );
    const keyArgument = resolveShellToken(args[0] ?? '', assignments);
    if (options.allowStagingKeyCalls && /staging/iu.test(keyArgument)) continue;
    const remotePath = resolveShellToken(args[4] ?? '', assignments);
    assert.ok(
      ALLOWED_READ_FILE_SUFFIXES.some((suffix) => remotePath.endsWith(suffix)) &&
        !remotePath.includes('staging-verification'),
      `${context} reads a file outside the read-only contract: ${remotePath}`
    );
  }

  const envKeyCalls = extractShellCalls(script, 'github_actions_remote_read_env_key');
  const keys = extractReadEnvKeys(script, {
    allowDynamicRemoteKey: options.allowDynamicRemoteKey ?? false,
  });
  assert.equal(
    keys.length,
    envKeyCalls.length,
    `${context} must extract one key for every github_actions_remote_read_env_key call`
  );
  const contract = readContract();
  for (const key of keys) {
    if (key === '$REMOTE_KEY') continue;
    assert.ok(
      contract.envKeys.includes(key),
      `${context} reads environment key outside the read-only contract: ${key}`
    );
  }
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('production read-only credential contract', () => {
  test('declares the closed command and environment-key contract', () => {
    const contract = readContract();

    assert.deepEqual([...contract.commands].sort(), [...EXPECTED_COMMANDS].sort());
    assert.deepEqual([...contract.envKeys].sort(), [...EXPECTED_ENV_KEYS].sort());
    assert.equal(contract.envCommand, EXPECTED_ENV_COMMAND);
  });

  test('only the three production writers use environment production', () => {
    const observed: string[] = [];
    for (const relativePath of workflowFiles()) {
      const workflow = parseYaml(readProjectText(relativePath)) as WorkflowLike;
      for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
        if (normalizedEnvironment(job) === 'production') {
          observed.push(`${relativePath}:${jobName}`);
        }
      }
    }

    assert.deepEqual(
      observed.sort(),
      PRODUCTION_JOBS.map(
        ([fileName, jobName]) => `.github/workflows/${fileName}:${jobName}`
      ).sort()
    );
  });

  test('all other jobs receiving DEPLOY_SSH_KEY stay inside the read-only command contract', () => {
    const contract = readContract();

    for (const relativePath of workflowFiles()) {
      const workflow = parseYaml(readProjectText(relativePath)) as WorkflowLike;
      for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
        const context = `${relativePath}:${jobName}`;
        const serialized = JSON.stringify(job);
        const isProductionWriter = normalizedEnvironment(job) === 'production';
        if (!isProductionWriter) {
          assert.ok(
            !serialized.includes('appleboy/ssh-action'),
            `${context} must not use appleboy/ssh-action outside the production environment`
          );
        }

        const receivesDeployKey =
          serialized.includes('secrets.DEPLOY_SSH_KEY') ||
          serialized.includes('secrets.DEPLOY_SSH_KEY_SECRET');
        if (!receivesDeployKey || isProductionWriter) continue;

        for (const step of job.steps ?? []) {
          const stepContext = `${context}:${step.name ?? 'unnamed step'}`;
          assert.ok(
            !String(step.uses ?? '').includes('appleboy/ssh-action'),
            `${stepContext} must not use appleboy/ssh-action`
          );
          assertReadOnlyRemoteStep(String(step.run ?? ''), stepContext, {
            allowStagingKeyCalls: true,
          });
          const remoteKey = step.with?.['remote-key'];
          if (typeof remoteKey === 'string' && remoteKey.length > 0) {
            assert.ok(
              contract.envKeys.includes(remoteKey),
              `${stepContext} reads remote-key ${remoteKey} outside the contract`
            );
          }
        }
      }
    }

    for (const relativePath of workflowFiles()) {
      const workflow = parseYaml(readProjectText(relativePath)) as WorkflowLike;
      for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
        for (const step of job.steps ?? []) {
          if (step.uses !== './.github/actions/read-canary-target-secret') continue;
          const remoteKey = step.with?.['remote-key'];
          assert.ok(
            typeof remoteKey === 'string' && contract.envKeys.includes(remoteKey),
            `${relativePath}:${jobName}:${step.name ?? 'unnamed step'} must use a contract remote-key input`
          );
        }
      }
    }

    for (const relativePath of actionFiles()) {
      const action = parseYaml(readProjectText(relativePath)) as {
        runs?: { steps?: Array<{ name?: string; run?: string }> };
      };
      const text = readProjectText(relativePath);
      assert.ok(
        !text.includes('appleboy/ssh-action'),
        `${relativePath} must not use appleboy/ssh-action`
      );
      const allowDynamicRemoteKey =
        relativePath === '.github/actions/read-canary-target-secret/action.yml';
      for (const step of action.runs?.steps ?? []) {
        assertReadOnlyRemoteStep(
          String(step.run ?? ''),
          `${relativePath}:${step.name ?? 'unnamed step'}`,
          { allowDynamicRemoteKey }
        );
      }
    }
  });

  test('step validator rejects remote calls outside the read-only contract', () => {
    const key = '~/.ssh/classroompath-production-release';
    assert.doesNotThrow(() =>
      assertReadOnlyRemoteStep(
        `github_actions_remote_ssh ${key} 22 deploy host "true"`,
        'valid ssh command'
      )
    );
    assert.doesNotThrow(() =>
      assertReadOnlyRemoteStep(
        [
          'production_release_state_path="${CLASSROOMPATH_DEPLOY_ROOT%/}/release-state/current-images.env"',
          `github_actions_remote_read_file ${key} 22 deploy host "$production_release_state_path"`,
        ].join('\n'),
        'valid read_file variable path'
      )
    );
    assert.doesNotThrow(() =>
      assertReadOnlyRemoteStep(
        `github_actions_remote_read_env_key ${key} 22 deploy host CP_BILLING_MODE`,
        'valid env key'
      )
    );

    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_ssh ${key} 22 deploy host "curl https://example.test"`,
          'bad order'
        ),
      /outside the read-only contract/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_ssh ${key} 22 deploy host "true; rm -rf x"`,
          'bad compound command'
        ),
      /outside the read-only contract/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_read_file ${key} 22 deploy host "/srv/classroompath/release-state/other.env"`,
          'bad path'
        ),
      /outside the read-only contract/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_read_file ${key} 22 deploy host "/srv/classroompath/release-state/staging-verification.env"`,
          'staging file'
        ),
      /outside the read-only contract/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_read_env_key ${key} 22 deploy host AWS_SECRET_ACCESS_KEY`,
          'bad key'
        ),
      /outside the read-only contract/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_read_env_key ${key} 22 deploy host "$UNREADABLE_KEY"`,
          'unreadable key'
        ),
      /readable key/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_file_size ${key} 22 deploy host /srv/classroompath/release-state/current-images.env`,
          'file_size'
        ),
      /must not use github_actions_remote_file_size/u
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          `github_actions_remote_sha256_file ${key} 22 deploy host /srv/classroompath/release-state/current-images.env`,
          'sha256_file'
        ),
      /must not use github_actions_remote_sha256_file/u
    );
    assert.doesNotThrow(() =>
      assertReadOnlyRemoteStep(
        'github_actions_remote_read_env_key "$SSH_KEY_PATH" "$TARGET_PORT" "$TARGET_USER" "$TARGET_HOST" "$REMOTE_KEY"',
        'read-canary-target-secret action',
        { allowDynamicRemoteKey: true }
      )
    );
    assert.throws(
      () =>
        assertReadOnlyRemoteStep(
          'github_actions_remote_read_env_key "$SSH_KEY_PATH" "$TARGET_PORT" "$TARGET_USER" "$TARGET_HOST" "$REMOTE_KEY"',
          'unapproved dynamic key'
        ),
      /dynamic \$REMOTE_KEY is only allowed/u
    );
  });

  test('describe-promotion receives only the read-only production key and contract helpers', () => {
    const workflow = parseYaml(
      readProjectText('.github/workflows/promote-current-staging-candidate.yml')
    ) as WorkflowLike;
    const job = workflow.jobs?.['describe-promotion'];
    assert.ok(job, 'workflow must define describe-promotion');
    const serialized = JSON.stringify(job);
    assert.ok(serialized.includes('secrets.DEPLOY_SSH_KEY'));
    assert.ok(!serialized.includes('PRODUCTION_TAG_DEPLOY_KEY'));
    for (const step of job.steps ?? []) {
      assertReadOnlyRemoteStep(
        String(step.run ?? ''),
        `describe-promotion:${step.name ?? 'step'}`,
        {
          allowStagingKeyCalls: true,
        }
      );
    }
    const describeStep = (job.steps ?? []).find((step) => step.name === 'Describe promotion');
    assert.match(String(describeStep?.run ?? ''), /scripts\/describe-promotion\.mjs/u);
  });

  test('ships no default DEPLOY_SSH_KEY fallback in the operator scripts', () => {
    for (const relativePath of [
      'scripts/verify-production-host-state.mjs',
      'scripts/check-operator-config.mjs',
      'scripts/preflight-production-promotion-target.sh',
      'scripts/verify-production-host-readiness.sh',
      'scripts/verify-production-promotion-ready.sh',
      'scripts/run-windows-ajax-direct.mjs',
      'scripts/lib/release-status-collector.mjs',
    ]) {
      assert.doesNotMatch(
        readProjectText(relativePath),
        /classroompath_deploy/u,
        `${relativePath} must not fall back to the retired local default key`
      );
    }
  });
});

describe('production remote scripts send only contract commands', () => {
  const deployRoot = '/srv/classroompath';
  const appSha = 'a'.repeat(40);
  const openpathSha = 'b'.repeat(40);
  const releaseId = 'c'.repeat(64);
  const contractSha = 'd'.repeat(64);

  function stagingCurrentImages(): string {
    return [
      `RELEASE_ID=${releaseId}`,
      `APP_SHA=${appSha}`,
      'IMAGE_SOURCE=release-candidate',
      'RC_RUN_ID=123',
      `OPENPATH_SHA=${openpathSha}`,
      `OPENPATH_CONTRACT_SHA256=${contractSha}`,
      '',
    ].join('\n');
  }

  function stagingVerification(): string {
    return [
      `STAGING_VERIFIED_APP_SHA=${appSha}`,
      'STAGING_VERIFICATION_STATE=success',
      'STAGING_VERIFIED_IMAGE_SOURCE=release-candidate',
      `STAGING_VERIFIED_RELEASE_ID=${releaseId}`,
      'STAGING_VERIFIED_RC_RUN_ID=123',
      `STAGING_VERIFIED_OPENPATH_SHA=${openpathSha}`,
      `STAGING_VERIFIED_OPENPATH_CONTRACT_SHA256=${contractSha}`,
      '',
    ].join('\n');
  }

  function makeScriptFixture(prefix: string) {
    const dir = makeTempDir(prefix);
    const productionKey = writeFixtureFile(join(dir, 'production-key'), 'production-key\n');
    const stagingKey = writeFixtureFile(join(dir, 'staging-key'), 'staging-key\n');
    const targetConfig = writeDeployTargets(dir);
    const stagingCurrentFile = writeFixtureFile(
      join(dir, 'staging-current-images.env'),
      stagingCurrentImages()
    );
    const stagingVerificationFile = writeFixtureFile(
      join(dir, 'staging-verification.env'),
      stagingVerification()
    );
    const baseEnv = sanitizeGitEnv({
      DEPLOY_HOST: 'production.example.test',
      DEPLOY_USER: 'deploy',
      DEPLOY_PORT: '22',
      DEPLOY_SSH_KEY: productionKey,
      STAGING_HOST: 'staging.example.test',
      STAGING_USER: 'deploy',
      STAGING_PORT: '22',
      STAGING_SSH_KEY: stagingKey,
      CLASSROOMPATH_DEPLOY_ROOT: deployRoot,
      CLASSROOMPATH_DEPLOY_TARGETS_FILE: targetConfig,
    });
    return {
      dir,
      productionKey,
      stagingKey,
      targetConfig,
      baseEnv,
      stagingCurrentFile,
      stagingVerificationFile,
    };
  }

  test('verify-production-host-readiness sends the fixed host-readiness order without a deploy root', () => {
    const fixture = makeScriptFixture('cp-host-readiness-');
    const fake = makeFakeSsh(fixture.dir, 'exit 0');
    const env: Record<string, string | undefined> = {
      ...fixture.baseEnv,
      PATH: `${fake.binDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fake.logFile,
    };
    delete env.CLASSROOMPATH_DEPLOY_ROOT;

    const result = spawnSync('bash', ['scripts/verify-production-host-readiness.sh'], {
      cwd: projectRoot,
      env,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fake.logFile, fixture.productionKey);
    assert.deepEqual(commands, ['classroompath-read host-readiness linux/arm64']);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'verify-production-host-readiness.sh');
    }
  });

  test('verify-production-host-readiness explains a 126 or 127 refusal', () => {
    for (const exitCode of [126, 127]) {
      const fixture = makeScriptFixture(`cp-host-readiness-${exitCode}-`);
      const fake = makeFakeSsh(fixture.dir, `exit ${exitCode}`);
      const env: Record<string, string | undefined> = {
        ...fixture.baseEnv,
        PATH: `${fake.binDir}:${process.env.PATH ?? ''}`,
        FAKE_SSH_LOG: fake.logFile,
      };
      delete env.CLASSROOMPATH_DEPLOY_ROOT;

      const result = spawnSync('bash', ['scripts/verify-production-host-readiness.sh'], {
        cwd: projectRoot,
        env,
        encoding: 'utf8',
      });

      assert.equal(result.status, exitCode, `${result.stdout}\n${result.stderr}`);
      assert.match(
        `${result.stdout}${result.stderr}`,
        /SSH key or server does not allow the classroompath-read host-readiness command/u
      );
    }
  });

  test('preflight-production-promotion-target sends only contract commands', () => {
    const fixture = makeScriptFixture('cp-target-preflight-');
    const fake = makeFakeSsh(
      fixture.dir,
      ['if [ "$last" = "uname -m" ]; then printf "aarch64\\n"; fi', 'exit 0'].join('\n')
    );
    const curlDir = join(fixture.dir, 'curl-bin');
    mkdirSync(curlDir, { recursive: true });
    writeExecutable(join(curlDir, 'curl'), '#!/usr/bin/env bash\nexit 0\n');
    const env = {
      ...fixture.baseEnv,
      PATH: `${fake.binDir}:${curlDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fake.logFile,
    };

    const result = spawnSync('bash', ['scripts/preflight-production-promotion-target.sh'], {
      cwd: projectRoot,
      env,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fake.logFile, fixture.productionKey);
    assert.ok(commands.includes('true'), JSON.stringify(commands));
    assert.ok(commands.includes('uname -m'), JSON.stringify(commands));
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'preflight-production-promotion-target.sh');
    }
  });

  test('preflight-current-staging-promotion sends only contract commands to production', () => {
    const fixture = makeScriptFixture('cp-staging-preflight-');
    const fake = makeFakeSsh(
      fixture.dir,
      [
        'if [[ "$last" == *"current-images.env"* ]]; then',
        `  cat '${fixture.stagingCurrentFile}'`,
        'elif [[ "$last" == *"staging-verification.env"* ]]; then',
        `  cat '${fixture.stagingVerificationFile}'`,
        'fi',
        'exit 0',
      ].join('\n')
    );
    const env = {
      ...fixture.baseEnv,
      PATH: `${fake.binDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fake.logFile,
    };

    const result = spawnSync('bash', ['scripts/preflight-current-staging-promotion.sh'], {
      cwd: projectRoot,
      env,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fake.logFile, fixture.productionKey);
    assert.deepEqual(commands, ['true']);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'preflight-current-staging-promotion.sh');
    }
  });

  test('verify-production-promotion-ready sends only contract commands', () => {
    const fixture = makeScriptFixture('cp-promotion-ready-');
    const fakeSsh = makeFakeSsh(
      fixture.dir,
      [
        'case "$last" in',
        '  "uname -m") printf "aarch64\\n" ;;',
        `  "cat /srv/classroompath/release-state/current-images.env") cat '${fixture.stagingCurrentFile}' ;;`,
        `  "cat /srv/classroompath/release-state/staging-verification.env") cat '${fixture.stagingVerificationFile}' ;;`,
        `  "cat '${deployRoot}/release-state/current-images.env'") printf 'APP_SHA=%s\\n' '${appSha}' ;;`,
        'esac',
        'exit 0',
      ].join('\n')
    );

    const binDir = join(fixture.dir, 'bin');
    writeExecutable(
      join(binDir, 'git'),
      [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'case "$*" in',
        `  *"fetch origin main"*) exit 0 ;;`,
        `  *"rev-parse origin/main"*) printf '%s\\n' '${appSha}'; exit 0 ;;`,
        `  *"rev-parse ${appSha}:upstream/openpath"*) printf '%s\\n' '${openpathSha}'; exit 0 ;;`,
        `  *"rev-parse v1.2.3:upstream/openpath"*) printf '%s\\n' '${openpathSha}'; exit 0 ;;`,
        '  "tag --sort=-creatordate") printf "v1.2.3\\n"; exit 0 ;;',
        `  *"show ${openpathSha}:firefox-extension/manifest.json"*) printf '{"version":"1.0.0"}\\n'; exit 0 ;;`,
        '  *"cat-file -e"*) exit 0 ;;',
        '  *) exit 0 ;;',
        'esac',
        '',
      ].join('\n')
    );
    writeExecutable(join(binDir, 'docker'), '#!/usr/bin/env bash\nexit 0\n');
    writeExecutable(
      join(binDir, 'node'),
      [
        `#!${process.execPath}`,
        "import { spawnSync } from 'node:child_process';",
        "import { mkdirSync, writeFileSync } from 'node:fs';",
        "import { basename, dirname, join } from 'node:path';",
        'const [scriptPath, ...args] = process.argv.slice(2);',
        "const scriptName = basename(String(scriptPath ?? ''));",
        "if (scriptName === 'deploy-targets.mjs') {",
        `  const result = spawnSync(${JSON.stringify(process.execPath)}, [scriptPath, ...args], { stdio: 'inherit', env: process.env });`,
        '  process.exit(result.status ?? 1);',
        '}',
        "if (scriptName === 'wait-for-release-candidate.mjs') {",
        "  const valueOf = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };",
        "  const outputFile = valueOf('--output-file');",
        "  const outputDir = valueOf('--output-dir');",
        "  const sha = valueOf('--sha');",
        "  const runId = valueOf('--run-id');",
        "  const releaseId = valueOf('--release-id');",
        '  writeFileSync(outputFile, [',
        `    'RELEASE_ID=' + releaseId,`,
        `    'APP_SHA=' + sha,`,
        `    'OPENPATH_SHA=' + ${JSON.stringify(openpathSha)},`,
        `    'OPENPATH_CONTRACT_SHA256=' + ${JSON.stringify(contractSha)},`,
        `    'CLASSROOMPATH_GATEWAY_IMAGE=ghcr.io/example/gateway@sha256:1',`,
        `    'CLASSROOMPATH_MIGRATIONS_IMAGE=ghcr.io/example/migrations@sha256:2',`,
        `    'OPENPATH_FIREFOX_ASSETS_IMAGE=ghcr.io/example/firefox@sha256:3',`,
        `    'OPENPATH_API_IMAGE=ghcr.io/example/api@sha256:4',`,
        `    'OPENPATH_VERSION=4.1.19',`,
        `    'OPENPATH_LINUX_AGENT_VERSION=4.1.19',`,
        `    'OPENPATH_LINUX_AGENT_APT_SUITE=stable',`,
        `    'CLASSROOMPATH_SPA_IMAGE=ghcr.io/example/spa@sha256:5',`,
        `    'CLASSROOMPATH_VERIFIER_IMAGE=ghcr.io/example/verifier@sha256:6',`,
        `    'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_VERSION=4.1.0',`,
        `    'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT=' + ${JSON.stringify(openpathSha)},`,
        `    'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_RELEASE_TAG=scripts-v4.1.0',`,
        `    'OPENPATH_WINDOWS_OFFLINE_TEMPLATE_SHA256=' + ${JSON.stringify('e'.repeat(64))},`,
        "    '',",
        "  ].join('\\n'));",
        '  mkdirSync(outputDir, { recursive: true });',
        "  writeFileSync(join(outputDir, 'classroompath-release-bundle.json'), '{}\\n');",
        "  writeFileSync(join(outputDir, 'openpath-promotion-contract.json'), '{}\\n');",
        "  process.stdout.write('release_bundle_run_id=' + runId + '\\n');",
        '  process.exit(0);',
        '}',
        "if (scriptName === 'verify-openpath-promotion-contract.mjs') {",
        "  process.stdout.write('exit 0\\n');",
        '  process.exit(0);',
        '}',
        "if (scriptName === 'release-risk-cli.mjs') {",
        '  const outputFile = process.env.GITHUB_OUTPUT;',
        "  if (outputFile) writeFileSync(outputFile, 'high_risk=false\\n', { flag: 'a' });",
        '  process.exit(0);',
        '}',
        'process.exit(0);',
        '',
      ].join('\n')
    );
    const env = {
      ...fixture.baseEnv,
      PATH: `${binDir}:${fakeSsh.binDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fakeSsh.logFile,
      GH_TOKEN: 'fixture-token',
    };

    const result = spawnSync('bash', ['scripts/verify-production-promotion-ready.sh'], {
      cwd: projectRoot,
      env,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fakeSsh.logFile, fixture.productionKey);
    assert.deepEqual(commands, [
      'uname -m',
      `test -f '${deployRoot}/release-state/current-images.env'`,
      `cat '${deployRoot}/release-state/current-images.env'`,
    ]);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'verify-production-promotion-ready.sh');
    }
  });

  test('verify-production-host-state sends only contract commands', () => {
    const fixture = makeScriptFixture('cp-host-state-');
    const fake = makeFakeSsh(
      fixture.dir,
      [
        'if [[ "$last" == *"current-images.env"* ]]; then',
        '  printf "APP_SHA=%s\\nOPENPATH_SHA=%s\\nOPENPATH_WINDOWS_OFFLINE_TEMPLATE_COMMIT=%s\\n" "$FAKE_APP_SHA" "$FAKE_OPENPATH_SHA" "$FAKE_OPENPATH_SHA"',
        'elif [[ "$last" == *"deployment-phase.env"* ]]; then',
        "  printf 'DEPLOYMENT_PHASE=COMMITTED\\nROLLBACK_ATTEMPTED=0\\n'",
        'fi',
        'exit 0',
      ].join('\n')
    );
    const env = {
      ...fixture.baseEnv,
      PATH: `${fake.binDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fake.logFile,
      FAKE_APP_SHA: appSha,
      FAKE_OPENPATH_SHA: openpathSha,
    };

    const result = spawnSync(
      process.execPath,
      [
        'scripts/verify-production-host-state.mjs',
        '--tag',
        'v1.2.3',
        '--app-sha',
        appSha,
        '--openpath-sha',
        openpathSha,
      ],
      { cwd: projectRoot, env, encoding: 'utf8' }
    );

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fake.logFile, fixture.productionKey);
    assert.deepEqual(commands, [
      `cat "${deployRoot}/release-state/current-images.env"`,
      `cat "${deployRoot}/release-state/deployment-phase.env"`,
    ]);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'verify-production-host-state.mjs');
    }
  });

  test('release-status-collector sends only contract commands', async () => {
    const fixture = makeScriptFixture('cp-release-status-');
    const productionCommands: string[] = [];
    const sha = appSha;
    const openpath = openpathSha;
    const runCommand = (command: string, args: string[]) => {
      if (command === 'git') {
        const line = args.join(' ');
        if (line === 'rev-parse HEAD') return sha;
        if (line === 'rev-parse origin/main') return sha;
        if (line === 'rev-parse HEAD:upstream/openpath') return openpath;
        if (line === 'remote get-url origin') {
          return 'https://github.com/example/ClassroomPath.git';
        }
        return '';
      }
      if (command === 'gh') return '';
      if (command === 'ssh') {
        const keyIndex = args.indexOf('-i');
        const key = keyIndex >= 0 ? args[keyIndex + 1] : '';
        const remoteCommand = String(args.at(-1) ?? '');
        if (key && resolve(key) === resolve(fixture.productionKey)) {
          productionCommands.push(remoteCommand);
        }
        if (remoteCommand.includes('staging-verification.env')) return stagingVerification();
        if (remoteCommand.includes('current-images.env')) return stagingCurrentImages();
        return '';
      }
      throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
    };

    await collectReleaseStatusEvidence({
      argv: ['--sha', sha, '--openpath-sha', openpath],
      env: {
        ...fixture.baseEnv,
        RELEASE_STATUS_TEST_MODE: '1',
      },
      runCommand: runCommand as never,
    });

    assert.deepEqual(productionCommands, [
      `test -f ${deployRoot}/release-state/current-images.env && cat ${deployRoot}/release-state/current-images.env`,
    ]);
    for (const command of productionCommands) {
      assertContractCommand(deployRoot, command, 'release-status-collector.mjs');
    }
  });

  test('github-actions-remote read functions send only contract commands', () => {
    const fixture = makeScriptFixture('cp-read-functions-');
    const fake = makeFakeSsh(fixture.dir, 'exit 0');
    const env = {
      ...fixture.baseEnv,
      PATH: `${fake.binDir}:${process.env.PATH ?? ''}`,
      FAKE_SSH_LOG: fake.logFile,
    };

    const readFile = spawnSync(
      'bash',
      [
        '-c',
        [
          'set -euo pipefail',
          'source scripts/lib/github-actions-remote.sh',
          'github_actions_remote_read_file "$1" 22 deploy production.example.test "$2"',
        ].join('\n'),
        'read-file-fixture',
        fixture.productionKey,
        `${deployRoot}/release-state/current-images.env`,
      ],
      { cwd: projectRoot, env, encoding: 'utf8' }
    );
    assert.equal(readFile.status, 0, readFile.stderr);

    for (const key of EXPECTED_ENV_KEYS) {
      const readKey = spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            'source scripts/lib/github-actions-remote.sh',
            'github_actions_remote_read_env_key "$1" 22 deploy production.example.test "$2"',
          ].join('\n'),
          'read-key-fixture',
          fixture.productionKey,
          key,
        ],
        { cwd: projectRoot, env, encoding: 'utf8' }
      );
      assert.equal(readKey.status, 0, readKey.stderr);
    }

    const commands = productionCommandsFromLog(fake.logFile, fixture.productionKey);
    assert.deepEqual(commands, [
      `cat '${deployRoot}/release-state/current-images.env'`,
      ...EXPECTED_ENV_KEYS.map(
        (key) => `grep '^${key}=' '${deployRoot}/app/config/.env' | sed 's/^${key}=//' | head -n1`
      ),
    ]);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'github-actions-remote.sh');
    }
  });

  test('describe-promotion canary check sends only contract commands to production', () => {
    const fixture = makeScriptFixture('cp-describe-canary-');
    const fakeSsh = makeFakeSsh(
      fixture.dir,
      [
        'if [[ "$last" == *"current-images.env"* ]]; then',
        `  cat '${fixture.stagingCurrentFile}'`,
        'fi',
        'exit 0',
      ].join('\n')
    );
    const binDir = join(fixture.dir, 'bin');
    writeExecutable(
      join(binDir, 'git'),
      "#!/usr/bin/env bash\nprintf 'api/src/server.ts\\n'\nexit 0\n"
    );
    const candidateOpenpathSha = 'e'.repeat(40);
    const result = spawnSync(
      process.execPath,
      ['scripts/prepromotion-fleet-soak.mjs', 'promotion', '--openpath-sha', candidateOpenpathSha],
      {
        cwd: projectRoot,
        env: {
          ...fixture.baseEnv,
          PATH: `${binDir}:${fakeSsh.binDir}:${process.env.PATH ?? ''}`,
          FAKE_SSH_LOG: fakeSsh.logFile,
        },
        encoding: 'utf8',
      }
    );

    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const commands = productionCommandsFromLog(fakeSsh.logFile, fixture.productionKey);
    assert.deepEqual(commands, [`cat "${deployRoot}/release-state/current-images.env"`]);
    for (const command of commands) {
      assertContractCommand(deployRoot, command, 'describe-promotion canary check');
    }
  });

  test('run-windows-ajax-direct production env command matches the read-only contract', () => {
    const script = readProjectText('scripts/run-windows-ajax-direct.mjs');
    const contract = readContract();
    assert.match(script, /CLASSROOMPATH_DEPLOY_ROOT/u);
    const expectedCommand = contract.envCommand
      .replaceAll('{root}', '${access.root}')
      .replaceAll('{key}', '${key}');
    assert.ok(
      script.includes(expectedCommand),
      `run-windows-ajax-direct must build the contract command: ${expectedCommand}`
    );
  });
});
