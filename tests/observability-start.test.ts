import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { extractShellFunction } from './helpers/ops-contracts.ts';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const START_SCRIPT = join(PROJECT_ROOT, 'scripts/start-observability.sh');
const SECRET = 'super-secret-observability-token';
const FAKE_IMAGE = 'otel/opentelemetry-collector-contrib@sha256:fakeimage';

interface Sandbox {
  root: string;
  appDir: string;
  script: string;
  envFile: string;
  dockerLog: string;
  binDir: string;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, { mode: 0o755 });
  chmodSync(path, 0o755);
}

function createSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'obs-start-'));
  const appDir = join(root, 'app');
  const binDir = join(root, 'bin');
  const dockerLog = join(root, 'docker.log');
  mkdirSync(join(appDir, 'scripts'), { recursive: true });
  mkdirSync(join(appDir, 'docker/observability'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const script = join(appDir, 'scripts/start-observability.sh');
  copyFileSync(START_SCRIPT, script);
  chmodSync(script, 0o755);
  for (const file of [
    'docker-compose.yml',
    'docker-compose.metrics.yml',
    'docker-compose.journald.yml',
    'collector.yaml',
    'log-filter.generated.yaml',
    'metrics.yaml',
  ]) {
    copyFileSync(
      join(PROJECT_ROOT, 'docker/observability', file),
      join(appDir, 'docker/observability', file)
    );
  }
  const envFile = join(root, 'observability.env');
  writeFileSync(
    envFile,
    [
      'OBSERVABILITY_OTLP_ENDPOINT=http://collector.invalid:4318',
      'OBSERVABILITY_OTLP_USER=smoke-user',
      `OBSERVABILITY_OTLP_TOKEN=${SECRET}`,
      'OBSERVABILITY_ENVIRONMENT=staging',
      '',
    ].join('\n'),
    { mode: 0o600 }
  );

  writeExecutable(
    join(binDir, 'docker'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$DOCKER_LOG"
cmd="$1"
case "$cmd" in
  volume)
    if [ "$2" = "inspect" ]; then
      if [ -n "\${DOCKER_MISSING_VOLUME:-}" ] && [[ "$*" == *"$DOCKER_MISSING_VOLUME"* ]]; then
        exit 1
      fi
      exit 0
    fi
    exit 0
    ;;
  image)
    if [ "$2" = "inspect" ]; then
      if [ "\${DOCKER_IMAGE_PRESENT:-0}" = "1" ]; then exit 0; else exit 1; fi
    fi
    exit 0
    ;;
  pull)
    if [ -n "\${DOCKER_PULL_SLEEP:-}" ]; then sleep "$DOCKER_PULL_SLEEP"; fi
    if [ "\${DOCKER_FAIL_PULL:-0}" = "1" ]; then exit 1; fi
    exit 0
    ;;
  run)
    exit 0
    ;;
  inspect)
    if [[ "$*" == *"{{.Image}}"* ]]; then echo "gateway-image-id"; exit 0; fi
    if [[ "$*" == *"{{.State.Status}}"* ]]; then echo "running true 0"; exit 0; fi
    echo "container123"
    exit 0
    ;;
  compose)
    if [[ "$*" == *"config --images"* ]]; then
      if [ "\${DOCKER_FAIL_COMPOSE_CONFIG:-0}" = "1" ]; then
        echo "compose config rejected the environment file" >&2
        exit 1
      fi
      echo "${FAKE_IMAGE}"
      exit 0
    fi
    if [[ "$*" == *" validate "* ]]; then
      if [ "\${DOCKER_FAIL_VALIDATE:-0}" = "1" ]; then exit 1; fi
      exit 0
    fi
    if [[ "$*" == *"ps -q collector"* ]]; then echo "container123"; exit 0; fi
    exit 0
    ;;
esac
exit 0
`
  );

  writeExecutable(
    join(binDir, 'df'),
    `#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n'
