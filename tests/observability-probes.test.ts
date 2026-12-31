import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROBES_PATH = join(PROJECT_ROOT, 'docker/observability/probes.yaml');
const APPLY_SCRIPT = join(PROJECT_ROOT, 'scripts/apply-grafana-probes.mjs');
const SECRET_TOKEN = 'super-secret-probes-token-456';
const SM_DATASOURCE_UID = 'sm-ds-uid';

interface ProbesDocument {
  environments: string[];
  defaults: {
    timeout: string;
    followRedirects: boolean;
    basicMetricsOnly: boolean;
    alertSensitivity: string;
  };
  checks: Array<{
    job: string;
    path: string;
    probes: string[];
    frequency: Record<string, string>;
    expect: {
      status: number;
      requireHttps: boolean;
      bodyContains?: string;
      headerContains?: { name: string; value: string };
    };
  }>;
}

test('probe definitions match the agreed staging contract and describe production', () => {
  const document = parseYaml(readFileSync(PROBES_PATH, 'utf8')) as ProbesDocument;
  assert.deepEqual(document.environments, ['staging']);
  assert.deepEqual(document.defaults, {
    timeout: '10s',
    followRedirects: false,
    basicMetricsOnly: true,
    alertSensitivity: 'none',
  });
  assert.equal(document.checks.length, 2);
  const web = document.checks.find((check) => check.job === 'classroompath-web');
  const extension = document.checks.find((check) => check.job === 'classroompath-extension');
  assert.ok(web);
  assert.ok(extension);
  assert.equal(web.path, '/cp/ready');
  assert.deepEqual(web.probes, ['Spain', 'Paris']);
  assert.equal(web.frequency.staging, '5m');
  assert.equal(web.frequency.production, '2m');
  assert.equal(web.expect.status, 200);
  assert.equal(web.expect.requireHttps, true);
  assert.equal(web.expect.bodyContains, '"ready":true');

  assert.equal(extension.path, '/api/extensions/firefox/openpath.xpi');
  assert.deepEqual(extension.probes, ['Spain']);
  assert.equal(extension.frequency.staging, '10m');
  assert.equal(extension.frequency.production, '10m');
  assert.equal(extension.expect.status, 200);
  assert.equal(extension.expect.requireHttps, true);
  assert.deepEqual(extension.expect.headerContains, {
    name: 'Content-Type',
    value: 'application/x-xpinstall',
  });
});

