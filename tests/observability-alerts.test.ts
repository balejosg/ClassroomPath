import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RULES_PATH = join(PROJECT_ROOT, 'docker/observability/alerts/rules.yaml');
const TEMPLATE_PATH = join(PROJECT_ROOT, 'docker/observability/alerts/telegram.tmpl');
const APPLY_SCRIPT = join(PROJECT_ROOT, 'scripts/apply-grafana-alerts.mjs');
const SECRET_TOKEN = 'super-secret-apply-token-123';

interface RuleDataQuery {
  refId: string;
  datasourceUid: string;
  model: { expr?: string; queryType?: string };
}

interface AlertRule {
  uid: string;
  title: string;
  condition: string;
  data: RuleDataQuery[];
  noDataState: string;
  execErrState: string;
  for: string;
  annotations: Record<string, string>;
  notification_settings: {
    receiver: string;
    group_by: string[];
    group_wait: string;
    group_interval: string;
    repeat_interval: string;
    active_time_intervals?: string[];
    mute_time_intervals?: string[];
  };
}

interface RulesDocument {
  environments: string[];
  apiVersion: number;
  muteTimes: Array<{
    orgId: number;
    name: string;
    time_intervals: Array<{
      times: Array<{ start_time: string; end_time: string }>;
      location: string;
    }>;
  }>;
  groups: Array<{
    orgId: number;
    name: string;
    folder: string;
    interval: string;
    rules: AlertRule[];
  }>;
}

function loadRules(): RulesDocument {
  return parseYaml(readFileSync(RULES_PATH, 'utf8')) as RulesDocument;
}