printf 'overlay %s %s 90000000 10%% /\\n' "\${DF_TOTAL:-100000000}" "\${DF_USED:-10000000}"
`
  );

  return { root, appDir, script, envFile, dockerLog, binDir };
}

function cleanEnv(sandbox: Sandbox, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('OBSERVABILITY_') ||
      key === 'APP_DIR' ||
      key === 'CLASSROOMPATH_DEPLOY_ROOT'
    ) {
      delete env[key];
    }
  }
  return {
    ...env,
    PATH: `${sandbox.binDir}:${process.env.PATH ?? ''}`,
    DOCKER_LOG: sandbox.dockerLog,
    OBSERVABILITY_JOURNALD_SOCKET: '/nonexistent-observability-journald.socket',
    ...overrides,
  };
}

function runStart(
  sandbox: Sandbox,
  overrides: Record<string, string> = {}
): SpawnSyncReturns<string> {
  return spawnSync('bash', [sandbox.script], {
    env: cleanEnv(sandbox, overrides),
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function cleanupSandbox(sandbox: Sandbox): void {
  rmSync(sandbox.root, { recursive: true, force: true });
}

function deployFunction(relativePath: string): string {
  return extractShellFunction(
    readFileSync(join(PROJECT_ROOT, relativePath), 'utf8'),
    'start_observability_after_deploy'
  );
}

function runDeployWrapper(
  sandbox: Sandbox,
  relativePath: string,
  overrides: Record<string, string> = {},
  input = ''
): SpawnSyncReturns<string> {
  const fn = deployFunction(relativePath);
  const wrapper = [
    'set -Eeuo pipefail',
    `APP_DIR=${JSON.stringify(sandbox.appDir)}`,
    'log_info() { printf "INFO %s\\n" "$*"; }',
    'log_warn() { printf "WARN %s\\n" "$*"; }',
    "trap 'echo ERR_TRAP; exit 99' ERR",
    fn,
    'start_observability_after_deploy',
    'echo "DEPLOY_OK"',
  ].join('\n');
  return spawnSync('bash', ['-c', wrapper], {
    env: cleanEnv(sandbox, overrides),
    input,
    encoding: 'utf8',
    timeout: 20_000,
  });
}

test('start script skips without configuration and prints no credential', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  rmSync(sandbox.envFile);
  const missing = runStart(sandbox);
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(`${missing.stdout}${missing.stderr}`, /not configured/i);
  assert.equal(
    existsSync(sandbox.dockerLog) ? readFileSync(sandbox.dockerLog, 'utf8').trim() : '',
    ''
  );

  writeFileSync(
    sandbox.envFile,
    [
      'OBSERVABILITY_OTLP_ENDPOINT=http://collector.invalid:4318',
      'OBSERVABILITY_OTLP_USER=smoke-user',
      'OBSERVABILITY_OTLP_TOKEN=',
      'OBSERVABILITY_ENVIRONMENT=staging',
      '',
    ].join('\n')
  );
  const empty = runStart(sandbox);
  assert.equal(empty.status, 0, empty.stderr);
  assert.match(`${empty.stdout}${empty.stderr}`, /not configured/i);
});

test('start script starts a configured Collector without exposing the token', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Observability Collector is running/);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(SECRET));

  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.match(log, /compose .*config --images/u);
  assert.doesNotMatch(log, /(?:^|\s)pull(?:\s|$)/mu, 'image already present must not be pulled');
  assert.match(
    log,
    new RegExp(
      `compose --env-file \\S+ --project-name classroompath-observability --project-directory \\S+ -f \\S+ run --rm --no-deps -T collector validate --config /etc/otelcol-contrib/collector\\.yaml --config /etc/otelcol-contrib/log-filter\\.generated\\.yaml --feature-gates=stanza\\.synchronousLogEmitter`,
      'u'
    )
  );
  assert.match(log, /compose --env-file .* up -d --force-recreate/u);
  assert.match(log, /compose --env-file .* ps -q collector/u);
  assert.match(log, /inspect --format \{\{\.State\.Status\}\}/u);
  assert.match(log, /--entrypoint \/bin\/sh gateway-image-id/u);
  assert.ok(!log.includes(SECRET));
});

test('start script pulls the image only when it is missing, using the Compose image', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '0',
    OBSERVABILITY_SETTLE_SECONDS: '0',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.match(log, /compose .*config --images/u);
  assert.match(log, new RegExp(`pull ${FAKE_IMAGE.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u'));
});

test('start script accepts quoted and unquoted values in observability.env', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  writeFileSync(
    sandbox.envFile,
    [
      'OBSERVABILITY_OTLP_ENDPOINT="http://collector.invalid:4318"',
      `OBSERVABILITY_OTLP_USER='smoke-user'`,
      `OBSERVABILITY_OTLP_TOKEN=${SECRET}`,
      'OBSERVABILITY_ENVIRONMENT=staging',
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Observability Collector is running/);
  assert.ok(!`${result.stdout}${result.stderr}`.includes(SECRET));
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.match(
    log,
    new RegExp(`compose --env-file ${sandbox.envFile.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}`, 'u')
  );
});