async function createFakeGrafana(t: { after: (fn: () => void) => void }) {
  const state: any = {
    datasources: [
      { uid: 'prom', type: 'prometheus' },
      { uid: SM_DATASOURCE_UID, type: 'synthetic-monitoring-datasource' },
    ],
    probes: [
      { id: 11, name: 'Spain' },
      { id: 12, name: 'Paris' },
      { id: 13, name: 'Frankfurt' },
    ],
    checks: [] as any[],
    nextId: 100,
    tenantId: 42,
    writes: [] as string[],
    requests: [] as string[],
    rejectAddMessage: null as string | null,
  };

  function send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(body === undefined ? '' : JSON.stringify(body));
  }

  function withServerDefaults(check: any): any {
    return {
      ...check,
      tenantId: check.tenantId ?? state.tenantId,
      created: check.created ?? 1,
      modified: check.modified ?? 1,
      settings: {
        ...check.settings,
        http: {
          ipVersion: 'V4',
          headers: [],
          failIfBodyMatchesRegexp: [],
          failIfHeaderMatchesRegexp: [],
          ...check.settings?.http,
        },
      },
    };
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const method = request.method ?? 'GET';
    const path = url.pathname;
    state.requests.push(`${method} ${path}`);

    if (path === '/api/datasources' && method === 'GET') {
      send(response, 200, state.datasources);
      return;
    }
    const proxy = `/api/datasources/proxy/uid/${SM_DATASOURCE_UID}/sm`;
    if (path === `${proxy}/probe/list` && method === 'GET') {
      send(response, 200, state.probes);
      return;
    }
    if (path === `${proxy}/check/list` && method === 'GET') {
      send(response, 200, state.checks);
      return;
    }
    if (path === `${proxy}/check/add` && method === 'POST') {
      state.writes.push(`POST check/add ${body.job}`);
      if (state.rejectAddMessage) {
        send(response, 400, { message: state.rejectAddMessage });
        return;
      }
      const created = withServerDefaults({
        ...body,
        id: state.nextId,
        tenantId: state.tenantId,
      });
      state.nextId += 1;
      state.checks.push(created);
      send(response, 200, created);
      return;
    }
    if (path === `${proxy}/check/update` && method === 'POST') {
      state.writes.push(`POST check/update ${body.job}`);
      const index = state.checks.findIndex((entry: any) => entry.id === body.id);
      if (index < 0) {
        send(response, 404, { message: 'check not found' });
        return;
      }
      state.checks[index] = withServerDefaults({
        ...state.checks[index],
        ...body,
      });
      send(response, 200, state.checks[index]);
      return;
    }
    const deleteMatch = new RegExp(`^${proxy}/check/delete/(\\d+)$`, 'u').exec(path);
    if (deleteMatch && method === 'DELETE') {
      const id = Number(deleteMatch[1]);
      state.writes.push(`DELETE check/${String(id)}`);
      const index = state.checks.findIndex((entry: any) => entry.id === id);
      if (index < 0) {
        send(response, 404, { message: 'check not found' });
        return;
      }
      const [removed] = state.checks.splice(index, 1);
      send(response, 200, { msg: 'check deleted', checkId: removed.id });
      return;
    }
    send(response, 404, { message: `unhandled ${method} ${path}` });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      send(response, 500, { message: error instanceof Error ? error.message : String(error) });
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise<void>((resolvePromise) => server.once('listening', () => resolvePromise()));
  const port = (server.address() as AddressInfo).port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { state, url: `http://127.0.0.1:${String(port)}` };
}

function createTemp(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'obs-probes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeEnvFile(path: string, server: string, token = SECRET_TOKEN): void {
  writeFileSync(path, `GRAFANA_SERVER=${server}\nGRAFANA_TOKEN=${token}\n`, { mode: 0o600 });
}