test('alert rules keep the agreed contract, states, thresholds and queries', () => {
  const document = loadRules();
  assert.deepEqual(document.environments, ['staging']);
  assert.equal(document.apiVersion, 1);
  assert.equal(document.muteTimes.length, 1);
  assert.equal(document.muteTimes[0]?.orgId, 1);
  assert.equal(document.muteTimes[0]?.name, 'classroompath-diurno');
  assert.equal(document.muteTimes[0]?.time_intervals[0]?.location, 'Europe/Madrid');
  assert.deepEqual(document.muteTimes[0]?.time_intervals[0]?.times, [
    { start_time: '09:00', end_time: '21:00' },
  ]);
  assert.equal(document.groups.length, 1);
  const group = document.groups[0];
  assert.equal(group.folder, 'classroompath-avisos');
  assert.equal(group.name, 'classroompath-avisos');
  assert.equal(group.interval, '1m');

  const expected = [
    ['classroompath-sin-datos', 'Sin datos', '2m', 'OK', 'Alerting', 'gt', 0],
    ['classroompath-base-datos-caida', 'Base de datos caída', '2m', 'OK', 'KeepLast', 'gt', 0],
    ['classroompath-disco-lleno', 'Disco lleno', '10m', 'OK', 'KeepLast', 'gt', 85],
    ['classroompath-errores-nuestros', 'Errores nuestros', '2m', 'OK', 'KeepLast', 'gte', 5],
    ['classroompath-reinicios-repetidos', 'Reinicios repetidos', '0s', 'OK', 'KeepLast', 'gte', 3],
    ['classroompath-rechazos-equipos', 'Rechazos a equipos', '0s', 'OK', 'KeepLast', 'gte', 5],
    ['classroompath-limite-gratuito', 'Límite gratuito', '1h', 'OK', 'KeepLast', 'gte', 80],
    ['classroompath-web-caida', 'Web caída', '0s', 'OK', 'KeepLast', 'gt', 0],
    ['classroompath-extension-caida', 'Extensión no disponible', '0s', 'OK', 'KeepLast', 'gt', 0],
    [
      'classroompath-certificado',
      'Certificado a punto de caducar',
      '1h',
      'OK',
      'KeepLast',
      'lt',
      14,
    ],
    ['classroompath-sondas-paradas', 'Sondas paradas', '2m', 'OK', 'Alerting', 'gt', 0],
  ] as const;
  assert.equal(group.rules.length, expected.length);
  assert.equal(new Set(group.rules.map((rule) => rule.uid)).size, group.rules.length);

  for (const [uid, title, wait, noDataState, execErrState, evaluator, threshold] of expected) {
    const rule = group.rules.find((candidate) => candidate.uid === uid);
    assert.ok(rule, `missing rule ${uid}`);
    assert.equal(rule.title, title);
    assert.equal(rule.for, wait);
    assert.equal(rule.noDataState, noDataState);
    assert.equal(rule.execErrState, execErrState);
    assert.equal(rule.condition, 'C');
    assert.deepEqual(
      rule.data.map((query) => query.refId),
      ['A', 'B', 'C']
    );
    assert.ok(rule.annotations.summary.length > 5);
    assert.ok(rule.annotations.description.length > 15);
    assert.equal(rule.annotations.query, rule.data[0]?.model.expr);
    assert.equal(rule.data[1]?.datasourceUid, '__expr__');
    assert.equal(rule.data[2]?.datasourceUid, '__expr__');
    const model = (rule.data[2] as unknown as { model: Record<string, unknown> }).model;
    const conditions = model.conditions as Array<{
      evaluator: { type: string; params: number[] };
    }>;
    assert.equal(conditions[0]?.evaluator.type, evaluator);
    assert.equal(conditions[0]?.evaluator.params[0], threshold);
    assert.equal(rule.notification_settings.receiver, 'telegram-avisos');
    assert.deepEqual(rule.notification_settings.group_by, [
      'alertname',
      'grafana_folder',
      'deployment_environment_name',
      'service_name',
      'service_version',
      'usage_source',
    ]);
    assert.equal(rule.notification_settings.group_wait, '30s');
    assert.equal(rule.notification_settings.group_interval, '1m');
    assert.equal(
      rule.notification_settings.repeat_interval,
      uid === 'classroompath-limite-gratuito' || uid === 'classroompath-certificado' ? '24h' : '4h'
    );
  }
  const freeTier = group.rules.find((rule) => rule.uid === 'classroompath-limite-gratuito');
  assert.deepEqual(freeTier?.notification_settings.active_time_intervals, ['classroompath-diurno']);
  assert.deepEqual(freeTier?.notification_settings.mute_time_intervals, undefined);
  const certificate = group.rules.find((rule) => rule.uid === 'classroompath-certificado');
  assert.deepEqual(certificate?.notification_settings.active_time_intervals, [
    'classroompath-diurno',
  ]);
  assert.deepEqual(certificate?.notification_settings.mute_time_intervals, undefined);
  assert.equal(certificate?.annotations.unit, 'días');

  const byUid = new Map(group.rules.map((rule) => [rule.uid, rule]));
  const expr = (uid: string): string => String(byUid.get(uid)?.data[0]?.model.expr ?? '');
  assert.match(expr('classroompath-sin-datos'), /absent_over_time\(system_uptime_seconds/u);
  assert.match(expr('classroompath-sin-datos'), /__SINGLE_ENVIRONMENT__/u);
  assert.match(expr('classroompath-sin-datos'), /\[8m\]/u);
  assert.doesNotMatch(expr('classroompath-sin-datos'), /\[10m\]/u);
  assert.doesNotMatch(expr('classroompath-sin-datos'), /__ENVIRONMENTS__/u);

  assert.match(expr('classroompath-base-datos-caida'), /postgresql_connection_max/u);
  assert.match(expr('classroompath-base-datos-caida'), /system_uptime_seconds/u);
  assert.match(expr('classroompath-base-datos-caida'), /\[3m\]/u);
  assert.match(
    expr('classroompath-base-datos-caida'),
    /unless on \(deployment_environment_name\)/u
  );
  assert.match(expr('classroompath-base-datos-caida'), /__ENVIRONMENTS__/u);
  assert.doesNotMatch(expr('classroompath-base-datos-caida'), /\* 0 \+ 1/u);

  assert.match(expr('classroompath-disco-lleno'), /system_filesystem_usage_bytes/u);
  assert.match(expr('classroompath-disco-lleno'), /state="used"/u);
  assert.match(expr('classroompath-disco-lleno'), /state="free"/u);
  assert.match(expr('classroompath-disco-lleno'), /job="host"/u);

  for (const uid of [
    'classroompath-errores-nuestros',
    'classroompath-reinicios-repetidos',
    'classroompath-rechazos-equipos',
  ]) {
    assert.match(expr(uid), /deployment_environment_name=~"__ENVIRONMENTS__"/u);
    assert.match(expr(uid), /service_name/u);
    assert.doesNotMatch(expr(uid), /service_name="openpath-api"/u);
    assert.equal(byUid.get(uid)?.data[0]?.model.queryType, 'instant');
  }
  assert.match(expr('classroompath-errores-nuestros'), /service_name="classroompath-gateway"/u);
  assert.match(expr('classroompath-errores-nuestros'), /http_response_status_code >= 500/u);
  assert.match(expr('classroompath-errores-nuestros'), /Service started/u);
  assert.match(expr('classroompath-errores-nuestros'), /service_version/u);

  assert.match(expr('classroompath-reinicios-repetidos'), /Service started/u);
  assert.match(expr('classroompath-reinicios-repetidos'), /\[15m\]/u);
  assert.match(expr('classroompath-reinicios-repetidos'), /service_name/u);

  const rechazos = expr('classroompath-rechazos-equipos');
  assert.match(rechazos, /http_response_status_code = 429/u);
  assert.match(rechazos, /\[10m\]/u);
  assert.match(rechazos, /openpath_rate_limit_bucket =~ "global\|agent_delivery"/u);
  assert.match(rechazos, /openpath_rate_limit_target =~ "machine\|panel"/u);
  assert.match(
    rechazos,
    /openpath_rate_limit_bucket =~ "global\|agent_delivery" and openpath_rate_limit_target =~ "machine\|panel"/u
  );
  for (const route of [
    '/w',
    '/api/machines/events',
    '/api/requests/submit',
    '/api/machines/app-requests',
    '/api/machines/app-requests/:id',
  ]) {
    assert.ok(rechazos.includes(route), `Rechazos query missing route ${route}`);
  }
  assert.doesNotMatch(rechazos, /auth|onboarding/u);
  assert.match(
    String(byUid.get('classroompath-rechazos-equipos')?.annotations.summary),
    /equipos o el panel/u
  );

  const usage = expr('classroompath-limite-gratuito');
  for (const metric of [
    'grafanacloud_org_logs_usage',
    'grafanacloud_org_logs_included_usage',
    'grafanacloud_org_metrics_billable_series',
    'grafanacloud_org_metrics_included_series',
    'grafanacloud_org_sm_billable_check_executions',
    'grafanacloud_org_sm_included_check_executions',
  ]) {
    assert.ok(usage.includes(metric), `missing usage metric ${metric}`);
  }
  assert.match(usage, /"usage_source", "sondas"/u);
  assert.doesNotMatch(usage, /hour\(/u);
  assert.match(
    String(byUid.get('classroompath-disco-lleno')?.annotations.description),
    /Mira qué carpeta ha crecido\. Si el disco se llena, la base de datos se para\./u
  );
  assert.match(
    String(byUid.get('classroompath-limite-gratuito')?.annotations.description),
    /Mira qué se está enviando más de lo normal y redúcelo antes de llegar al 100 %\./u
  );

  const webDown = expr('classroompath-web-caida');
  assert.match(webDown, /1 - max by \(deployment_environment_name\)/u);
  assert.match(webDown, /max_over_time\(probe_success\{/u);
  assert.match(webDown, /job="classroompath-web"/u);
  assert.match(webDown, /deployment_environment_name="staging"[^\]]*\[11m\]/u);
  assert.match(webDown, /deployment_environment_name="production"[^\]]*\[5m\]/u);
  assert.match(webDown, /\)\s+or\s+\(1 - max by \(deployment_environment_name\)/u);
  assert.match(
    String(byUid.get('classroompath-web-caida')?.annotations.description),
    /Si a la vez llega «Sin datos», es el servidor entero; si no, mira la conexión, el certificado y el proxy\./u
  );

  const extensionDown = expr('classroompath-extension-caida');
  assert.match(extensionDown, /1 - max by \(deployment_environment_name\)/u);
  assert.match(extensionDown, /job="classroompath-extension"/u);
  assert.match(extensionDown, /\[21m\]/u);
  assert.match(
    String(byUid.get('classroompath-extension-caida')?.annotations.description),
    /Los equipos nuevos no podrán instalarla\./u
  );

  const certificateExpr = expr('classroompath-certificado');
  assert.match(certificateExpr, /probe_ssl_earliest_cert_expiry/u);
  assert.match(certificateExpr, /min by \(deployment_environment_name\)/u);
  assert.doesNotMatch(certificateExpr, /min by \(deployment_environment_name, job/u);
  assert.match(certificateExpr, /\/ 86400/u);
  assert.match(certificateExpr, /floor\(/u);
  assert.match(
    String(byUid.get('classroompath-certificado')?.annotations.description),
    /Quedan menos de 14 días/u
  );

  const probesStopped = expr('classroompath-sondas-paradas');
  assert.match(probesStopped, /absent_over_time\(probe_success\{/u);
  assert.match(probesStopped, /job="classroompath-web"/u);
  assert.match(probesStopped, /__SINGLE_ENVIRONMENT__/u);
  assert.match(probesStopped, /\[30m\]/u);
  assert.doesNotMatch(probesStopped, /__ENVIRONMENTS__/u);
  assert.match(
    String(byUid.get('classroompath-sondas-paradas')?.annotations.description),
    /La web puede funcionar bien; quien ha dejado de mirar es Grafana\./u
  );
  assert.match(
    String(byUid.get('classroompath-sondas-paradas')?.annotations.description),
    /Mira en Grafana, en Testing & synthetics, si siguen activas\./u
  );
});

test('Telegram template is short, HTML-safe and uses Madrid time', () => {
  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  assert.match(template, /\{\{ define "classroompath\.telegram" -\}\}/u);
  assert.ok(template.includes('🔴'));
  assert.ok(template.includes('✅'));
  assert.ok(template.includes('se ha recuperado'));
  assert.ok(template.includes('Entorno: {{'));
  assert.ok(template.includes('Desde: {{ $since }} (hora de Madrid)'));
  assert.ok(template.includes('Desde: {{ $since }} hasta {{ $until }} (hora de Madrid)'));
  assert.ok(template.includes('$alert.EndsAt'));
  assert.ok(template.includes('tz "Europe/Madrid"'));
  assert.ok(template.includes('printf "%.0f"'));
  assert.ok(!template.includes('printf "%v"'));
  assert.ok(template.includes('Afecta a:'));
  assert.ok(template.includes('{{- if $unit }}'));
  assert.ok(template.includes('{{- with index $alert.Values "B" }}'));
  assert.ok(template.includes('<code>{{ index $alert.Annotations "query" | html }}</code>'));
  assert.ok(template.includes('{{ index $alert.Annotations "summary" | html }}'));
  assert.ok(template.includes('{{ index $alert.Annotations "description" | html }}'));
  assert.ok(template.includes('{{ $title | html }}'));
  assert.ok(template.includes('{{ . | html }}'));
  for (const forbidden of [
    '.GeneratorURL',
    '.DashboardURL',
    '.CommonLabels',
    '.ExternalURL',
    '.GroupKey',
  ]) {
    assert.ok(!template.includes(forbidden), `template must not print ${forbidden}`);
  }
});

test('messages and routes used by alert queries exist in the source code', () => {
  const rules = loadRules().groups[0].rules;
  const other = rules.find((rule) => rule.uid === 'classroompath-reinicios-repetidos');
  assert.match(String(other?.data[0]?.model.expr), /Service started/u);

  for (const relativePath of ['api/src/server.ts', 'upstream/openpath/api/src/server-runtime.ts']) {
    const source = readFileSync(join(PROJECT_ROOT, relativePath), 'utf8');
    assert.ok(source.includes('Service started'), `${relativePath} must log Service started`);
  }

  const proxyPolicy = readFileSync(
    join(PROJECT_ROOT, 'api/src/lib/openpath-proxy-policy.ts'),
    'utf8'
  );
  const rejected = rules.find((rule) => rule.uid === 'classroompath-rechazos-equipos');
  const routeRegex = /http_route =~ "([^"]+)"/u.exec(String(rejected?.data[0]?.model.expr));
  assert.ok(routeRegex);
  const routes = [
    '/w',
    '/api/machines/events',
    '/api/requests/submit',
    '/api/machines/app-requests',
    '/api/machines/app-requests/:id',
  ];
  for (const route of routes) {
    assert.ok(routeRegex[1].includes(route), `query does not include route ${route}`);
    assert.ok(proxyPolicy.includes(`path: '${route}'`), `proxy policy has no route ${route}`);
  }
  const gatewayRateLimits = readFileSync(
    join(PROJECT_ROOT, 'api/src/lib/gateway-rate-limits.ts'),
    'utf8'
  );
  for (const token of [
    'openpath.rate_limit.bucket',
    'openpath.rate_limit.target',
    "'agent_delivery'",
    "'global'",
    "'auth'",
    "'onboarding'",
    "'machine'",
    "'panel'",
    "'other'",
  ]) {
    assert.ok(
      gatewayRateLimits.includes(token),
      `gateway-rate-limits.ts does not contain ${token}`
    );
  }
  assert.ok(
    readFileSync(
      join(PROJECT_ROOT, 'upstream/openpath/api/src/routes/machines/events.ts'),
      'utf8'
    ).includes("'/api/machines/events'")
  );
  assert.ok(
    readFileSync(
      join(PROJECT_ROOT, 'upstream/openpath/api/src/routes/public-requests.ts'),
      'utf8'
    ).includes("'/api/requests/submit'")
  );
});

function withGrafanaDefaults(group: any): any {
  const copy = structuredClone(group);
  for (const rule of copy.rules ?? []) {
    rule.id = rule.id ?? 1;
    rule.updated = '2026-01-01T00:00:00Z';
    rule.keep_firing_for = rule.keep_firing_for ?? '0s';
    rule.record = null;
    for (const query of rule.data ?? []) {
      query.model = {
        intervalMs: 1000,
        maxDataPoints: 43200,
        ...query.model,
      };
    }
  }
  return copy;
}

async function createFakeGrafana(t: { after: (fn: () => void) => void }) {
  const state: any = {
    contactMissing: false,
    rejectRuleGroup: false,
    folderVisibility403s: 0,
    folderVisibility404s: 0,
    folderGetCount: 0,
    ruleGroup403Count: 0,
    ruleGroup403Forever: false,
    ruleGroupPutCount: 0,
    folders: [] as any[],
    groups: {} as Record<string, any>,
    templates: [] as any[],
    muteTimes: [
      {
        name: 'foreign-mute',
        time_intervals: [{ times: [{ start_time: '01:00', end_time: '02:00' }], location: 'UTC' }],
        version: '1',
        provenance: 'api',
      },
    ] as any[],
    writes: [] as string[],
    forbiddenWrites: [] as string[],
  };

  function send(response: ServerResponse, status: number, body: unknown): void {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(body === undefined ? '' : JSON.stringify(body));
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? JSON.parse(raw) : undefined;
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    const method = request.method ?? 'GET';
    const path = url.pathname;

    if (
      path.startsWith('/api/v1/provisioning/contact-points') ||
      path.startsWith('/api/v1/provisioning/policies')
    ) {
      if (method !== 'GET') {
        state.forbiddenWrites.push(`${method} ${path}`);
        send(response, 403, { message: 'forbidden' });
        return;
      }
      if (path === '/api/v1/provisioning/contact-points') {
        send(
          response,
          200,
          state.contactMissing ? [] : [{ uid: 'telegram-avisos', name: 'telegram-avisos' }]
        );
        return;
      }
      send(response, 200, { receiver: 'empty' });
      return;
    }

    if (path === '/api/v1/provisioning/mute-timings' && method === 'GET') {
      send(response, 200, state.muteTimes);
      return;
    }
    if (path === '/api/v1/provisioning/mute-timings' && method === 'POST') {
      state.writes.push('POST /api/v1/provisioning/mute-timings');
      const created = { ...body, version: '1', provenance: 'api' };
      state.muteTimes.push(created);
      send(response, 201, created);
      return;
    }
    const muteMatch = /^\/api\/v1\/provisioning\/mute-timings\/([^/]+)$/u.exec(path);
    if (muteMatch && method === 'PUT') {
      const name = decodeURIComponent(muteMatch[1] ?? '');
      state.writes.push(`PUT /api/v1/provisioning/mute-timings/${name}`);
      const index = state.muteTimes.findIndex((entry: any) => entry.name === name);
      const updated = { ...body, version: '2', provenance: 'api' };
      if (index >= 0) state.muteTimes[index] = updated;
      else state.muteTimes.push(updated);
      send(response, 202, updated);
      return;
    }

    if (path === '/api/v1/provisioning/templates' && method === 'GET') {
      send(response, 200, state.templates);
      return;
    }
    if (path.startsWith('/api/v1/provisioning/templates/')) {
      const name = decodeURIComponent(path.split('/').pop() ?? '');
      if (method === 'PUT') {
        state.writes.push(`PUT ${path}`);
        const existing = state.templates.find((entry: any) => entry.name === name);
        if (existing) existing.template = body.template;
        else state.templates.push({ name, template: body.template, version: '1' });
        send(
          response,
          202,
          state.templates.find((entry: any) => entry.name === name)
        );
        return;
      }
    }

    if (path === '/api/folders' && method === 'GET') {
      send(response, 200, state.folders);
      return;
    }
    if (path === '/api/folders' && method === 'POST') {
      state.writes.push('POST /api/folders');
      const folder = { uid: body.uid, title: body.title };
      state.folders.push(folder);
      send(response, 200, folder);
      return;
    }
    const folderMatch = /^\/api\/folders\/([^/]+)$/u.exec(path);
    if (folderMatch && method === 'GET') {
      state.folderGetCount += 1;
      if (state.folderVisibility403s > 0) {
        state.folderVisibility403s -= 1;
        send(response, 403, { message: 'folder permission not visible yet' });
        return;
      }
      if (state.folderVisibility404s > 0) {
        state.folderVisibility404s -= 1;
        send(response, 404, { message: 'folder not found' });
        return;
      }
      const uid = decodeURIComponent(folderMatch[1] ?? '');
      const folder = state.folders.find((entry: any) => entry.uid === uid);
      if (folder) send(response, 200, folder);
      else send(response, 404, { message: 'folder not found' });
      return;
    }

    const groupMatch = /^\/api\/v1\/provisioning\/folder\/([^/]+)\/rule-groups\/([^/]+)$/u.exec(
      path
    );
    if (groupMatch) {
      const folderUid = decodeURIComponent(groupMatch[1] ?? '');
      const groupName = decodeURIComponent(groupMatch[2] ?? '');
      const key = `${folderUid}/${groupName}`;
      if (method === 'GET') {
        if (state.groups[key]) send(response, 200, state.groups[key]);
        else send(response, 404, { message: 'not found' });
        return;
      }
      if (method === 'PUT') {
        state.writes.push(`PUT ${path}`);
        state.ruleGroupPutCount += 1;
        if (state.ruleGroup403Forever || state.ruleGroup403Count > 0) {
          if (state.ruleGroup403Count > 0) state.ruleGroup403Count -= 1;
          send(response, 403, { message: 'folder not found for rule group' });
          return;
        }
        if (state.rejectRuleGroup) {
          send(response, 400, { message: 'invalid alert rule: test rejection' });
          return;
        }
        state.groups[key] = withGrafanaDefaults(body);
        send(response, 200, state.groups[key]);
        return;
      }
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
  const root = mkdtempSync(join(tmpdir(), 'obs-alerts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeEnvFile(path: string, server: string, token = SECRET_TOKEN): void {
  writeFileSync(path, `GRAFANA_SERVER=${server}\nGRAFANA_TOKEN=${token}\n`, { mode: 0o600 });
}

function runApply(args: string[]): Promise<{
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

test('apply script is dry-run by default, idempotent, refuses missing contact and never writes contacts or policies', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);

  fake.state.contactMissing = true;
  const missing = await runApply(['--env-file', envFile, '--apply']);
  assert.notEqual(missing.status, 0);
  assert.match(`${missing.stdout}${missing.stderr}`, /telegram-avisos/u);
  assert.equal(fake.state.writes.length, 0);
  assert.ok(!`${missing.stdout}${missing.stderr}`.includes(SECRET_TOKEN));

  fake.state.contactMissing = false;
  const foreignMuteBefore = JSON.stringify(fake.state.muteTimes[0]);
  const dry = await runApply(['--env-file', envFile]);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: no changes written/u);
  assert.match(dry.stdout, /would create/u);
  assert.match(dry.stdout, /Time interval "classroompath-diurno": would create/u);
  assert.equal(fake.state.writes.length, 0);
  assert.ok(!`${dry.stdout}${dry.stderr}`.includes(SECRET_TOKEN));

  const first = await runApply(['--env-file', envFile, '--apply']);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!`${first.stdout}${first.stderr}`.includes(SECRET_TOKEN));
  assert.deepEqual(fake.state.writes.slice().sort(), [
    'POST /api/folders',
    'POST /api/v1/provisioning/mute-timings',
    'PUT /api/v1/provisioning/folder/classroompath-avisos/rule-groups/classroompath-avisos',
    'PUT /api/v1/provisioning/templates/classroompath.telegram',
  ]);
  assert.equal(
    fake.state.groups['classroompath-avisos/classroompath-avisos'].rules.length,
    loadRules().groups[0].rules.length
  );
  assert.equal(JSON.stringify(fake.state.muteTimes[0]), foreignMuteBefore);
  const diurno = fake.state.muteTimes.find((entry: any) => entry.name === 'classroompath-diurno');
  assert.deepEqual(diurno?.time_intervals, [
    { times: [{ start_time: '09:00', end_time: '21:00' }], location: 'Europe/Madrid' },
  ]);

  const writesAfterFirst = fake.state.writes.length;
  const second = await runApply(['--env-file', envFile, '--apply']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /No changes\./u);
  assert.equal(fake.state.writes.length, writesAfterFirst);
  assert.ok(!`${second.stdout}${second.stderr}`.includes(SECRET_TOKEN));
  assert.deepEqual(fake.state.forbiddenWrites, []);
});

test('apply script fails with the rule name when Grafana rejects a rule and refuses non-local time scaling', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);
  fake.state.rejectRuleGroup = true;

  const rejected = await runApply(['--env-file', envFile, '--apply']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Grafana rejected/u);
  assert.match(rejected.stderr, /invalid alert rule: test rejection/u);
  assert.match(rejected.stderr, /Sin datos/u);
  assert.ok(!`${rejected.stdout}${rejected.stderr}`.includes(SECRET_TOKEN));
  assert.deepEqual(fake.state.forbiddenWrites, []);

  const remoteEnvFile = join(root, 'remote.env');
  writeEnvFile(remoteEnvFile, 'https://grafana.example.invalid');
  const remote = await runApply(['--env-file', remoteEnvFile, '--time-scale', '60', '--apply']);
  assert.notEqual(remote.status, 0);
  assert.match(`${remote.stdout}${remote.stderr}`, /local Grafana server/u);
  assert.ok(!`${remote.stdout}${remote.stderr}`.includes(SECRET_TOKEN));

  const localScaled = await runApply(['--env-file', envFile, '--time-scale', '120']);
  assert.equal(localScaled.status, 0, localScaled.stderr);
  assert.ok(!`${localScaled.stdout}${localScaled.stderr}`.includes(SECRET_TOKEN));

  const insecureEnvFile = join(root, 'insecure.env');
  writeEnvFile(insecureEnvFile, 'http://grafana.example.invalid');
  const insecure = await runApply(['--env-file', insecureEnvFile, '--apply']);
  assert.notEqual(insecure.status, 0);
  assert.match(`${insecure.stdout}${insecure.stderr}`, /https unless it is a local server/u);
  assert.ok(!`${insecure.stdout}${insecure.stderr}`.includes(SECRET_TOKEN));
});

test('apply script waits for a new folder and retries a rule-group 403 inside that window', async (t) => {
  const fake = await createFakeGrafana(t);
  const root = createTemp(t);
  const envFile = join(root, 'grafana.env');
  writeEnvFile(envFile, fake.url);
  fake.state.folderVisibility403s = 1;
  fake.state.folderVisibility404s = 1;
  fake.state.ruleGroup403Count = 1;

  const first = await runApply(['--env-file', envFile, '--apply', '--time-scale', '120']);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Applied/u);
  assert.ok(fake.state.folderGetCount >= 3, 'folder was not polled until visible');
  assert.equal(fake.state.ruleGroupPutCount, 2, 'rule group was not retried after the 403');
  assert.ok(!`${first.stdout}${first.stderr}`.includes(SECRET_TOKEN));

  const second = await runApply(['--env-file', envFile, '--apply', '--time-scale', '120']);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /No changes\./u);

  const groupKey = 'classroompath-avisos/classroompath-avisos';
  fake.state.groups[groupKey].rules[0].annotations.summary = 'drift for the 403 test';
  fake.state.ruleGroup403Forever = true;
  const putsBefore = fake.state.ruleGroupPutCount;
  const rejected = await runApply(['--env-file', envFile, '--apply', '--time-scale', '120']);
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /Grafana rejected/u);
  assert.match(rejected.stderr, /403/u);
  assert.equal(
    fake.state.ruleGroupPutCount,
    putsBefore + 1,
    'a 403 on an existing folder must fail immediately without retrying'
  );
  assert.ok(!`${rejected.stdout}${rejected.stderr}`.includes(SECRET_TOKEN));
});