test('start script reports a malformed observability.env clearly', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    DOCKER_FAIL_COMPOSE_CONFIG: '1',
  });
  assert.notEqual(result.status, 0);
  assert.match(
    `${result.stdout}${result.stderr}`,
    /(?:Compose|environment file).*(?:invalid|unable|failed|rejected|read)/iu
  );
  assert.ok(!`${result.stdout}${result.stderr}`.includes(SECRET));
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.ok(!log.includes(' pull '));
  assert.ok(!log.includes(' validate '));
});

test('start script fails cleanly when a log volume is missing', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_MISSING_VOLUME: 'classroompath-staging_gateway-logs',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Required log volume not found/u);
  assert.ok(!readFileSync(sandbox.dockerLog, 'utf8').includes(' pull '));
});

test('start script refuses to start when the disk threshold would be crossed', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '0',
    DF_TOTAL: '1000000',
    DF_USED: '400000',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Not enough disk/u);
  assert.ok(!readFileSync(sandbox.dockerLog, 'utf8').includes(' pull '));
});

test('start script fails cleanly when the image cannot be pulled', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, { DOCKER_IMAGE_PRESENT: '0', DOCKER_FAIL_PULL: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Failed to pull/u);
  assert.ok(!readFileSync(sandbox.dockerLog, 'utf8').includes(' validate '));
});

test('start script fails cleanly on invalid Collector configuration', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    DOCKER_FAIL_VALIDATE: '1',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /configuration is invalid/u);
  assert.ok(!readFileSync(sandbox.dockerLog, 'utf8').includes(' up -d '));
});

test('start script is bounded by the total timeout', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '0',
    DOCKER_PULL_SLEEP: '2',
    OBSERVABILITY_START_TIMEOUT_SECONDS: '1',
  });
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /exceeded 1s/u);
  assert.ok(!readFileSync(sandbox.dockerLog, 'utf8').includes(' validate '));
});

test('the deploy final phase always returns 0 under errexit and the ERR trap', (t) => {
  for (const relativePath of [
    'scripts/deploy-staging-remote.sh',
    'scripts/deploy-production-remote.sh',
  ]) {
    const sandbox = createSandbox();
    t.after(() => cleanupSandbox(sandbox));
    const script = join(sandbox.appDir, 'scripts/start-observability.sh');
    writeFileSync(script, '#!/usr/bin/env bash\nexit 1\n', { mode: 0o755 });

    const failed = runDeployWrapper(sandbox, relativePath);
    assert.equal(failed.status, 0, `${relativePath}: ${failed.stderr}`);
    assert.match(failed.stdout, /DEPLOY_OK/u);
    assert.match(failed.stdout, /WARN Observability startup failed/u);
    assert.ok(!failed.stdout.includes('ERR_TRAP'));

    rmSync(script);
    const missing = runDeployWrapper(sandbox, relativePath);
    assert.equal(missing.status, 0, `${relativePath}: ${missing.stderr}`);
    assert.match(missing.stdout, /DEPLOY_OK/u);
    assert.ok(!missing.stdout.includes('ERR_TRAP'));
  }
});

