import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROVISION_SCRIPT = join(PROJECT_ROOT, 'scripts/provision-observability-db-user.sh');

interface Sandbox {
  root: string;
  appDir: string;
  script: string;
  envFile: string;
  configEnvFile: string;
  dockerLog: string;
  captureDir: string;
  binDir: string;
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, { mode: 0o755 });
  chmodSync(path, 0o755);
}

function createSandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'obs-provision-'));
  const appDir = join(root, 'app');
  const binDir = join(root, 'bin');
  const captureDir = join(root, 'captures');
  const dockerLog = join(root, 'docker.log');
  mkdirSync(join(appDir, 'scripts'), { recursive: true });
  mkdirSync(join(appDir, 'config'), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  mkdirSync(captureDir, { recursive: true });
  const script = join(appDir, 'scripts/provision-observability-db-user.sh');
  copyFileSync(PROVISION_SCRIPT, script);
  chmodSync(script, 0o755);
  const envFile = join(root, 'observability.env');
  writeFileSync(
    envFile,
    [
      '# kept comment',
      'OBSERVABILITY_OTLP_ENDPOINT=http://collector.invalid:4318',
      'OBSERVABILITY_OTLP_USER=smoke-user',
      'OBSERVABILITY_OTLP_TOKEN=observability-token',
      'OBSERVABILITY_ENVIRONMENT=staging',
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
  const configEnvFile = join(appDir, 'config/.env');
  writeFileSync(configEnvFile, 'DB_NAME=classroompath\n', { mode: 0o600 });

  writeExecutable(
    join(binDir, 'docker'),
    `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$DOCKER_LOG"
cmd="$1"
shift || true
case "$cmd" in
  inspect)
    if [[ "$*" == *"{{.State.Running}}"* ]]; then
      printf '%s\\n' "\${DOCKER_RUNNING:-true}"
      exit 0
    fi
    if [[ "$*" == *"NetworkSettings.Networks"* ]]; then
      printf '192.0.2.5 \\n'
      exit 0
    fi
    printf '192.0.2.5\\n'
    exit 0
    ;;
  exec)
    args=("$@")
    idx=0
    while [ "$idx" -lt "\${#args[@]}" ]; do
      case "\${args[$idx]}" in
        -i) idx=$((idx + 1)) ;;
        -e) idx=$((idx + 2)) ;;
        -*) idx=$((idx + 1)) ;;
        *) break ;;
      esac
    done
    idx=$((idx + 1))
    rest=("\${args[@]:$idx}")
    joined="\${rest[*]}"
    counter_file="$CAPTURE_DIR/counter"
    counter=0
    if [ -f "$counter_file" ]; then counter="$(cat "$counter_file")"; fi
    counter=$((counter + 1))
    printf '%s' "$counter" > "$counter_file"
    case "$joined" in
      *POSTGRES_USER*)
        printf 'postgres'
        exit 0
        ;;
      *PGPASSFILE*)
        cat > "$CAPTURE_DIR/verify-$counter.pgpass"
        printf 'stats|%s\\n' "\${VERIFY_STATS:-4}"
        printf 'leaks|%s\\n' "\${VERIFY_LEAKS:-0}"
        if [ "\${VERIFY_FAIL:-0}" = "1" ]; then
          printf 'verification failed\\n' >&2
          exit 1
        fi
        exit 0
        ;;
      *psql*)
        cat > "$CAPTURE_DIR/admin-$counter.sql"
        if [ "\${DOCKER_FAIL_ADMIN:-0}" = "1" ]; then
          cat "$CAPTURE_DIR/admin-$counter.sql" >&2
          exit 1
        fi
        exit 0
        ;;
      *)
        exit 0
        ;;
    esac
    ;;
esac
exit 0
`
  );

  return { root, appDir, script, envFile, configEnvFile, dockerLog, captureDir, binDir };
}

function cleanEnv(sandbox: Sandbox, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('OBSERVABILITY_') ||
      key === 'APP_DIR' ||
      key === 'POSTGRES_CONTAINER' ||
      key === 'DOCKER_LOG' ||
      key === 'CAPTURE_DIR'
    ) {
      delete env[key];
    }
  }
  return {
    ...env,
    APP_DIR: sandbox.appDir,
    POSTGRES_CONTAINER: 'cp-postgres',
    DOCKER_LOG: sandbox.dockerLog,
    CAPTURE_DIR: sandbox.captureDir,
    PATH: `${sandbox.binDir}:${process.env.PATH ?? ''}`,
    ...overrides,
  };
}