function runProbes(args: string[]): Promise<{
  status: number | null;
  stdout: string;
  stderr: string;
}> {
  return new Promise((resolvePromise) => {
    const child = spawn(process.execPath, [APPLY_SCRIPT, ...args], {
      cwd: PROJECT_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 30_000);
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      resolvePromise({ status: 1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolvePromise({ status, stdout, stderr });
    });
  });
}

function assertNoSecret(result: { stdout: string; stderr: string }): void {
  assert.ok(!result.stdout.includes(SECRET_TOKEN), 'stdout printed the Grafana token');
  assert.ok(!result.stderr.includes(SECRET_TOKEN), 'stderr printed the Grafana token');
}

function writeProbesFile(root: string, mutate: (document: ProbesDocument) => void): string {
  const document = parseYaml(readFileSync(PROBES_PATH, 'utf8')) as ProbesDocument;
  mutate(document);
  const file = join(root, `probes-${String(Date.now())}-${String(Math.random()).slice(2)}.yaml`);
  writeFileSync(file, stringifyYaml(document), { mode: 0o644 });
  return file;
}

test('apply script creates, is idempotent, updates and deletes only managed checks', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);
  fake.state.checks.push(
    {
      id: 7,
      tenantId: 42,
      job: 'foreign-check',
      target: 'https://example.invalid/health',
      frequency: 60000,
      timeout: 10000,
      enabled: true,
      alertSensitivity: 'none',
      basicMetricsOnly: true,
      probes: [11],
      labels: [],
      settings: { http: {} },
    },
    {
      id: 8,
      tenantId: 42,
      job: 'classroompath-old',
      target: 'https://staging.example.invalid/old',
      frequency: 300000,
      timeout: 10000,
      enabled: true,
      alertSensitivity: 'none',
      basicMetricsOnly: true,
      probes: [11],
      labels: [{ name: 'deployment_environment_name', value: 'staging' }],
      settings: { http: {} },
    }
  );
  const foreignBefore = JSON.stringify(fake.state.checks[0]);
  const baseArgs = ['--env-file', envFile, '--target', 'staging=https://staging.example.invalid'];

  const dry = await runProbes(baseArgs);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: no changes written\./u);
  assert.match(dry.stdout, /Monthly executions: 21600 \(limit 80000\)/u);
  assert.match(dry.stdout, /Check "classroompath-web" \[staging\].*would create/u);
  assert.match(dry.stdout, /Check "classroompath-extension" \[staging\].*would create/u);
  assert.match(dry.stdout, /Check "classroompath-old" \[staging\].*would delete/u);
  assert.equal(fake.state.writes.length, 0);
  assertNoSecret(dry);

  const first = await runProbes([...baseArgs, '--apply']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Applied 3 change\(s\)\./u);
  assertNoSecret(first);
  assert.deepEqual(fake.state.writes, [
    'POST check/add classroompath-web',
    'POST check/add classroompath-extension',
    'DELETE check/8',
  ]);
  assert.equal(JSON.stringify(fake.state.checks[0]), foreignBefore);
  assert.equal(fake.state.checks.length, 3);
  const web = fake.state.checks.find((entry: any) => entry.job === 'classroompath-web');
  const extension = fake.state.checks.find((entry: any) => entry.job === 'classroompath-extension');
  assert.ok(web);
  assert.ok(extension);
  assert.equal(web.target, 'https://staging.example.invalid/cp/ready');
  assert.equal(web.frequency, 300000);
  assert.equal(web.timeout, 10000);
  assert.equal(web.enabled, true);
  assert.equal(web.alertSensitivity, 'none');
  assert.equal(web.basicMetricsOnly, true);
  assert.deepEqual(web.probes, [11, 12]);
  assert.deepEqual(web.labels, [{ name: 'deployment_environment_name', value: 'staging' }]);
  assert.equal(web.settings.http.noFollowRedirects, true);
  assert.equal(web.settings.http.failIfNotSSL, true);
  assert.deepEqual(web.settings.http.validStatusCodes, [200]);
  assert.deepEqual(web.settings.http.failIfBodyNotMatchesRegexp, ['"ready":true']);
  assert.equal(
    extension.target,
    'https://staging.example.invalid/api/extensions/firefox/openpath.xpi'
  );
  assert.equal(extension.frequency, 600000);
  assert.deepEqual(extension.probes, [11]);
  assert.deepEqual(extension.settings.http.failIfHeaderNotMatchesRegexp, [
    { header: 'Content-Type', regexp: 'application/x-xpinstall', allowMissing: false },
  ]);

  const writesAfterFirst = fake.state.writes.length;
  const second = await runProbes([...baseArgs, '--apply']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /No changes\./u);
  assert.equal(fake.state.writes.length, writesAfterFirst);
  assertNoSecret(second);

  const changedFile = writeProbesFile(root, (document) => {
    const check = document.checks.find((entry) => entry.job === 'classroompath-web');
    assert.ok(check);
    check.frequency.staging = '6m';
  });
  const changed = await runProbes([...baseArgs, '--apply', '--probes-file', changedFile]);
  assert.equal(changed.status, 0, changed.stderr);
  assert.match(changed.stdout, /Check "classroompath-web" \[staging\].*updated/u);
  assert.deepEqual(fake.state.writes.slice(writesAfterFirst), [
    'POST check/update classroompath-web',
  ]);
  assert.equal(
    fake.state.checks.find((entry: any) => entry.job === 'classroompath-web').frequency,
    360000
  );

  const removedFile = writeProbesFile(root, (document) => {
    const check = document.checks.find((entry) => entry.job === 'classroompath-web');
    assert.ok(check);
    check.frequency.staging = '6m';
    document.checks = document.checks.filter((entry) => entry.job !== 'classroompath-extension');
  });
  const removalDry = await runProbes([...baseArgs, '--probes-file', removedFile]);
  assert.equal(removalDry.status, 0, removalDry.stderr);
  assert.match(removalDry.stdout, /Dry run: no changes written\./u);
  assert.match(removalDry.stdout, /Check "classroompath-extension" \[staging\].*would delete/u);
  assert.match(removalDry.stdout, /Check "classroompath-web" \[staging\].*unchanged/u);
  const removalApply = await runProbes([...baseArgs, '--probes-file', removedFile, '--apply']);
  assert.equal(removalApply.status, 0, removalApply.stderr);
  assert.match(removalApply.stdout, /Check "classroompath-extension" \[staging\].*deleted/u);
  assert.equal(JSON.stringify(fake.state.checks[0]), foreignBefore);
  assert.ok(!fake.state.checks.some((entry: any) => entry.job === 'classroompath-extension'));
  assert.ok(!fake.state.checks.some((entry: any) => entry.job === 'classroompath-old'));
  assert.ok(fake.state.checks.some((entry: any) => entry.job === 'classroompath-web'));
});