test('the deploy final phase isolates stdin and is wired after the runtime phase', (t) => {
  for (const relativePath of [
    'scripts/deploy-staging-remote.sh',
    'scripts/deploy-production-remote.sh',
  ]) {
    const sandbox = createSandbox();
    t.after(() => cleanupSandbox(sandbox));
    const callFile = join(sandbox.root, 'called.txt');
    const script = join(sandbox.appDir, 'scripts/start-observability.sh');
    writeFileSync(
      script,
      `#!/usr/bin/env bash
read -r line || line=EOF
printf '%s\\n' "$line" > ${JSON.stringify(callFile)}
exit 0
`,
      { mode: 0o755 }
    );
    const result = runDeployWrapper(sandbox, relativePath, {}, 'SENTINEL\n');
    assert.equal(result.status, 0, `${relativePath}: ${result.stderr}`);
    assert.match(result.stdout, /DEPLOY_OK/u);
    assert.equal(readFileSync(callFile, 'utf8').trim(), 'EOF');

    const content = readFileSync(join(PROJECT_ROOT, relativePath), 'utf8');
    assert.match(content, /start_observability_after_deploy\(\) \{/u);
    assert.match(content, /start_observability_after_deploy$/mu);
    const fn = deployFunction(relativePath);
    assert.match(fn, /\$APP_DIR\/scripts\/start-observability\.sh/u);
    assert.match(fn, /<\/dev\/null/u);
    assert.match(fn, /return 0$/mu);
  }
});

test('the deploy final phase is the last phase after the runtime phase', () => {
  for (const [relativePath, runtimePhase] of [
    ['scripts/deploy-staging-remote.sh', 'execute_staging_runtime'],
    ['scripts/deploy-production-remote.sh', 'execute_production_runtime'],
  ] as const) {
    const content = readFileSync(join(PROJECT_ROOT, relativePath), 'utf8');
    const phaseBlock = content.slice(content.lastIndexOf('run_remote_deploy_phases \\'));
    const runtimeIndex = phaseBlock.lastIndexOf(`  ${runtimePhase}`);
    const observabilityIndex = phaseBlock.lastIndexOf('  start_observability_after_deploy');
    assert.ok(runtimeIndex >= 0, `${relativePath} must run ${runtimePhase}`);
    assert.ok(observabilityIndex > runtimeIndex, `${relativePath} must run observability last`);
    assert.equal(
      phaseBlock.split('start_observability_after_deploy').length - 1,
      1,
      `${relativePath} must run observability once`
    );
  }
});

test('a failing runtime phase stops the deploy before observability under errexit and ERR trap', (t) => {
  for (const [runtimePhase, expectedOutput] of [
    ['execute_staging_runtime', 'execute'],
    ['execute_production_runtime', 'execute'],
  ] as const) {
    const sandbox = createSandbox();
    t.after(() => cleanupSandbox(sandbox));
    const marker = join(sandbox.root, 'observability-called');
    const script = [
      'set -Eeuo pipefail',
      "trap 'echo ERR_TRAP; exit 42' ERR",
      `source ${JSON.stringify(join(PROJECT_ROOT, 'scripts/lib/remote-bootstrap.sh'))}`,
      `${runtimePhase}() { echo ${expectedOutput}; return 1; }`,
      `start_observability_after_deploy() { touch ${JSON.stringify(marker)}; }`,
      `run_remote_deploy_phases ${runtimePhase} start_observability_after_deploy`,
      'echo SHOULD_NOT_REACH',
    ].join('\n');
    const result = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, runtimePhase);
    assert.match(result.stdout, /execute/u);
    assert.match(result.stdout, /ERR_TRAP/u);
    assert.doesNotMatch(result.stdout, /SHOULD_NOT_REACH/u);
    assert.equal(existsSync(marker), false);
  }
});

test('every start failure leaves the deployment wrapper successful', (t) => {
  const failures: Array<Record<string, string>> = [
    { DOCKER_MISSING_VOLUME: 'classroompath-staging_api-logs' },
    { DOCKER_IMAGE_PRESENT: '0', DF_TOTAL: '1000000', DF_USED: '400000' },
    { DOCKER_IMAGE_PRESENT: '0', DOCKER_FAIL_PULL: '1' },
    { DOCKER_IMAGE_PRESENT: '1', DOCKER_FAIL_VALIDATE: '1' },
    {
      DOCKER_IMAGE_PRESENT: '0',
      DOCKER_PULL_SLEEP: '2',
      OBSERVABILITY_START_TIMEOUT_SECONDS: '1',
    },
  ];
  for (const overrides of failures) {
    const sandbox = createSandbox();
    t.after(() => cleanupSandbox(sandbox));
    const result = runDeployWrapper(sandbox, 'scripts/deploy-production-remote.sh', overrides);
    assert.equal(result.status, 0, `${JSON.stringify(overrides)}: ${result.stderr}`);
    assert.match(result.stdout, /DEPLOY_OK/u);
    assert.ok(!result.stdout.includes('ERR_TRAP'));
  }
});

function writeEnvWithPg(
  sandbox: Sandbox,
  pg: Partial<Record<'user' | 'password' | 'database', string>>
): void {
  const lines = [
    'OBSERVABILITY_OTLP_ENDPOINT=http://collector.invalid:4318',
    'OBSERVABILITY_OTLP_USER=smoke-user',
    `OBSERVABILITY_OTLP_TOKEN=${SECRET}`,
    'OBSERVABILITY_ENVIRONMENT=staging',
  ];
  if (pg.user !== undefined) lines.push(`OBSERVABILITY_PG_USER=${pg.user}`);
  if (pg.password !== undefined) lines.push(`OBSERVABILITY_PG_PASSWORD=${pg.password}`);
  if (pg.database !== undefined) lines.push(`OBSERVABILITY_PG_DATABASE=${pg.database}`);
  lines.push('');
  writeFileSync(sandbox.envFile, lines.join('\n'), { mode: 0o600 });
}