function runProvision(
  sandbox: Sandbox,
  overrides: Record<string, string> = {}
): SpawnSyncReturns<string> {
  return spawnSync('bash', [sandbox.script], {
    env: cleanEnv(sandbox, overrides),
    encoding: 'utf8',
    timeout: 20_000,
  });
}

function readCaptures(sandbox: Sandbox): { admin: string[]; verify: string[] } {
  const admin: string[] = [];
  const verify: string[] = [];
  for (const entry of readdirSync(sandbox.captureDir).sort()) {
    if (entry.startsWith('admin-')) {
      admin.push(readFileSync(join(sandbox.captureDir, entry), 'utf8'));
    } else if (entry.startsWith('verify-')) {
      verify.push(readFileSync(join(sandbox.captureDir, entry), 'utf8'));
    }
  }
  return { admin, verify };
}

function envValue(envText: string, key: string): string | undefined {
  for (const line of envText.split('\n')) {
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1);
  }
  return undefined;
}

test('provision script creates the role, stores the secret and verifies it', (t) => {
  const sandbox = createSandbox();
  t.after(() => rmSync(sandbox.root, { recursive: true, force: true }));
  writeFileSync(
    sandbox.envFile,
    `${readFileSync(sandbox.envFile, 'utf8')}export OBSERVABILITY_PG_USER="old-user"
OBSERVABILITY_PG_PASSWORD=old-password
OBSERVABILITY_PG_DATABASE=old_database
`,
    { mode: 0o600 }
  );
  const ownerBefore = statSync(sandbox.envFile).uid;
  const result = runProvision(sandbox);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const output = `${result.stdout}${result.stderr}`;
  assert.match(output, /provisioned/u);
  assert.match(output, /scripts\/start-observability\.sh/u);
  assert.doesNotMatch(output, /docker compose|docker restart|\bdocker\b/iu);

  const envText = readFileSync(sandbox.envFile, 'utf8');
  const password = envValue(envText, 'OBSERVABILITY_PG_PASSWORD');
  assert.ok(password);
  assert.match(password, /^[0-9a-f]{64}$/u);
  assert.equal(envValue(envText, 'OBSERVABILITY_PG_USER'), 'observability_monitor');
  assert.equal(envValue(envText, 'OBSERVABILITY_PG_DATABASE'), 'classroompath');
  assert.notEqual(password, 'old-password');
  assert.ok(envText.includes('# kept comment'));
  assert.ok(envText.includes('OBSERVABILITY_OTLP_TOKEN=observability-token'));
  assert.equal(envText.split('OBSERVABILITY_PG_USER=').length - 1, 1);
  assert.equal(envText.split('OBSERVABILITY_PG_PASSWORD=').length - 1, 1);
  assert.equal(envText.split('OBSERVABILITY_PG_DATABASE=').length - 1, 1);
  const mode = statSync(sandbox.envFile).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.equal(statSync(sandbox.envFile).uid, ownerBefore);

  for (const secret of [password, 'old-user', 'old-password', 'observability-token']) {
    assert.ok(!output.includes(secret), `output leaked ${secret}`);
  }

  const dockerLog = readFileSync(sandbox.dockerLog, 'utf8');
  assert.ok(!dockerLog.includes(password), 'docker arguments leaked the password');
  assert.doesNotMatch(dockerLog, /compose|restart|start /u);

  const captures = readCaptures(sandbox);
  assert.equal(captures.admin.length, 1);
  assert.equal(captures.verify.length, 1);
  const sql = captures.admin[0];
  const passwordIndex = sql.indexOf(password);
  assert.ok(passwordIndex > 0);
  assert.ok(sql.indexOf("SET log_statement = 'none'") < passwordIndex);
  assert.ok(sql.indexOf("SET log_min_error_statement = 'panic'") < passwordIndex);
  assert.match(
    sql,
    /CREATE ROLE observability_monitor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5/u
  );
  assert.match(
    sql,
    /ALTER ROLE observability_monitor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5 PASSWORD '/u
  );
  assert.match(sql, /ALTER ROLE observability_monitor SET statement_timeout = '5s';/u);
  assert.match(sql, /ALTER ROLE observability_monitor SET lock_timeout = '1s';/u);
  assert.match(sql, /ALTER ROLE observability_monitor SET default_transaction_read_only = on;/u);
  assert.match(sql, /GRANT pg_read_all_stats TO observability_monitor;/u);
  assert.equal((sql.match(/\bGRANT\b/gu) ?? []).length, 1, 'only pg_read_all_stats is granted');
  assert.equal(
    captures.verify[0].trim(),
    `192.0.2.5:5432:classroompath:observability_monitor:${password}`
  );
  assert.ok(!captures.verify[0].trim().includes('\n'));
});