test('apply script rejects unknown cities and invalid targets and never prints the token', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);

  const unknownCityFile = writeProbesFile(root, (document) => {
    const check = document.checks.find((entry) => entry.job === 'classroompath-web');
    assert.ok(check);
    check.probes = ['Spain', 'Madrid'];
  });
  const unknown = await runProbes([
    '--env-file',
    envFile,
    '--target',
    'staging=https://staging.example.invalid',
    '--probes-file',
    unknownCityFile,
  ]);
  assert.notEqual(unknown.status, 0);
  assert.match(unknown.stderr, /classroompath-web/u);
  assert.match(unknown.stderr, /Madrid/u);
  assert.equal(fake.state.writes.length, 0);
  assertNoSecret(unknown);

  const invalidTargets: Array<[string[], RegExp]> = [
    [['--target', 'staging=http://staging.example.invalid'], /must use https/u],
    [['--target', 'staging=https://staging.example.invalid/cp'], /without a path/u],
    [['--target', 'staging=https://user:pass@staging.example.invalid'], /credentials/u],
    [['--target', 'staging=https://staging.example.invalid?x=1'], /query or fragment/u],
    [['--target', 'production=https://prod.example.invalid'], /not listed in environments/u],
    [[], /Missing --target for environment "staging"/u],
  ];
  for (const [extraArgs, expected] of invalidTargets) {
    const result = await runProbes(['--env-file', envFile, ...extraArgs]);
    assert.notEqual(result.status, 0, `expected failure for ${extraArgs.join(' ')}`);
    assert.match(result.stderr, expected);
    assertNoSecret(result);
  }
  assert.equal(fake.state.writes.length, 0);

  fake.state.rejectAddMessage = `bad check with secret ${SECRET_TOKEN}`;
  const rejected = await runProbes([
    '--env-file',
    envFile,
    '--target',
    'staging=https://staging.example.invalid',
    '--apply',
  ]);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /classroompath-web/u);
  assert.match(rejected.stderr, /\[REDACTED\]/u);
  assertNoSecret(rejected);
});

test('apply script refuses configurations above the monthly execution cap', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);
  const expensiveFile = writeProbesFile(root, (document) => {
    document.checks = [
      {
        job: 'classroompath-web',
        path: '/cp/ready',
        probes: ['Spain'],
        frequency: { staging: '1s', production: '2m' },
        expect: { status: 200, requireHttps: true, bodyContains: '"ready":true' },
      },
    ];
  });
  const result = await runProbes([
    '--env-file',
    envFile,
    '--target',
    'staging=https://staging.example.invalid',
    '--probes-file',
    expensiveFile,
  ]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Monthly executions 2592000 exceed the limit of 80000/u);
  assert.equal(fake.state.requests.length, 0);
  assertNoSecret(result);
});