test('start script enables the metrics overlay only with all three PostgreSQL variables', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const pgUser = 'observability_monitor_test';
  const pgPassword = 'pg-password-secret-value';
  writeEnvWithPg(sandbox, {
    user: pgUser,
    password: pgPassword,
    database: 'classroompath',
  });
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Observability Collector is running/u);
  const output = `${result.stdout}${result.stderr}`;
  for (const secret of [SECRET, pgUser, pgPassword]) {
    assert.ok(!output.includes(secret), `output leaked ${secret}`);
  }
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  for (const secret of [SECRET, pgUser, pgPassword]) {
    assert.ok(!log.includes(secret), `docker arguments leaked ${secret}`);
  }
  const composeLines = log.split('\n').filter((line) => line.startsWith('compose '));
  assert.ok(composeLines.length >= 3);
  for (const line of composeLines) {
    assert.match(line, /-f \S*docker-compose\.yml/u);
    assert.match(line, /-f \S*docker-compose\.metrics\.yml/u);
  }
  assert.match(
    log,
    /validate --config \/etc\/otelcol-contrib\/collector\.yaml --config \/etc\/otelcol-contrib\/log-filter\.generated\.yaml --config \/etc\/otelcol-contrib\/metrics\.yaml --feature-gates=stanza\.synchronousLogEmitter/u
  );
});

test('start script keeps the logs-only setup unchanged when no PostgreSQL variables exist', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /Metrics disabled/u);
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.doesNotMatch(log, /docker-compose\.metrics\.yml/u);
  assert.doesNotMatch(log, /metrics\.yaml/u);
  assert.match(
    log,
    /validate --config \/etc\/otelcol-contrib\/collector\.yaml --config \/etc\/otelcol-contrib\/log-filter\.generated\.yaml --feature-gates=stanza\.synchronousLogEmitter/u
  );
});

test('start script adds the journald overlay when the journald socket exists', async (t) => {
  const sandbox = createSandbox();
  const socketPath = join(sandbox.root, 'journal.sock');
  const server = createServer();
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolvePromise());
  });
  t.after(async () => {
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    cleanupSandbox(sandbox);
  });

  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
    OBSERVABILITY_JOURNALD_SOCKET: socketPath,
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.match(log, /-f \S*docker-compose\.journald\.yml/u);
});

test('start script omits the journald overlay when the journald socket is absent', (t) => {
  const sandbox = createSandbox();
  t.after(() => cleanupSandbox(sandbox));
  const result = runStart(sandbox, {
    DOCKER_IMAGE_PRESENT: '1',
    OBSERVABILITY_SETTLE_SECONDS: '0',
    OBSERVABILITY_JOURNALD_SOCKET: '/nonexistent',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const log = readFileSync(sandbox.dockerLog, 'utf8');
  assert.doesNotMatch(log, /docker-compose\.journald\.yml/u);
});

test('start script warns only about missing PostgreSQL variable names and starts logs only', (t) => {
  for (const [pg, expectedMissing] of [
    [
      { user: 'observability_monitor_test' },
      ['OBSERVABILITY_PG_PASSWORD', 'OBSERVABILITY_PG_DATABASE'],
    ],
    [
      { user: 'observability_monitor_test', password: 'pg-password-secret-value' },
      ['OBSERVABILITY_PG_DATABASE'],
    ],
  ] as const) {
    const sandbox = createSandbox();
    t.after(() => cleanupSandbox(sandbox));
    writeEnvWithPg(sandbox, pg);
    const result = runStart(sandbox, {
      DOCKER_IMAGE_PRESENT: '1',
      OBSERVABILITY_SETTLE_SECONDS: '0',
    });
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    const output = `${result.stdout}${result.stderr}`;
    assert.match(output, /Metrics disabled: missing/u);
    for (const name of expectedMissing) {
      assert.ok(output.includes(name), `warning must name missing ${name}`);
    }
    for (const value of [SECRET, 'observability_monitor_test', 'pg-password-secret-value']) {
      assert.ok(!output.includes(value), `output leaked ${value}`);
    }
    const log = readFileSync(sandbox.dockerLog, 'utf8');
    assert.doesNotMatch(log, /docker-compose\.metrics\.yml/u);
    assert.doesNotMatch(log, /metrics\.yaml/u);
    assert.match(
      log,
      /validate --config \/etc\/otelcol-contrib\/collector\.yaml --config \/etc\/otelcol-contrib\/log-filter\.generated\.yaml --feature-gates=stanza\.synchronousLogEmitter/u
    );
    for (const value of [SECRET, 'observability_monitor_test', 'pg-password-secret-value']) {
      assert.ok(!log.includes(value), `docker arguments leaked ${value}`);
    }
  }
});