test('provision script rotates the password on a second run without duplicating variables', (t) => {
  const sandbox = createSandbox();
  t.after(() => rmSync(sandbox.root, { recursive: true, force: true }));
  assert.equal(runProvision(sandbox).status, 0);
  const first = envValue(readFileSync(sandbox.envFile, 'utf8'), 'OBSERVABILITY_PG_PASSWORD');
  assert.equal(runProvision(sandbox).status, 0);
  const envText = readFileSync(sandbox.envFile, 'utf8');
  const second = envValue(envText, 'OBSERVABILITY_PG_PASSWORD');
  assert.ok(first && second && first !== second);
  assert.equal(envText.split('OBSERVABILITY_PG_PASSWORD=').length - 1, 1);
  assert.equal(envText.split('OBSERVABILITY_PG_USER=').length - 1, 1);
  assert.equal(envText.split('OBSERVABILITY_PG_DATABASE=').length - 1, 1);
  const directoryEntries = readdirSync(sandbox.root);
  assert.ok(!directoryEntries.some((entry) => entry.includes('.tmp.')), 'no temp file left');
});

test('provision script reads DB_NAME from config/.env when the environment has no database', (t) => {
  const sandbox = createSandbox();
  t.after(() => rmSync(sandbox.root, { recursive: true, force: true }));
  writeFileSync(sandbox.configEnvFile, 'DB_NAME="classroompath_db"\n');
  const result = runProvision(sandbox);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const envText = readFileSync(sandbox.envFile, 'utf8');
  assert.equal(envValue(envText, 'OBSERVABILITY_PG_DATABASE'), 'classroompath_db');
  const captures = readCaptures(sandbox);
  assert.equal(captures.admin.length, 1);
  assert.match(captures.verify[0], /^192\.0\.2\.5:5432:classroompath_db:observability_monitor:/u);
});

test('provision script rejects missing inputs and unsafe identifiers', (t) => {
  const missingEnv = createSandbox();
  t.after(() => rmSync(missingEnv.root, { recursive: true, force: true }));
  rmSync(missingEnv.envFile);
  const missingEnvResult = runProvision(missingEnv);
  assert.notEqual(missingEnvResult.status, 0);
  assert.match(missingEnvResult.stderr, /Observability environment file not found/u);
  assert.equal(existsSync(missingEnv.dockerLog), false);

  const missingDb = createSandbox();
  t.after(() => rmSync(missingDb.root, { recursive: true, force: true }));
  rmSync(missingDb.configEnvFile);
  const missingDbResult = runProvision(missingDb, { OBSERVABILITY_PG_DATABASE: '' });
  assert.notEqual(missingDbResult.status, 0);
  assert.match(missingDbResult.stderr, /Database name not found/u);
  assert.equal(existsSync(missingDb.dockerLog), false);

  for (const badDatabase of ['bad-name', 'bad;drop', '1bad', 'bad db']) {
    const sandbox = createSandbox();
    t.after(() => rmSync(sandbox.root, { recursive: true, force: true }));
    const result = runProvision(sandbox, { OBSERVABILITY_PG_DATABASE: badDatabase });
    assert.notEqual(result.status, 0, badDatabase);
    assert.match(result.stderr, /Invalid database name/u);
    assert.equal(existsSync(sandbox.dockerLog), false);
  }

  const badContainer = createSandbox();
  t.after(() => rmSync(badContainer.root, { recursive: true, force: true }));
  const badContainerResult = runProvision(badContainer, {
    POSTGRES_CONTAINER: 'bad container',
  });
  assert.notEqual(badContainerResult.status, 0);
  assert.match(badContainerResult.stderr, /Invalid PostgreSQL container name/u);
  assert.equal(existsSync(badContainer.dockerLog), false);

  const stopped = createSandbox();
  t.after(() => rmSync(stopped.root, { recursive: true, force: true }));
  const stoppedResult = runProvision(stopped, { DOCKER_RUNNING: 'false' });
  assert.notEqual(stoppedResult.status, 0);
  assert.match(stoppedResult.stderr, /not running/u);
});

test('provision script refuses to continue when psql fails or the role can read tables', (t) => {
  const failedAdmin = createSandbox();
  t.after(() => rmSync(failedAdmin.root, { recursive: true, force: true }));
  const failedAdminResult = runProvision(failedAdmin, { DOCKER_FAIL_ADMIN: '1' });
  assert.notEqual(failedAdminResult.status, 0);
  const failedOutput = `${failedAdminResult.stdout}${failedAdminResult.stderr}`;
  assert.match(failedOutput, /\[REDACTED\]/u);
  assert.doesNotMatch(failedOutput, /[0-9a-f]{64}/u);
  assert.match(
    readFileSync(failedAdmin.envFile, 'utf8'),
    /OBSERVABILITY_OTLP_TOKEN=observability-token/u
  );
  assert.doesNotMatch(readFileSync(failedAdmin.envFile, 'utf8'), /OBSERVABILITY_PG_PASSWORD=/u);

  const leaking = createSandbox();
  t.after(() => rmSync(leaking.root, { recursive: true, force: true }));
  const leakingEnvBefore = readFileSync(leaking.envFile);
  const leakingResult = runProvision(leaking, { VERIFY_LEAKS: '1' });
  assert.notEqual(leakingResult.status, 0);
  assert.match(leakingResult.stderr, /can SELECT from 1 non-system table/u);
  assert.match(leakingResult.stderr, /password has changed/u);
  assert.match(leakingResult.stderr, /repeat scripts\/provision-observability-db-user\.sh/u);
  assert.deepEqual(readFileSync(leaking.envFile), leakingEnvBefore);
  const leakedSql = readCaptures(leaking).admin[0];
  const leakedPassword = /PASSWORD '([0-9a-f]{64})'/u.exec(leakedSql)?.[1];
  assert.ok(leakedPassword);
  assert.ok(!`${leakingResult.stdout}${leakingResult.stderr}`.includes(leakedPassword));

  const noStats = createSandbox();
  t.after(() => rmSync(noStats.root, { recursive: true, force: true }));
  const noStatsEnvBefore = readFileSync(noStats.envFile);
  const noStatsResult = runProvision(noStats, { VERIFY_STATS: '0' });
  assert.notEqual(noStatsResult.status, 0);
  assert.match(noStatsResult.stderr, /could not read pg_stat_database/u);
  assert.deepEqual(readFileSync(noStats.envFile), noStatsEnvBefore);

  const failedVerify = createSandbox();
  t.after(() => rmSync(failedVerify.root, { recursive: true, force: true }));
  const failedVerifyEnvBefore = readFileSync(failedVerify.envFile);
  const failedVerifyResult = runProvision(failedVerify, { VERIFY_FAIL: '1' });
  assert.notEqual(failedVerifyResult.status, 0);
  assert.match(failedVerifyResult.stderr, /Failed to verify the observability database role/u);
  assert.match(failedVerifyResult.stderr, /password has changed/u);
  assert.match(failedVerifyResult.stderr, /repeat scripts\/provision-observability-db-user\.sh/u);
  assert.deepEqual(readFileSync(failedVerify.envFile), failedVerifyEnvBefore);

  const previouslyConfigured = createSandbox();
  t.after(() => rmSync(previouslyConfigured.root, { recursive: true, force: true }));
  writeFileSync(
    previouslyConfigured.envFile,
    [
      '# kept comment',
      'OBSERVABILITY_OTLP_ENDPOINT=http://collector.invalid:4318',
      'OBSERVABILITY_OTLP_USER=smoke-user',
      'OBSERVABILITY_OTLP_TOKEN=observability-token',
      'OBSERVABILITY_ENVIRONMENT=staging',
      'OBSERVABILITY_PG_USER=observability_monitor',
      `OBSERVABILITY_PG_PASSWORD=${'a'.repeat(64)}`,
      'OBSERVABILITY_PG_DATABASE=classroompath',
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
  const previouslyConfiguredBefore = readFileSync(previouslyConfigured.envFile);
  const previouslyConfiguredResult = runProvision(previouslyConfigured, { VERIFY_LEAKS: '1' });
  assert.notEqual(previouslyConfiguredResult.status, 0);
  const previouslyConfiguredError = `${previouslyConfiguredResult.stdout}${previouslyConfiguredResult.stderr}`;
  assert.match(previouslyConfiguredError, /can SELECT from 1 non-system table/u);
  assert.match(previouslyConfiguredError, /password has changed/u);
  assert.match(previouslyConfiguredError, /observability\.env was left unchanged/u);
  assert.match(previouslyConfiguredError, /repeat scripts\/provision-observability-db-user\.sh/u);
  assert.deepEqual(readFileSync(previouslyConfigured.envFile), previouslyConfiguredBefore);
});
