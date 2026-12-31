#!/usr/bin/env node
/**
 * End-to-end smoke test for the ClassroomPath Grafana alert rules.
 *
 * Starts Grafana 13.4.0, Prometheus and Loki through grafana/otel-lgtm, a fake
 * Telegram API server, and the real contact point, rules and template. All
 * scenarios run at once with their own deployment_environment_name value.
 *
 * Not part of CI: the pinned image is about 1 GB.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const RULES_FILE = resolve(PROJECT_ROOT, 'docker/observability/alerts/rules.yaml');
const TEMPLATE_FILE = resolve(PROJECT_ROOT, 'docker/observability/alerts/telegram.tmpl');
const APPLY_SCRIPT = resolve(PROJECT_ROOT, 'scripts/apply-grafana-alerts.mjs');
const GRAFANA_IMAGE =
  'grafana/otel-lgtm@sha256:9fe7517699e00adb1573b52f5c6217813b1360090629e1f115e2d9f5721a53a2';
const FAKE_SERVER_IMAGE =
  'node@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5';
const TIME_SCALE = 120;
const FOLDER = 'classroompath-avisos';
const RECEIVER = 'telegram-avisos';

const ENV_SIN_DATOS = 'env-sin-datos';
const ENV_BASE_DATOS = 'env-base-datos';
const ENV_DISCO = 'env-disco';
const ENV_ERRORES = 'env-errores';
const ENV_REINICIOS = 'env-reinicios';
const ENV_RECHAZOS = 'env-rechazos';
const ENV_RECHAZOS_PANEL = 'env-rechazos-panel';
const ENV_LIMITE = 'env-limite';
const ENV_NEG_DEPLOY = 'env-neg-deploy';
const ENV_NEG_CUATRO = 'env-neg-cuatro';
const ENV_NEG_LOGIN = 'env-neg-login';
const ENV_NEG_RASTREADOR = 'env-neg-rastreador';
const ENV_WEB_CAIDA = 'staging';
const ENV_EXTENSION_CAIDA = 'env-extension-caida';
const ENV_CERTIFICADO = 'env-certificado';
const ENV_CERTIFICADO_OK = 'env-certificado-ok';
const ENV_SONDAS_PARADAS = 'env-sondas-paradas';
const ENV_NEG_WEB_CIUDAD = 'env-neg-web-ciudad';
const ENV_NEG_WEB_VISITA = 'env-neg-web-visita';
const ENVS = [
  ENV_SIN_DATOS,
  ENV_BASE_DATOS,
  ENV_DISCO,
  ENV_ERRORES,
  ENV_REINICIOS,
  ENV_RECHAZOS,
  ENV_RECHAZOS_PANEL,
  ENV_LIMITE,
  ENV_NEG_DEPLOY,
  ENV_NEG_CUATRO,
  ENV_NEG_LOGIN,
  ENV_NEG_RASTREADOR,
  ENV_WEB_CAIDA,
  ENV_EXTENSION_CAIDA,
  ENV_CERTIFICADO,
  ENV_CERTIFICADO_OK,
  ENV_SONDAS_PARADAS,
  ENV_NEG_WEB_CIUDAD,
  ENV_NEG_WEB_VISITA,
];
const NEGATIVE_ENVS = [
  ENV_NEG_DEPLOY,
  ENV_NEG_CUATRO,
  ENV_NEG_LOGIN,
  ENV_NEG_RASTREADOR,
  ENV_CERTIFICADO_OK,
  ENV_NEG_WEB_CIUDAD,
  ENV_NEG_WEB_VISITA,
];

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function docker(args, options = {}) {
  return spawnSync('docker', args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
  });
}

function mustDocker(args, timeout = 120_000) {
  const result = docker(args, { timeout });
  if (result.status !== 0) {
    throw new Error(
      `docker ${args.join(' ')} failed (status ${String(result.status)}): ${String(result.stderr ?? result.stdout ?? result.error ?? '').trim()}`
    );
  }
  return String(result.stdout ?? '').trim();
}

function freePort() {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

function writeFakeTelegramServer(filePath) {
  writeFileSync(
    filePath,
    `import { createServer } from 'node:http';
import { appendFileSync } from 'node:fs';

const logFile = process.env.LOG_FILE || '/data/messages.jsonl';

function parseMultipart(buffer, boundary) {
  const fields = {};
  const delimiter = Buffer.from('--' + boundary);
  let start = buffer.indexOf(delimiter);
  while (start !== -1) {
    const next = buffer.indexOf(delimiter, start + delimiter.length);
    if (next === -1) break;
    let part = buffer.subarray(start + delimiter.length, next);
    if (part.subarray(0, 2).equals(Buffer.from('\\r\\n'))) part = part.subarray(2);
    if (part.subarray(part.length - 2).equals(Buffer.from('\\r\\n'))) {
      part = part.subarray(0, part.length - 2);
    }
    const headerEnd = part.indexOf(Buffer.from('\\r\\n\\r\\n'));
    if (headerEnd !== -1) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const value = part.subarray(headerEnd + 4).toString('utf8');
      const match = /name="([^"]+)"/.exec(headers);
      if (match) fields[match[1]] = value;
    }
    start = next;
  }
  return fields;
}

const server = createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    const buffer = Buffer.concat(chunks);
    const contentType = String(request.headers['content-type'] || '');
    let fields = {};
    const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
    if (contentType.includes('multipart/form-data') && boundaryMatch) {
      fields = parseMultipart(buffer, boundaryMatch[1] || boundaryMatch[2]);
    } else {
      fields = { raw: buffer.toString('utf8') };
    }
    appendFileSync(
      logFile,
      JSON.stringify({ method: request.method, url: request.url, fields, receivedAt: Date.now() }) + '\\n'
    );
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ok: true, result: { message_id: 1 } }));
  });
});
server.listen(8080, '0.0.0.0', () => console.log('fake telegram ready'));
`,
    { mode: 0o644 }
  );
}

function readMessages(filePath) {
  if (!existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function escapeRegex(value) {
  return String(value).replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
}

function messageText(entry) {
  return String(entry?.fields?.text ?? '');
}

function messagesFor(messages, env, title, service) {
  return messages.filter((entry) => {
    const text = messageText(entry);
    const envLine = new RegExp(`(?:^|\\n)Entorno: ${escapeRegex(env)}(?:\\n|$)`, 'u');
    if (!envLine.test(text) || !text.includes(title)) return false;
    if (!service) return true;
    const serviceLine = new RegExp(`(?:^|\\n)Servicio: ${escapeRegex(service)}(?:\\n|$)`, 'u');
    return serviceLine.test(text);
  });
}

function firingMessages(messages, env, title, service) {
  return messagesFor(messages, env, title, service).filter((entry) => {
    const text = messageText(entry);
    return text.includes('🔴') && text.includes(`<b>${title}</b>`);
  });
}

function resolvedMessages(messages, env, title, service) {
  return messagesFor(messages, env, title, service).filter((entry) => {
    const text = messageText(entry);
    return (
      text.includes('✅') && text.includes(`<b>${title}</b>`) && text.includes('se ha recuperado')
    );
  });
}

function madridHour(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? '0');
  return hour % 24;
}

function assertSmoke(condition, message) {
  if (!condition) throw new Error(message);
}

function envMessages(messages, env) {
  const envLine = new RegExp(`(?:^|\\n)Entorno: ${escapeRegex(env)}(?:\\n|$)`, 'u');
  return messages.filter((entry) => envLine.test(messageText(entry)));
}

async function waitForAsync(label, check, { timeoutMs = 90_000, intervalMs = 250 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${label}${lastError ? `: ${lastError instanceof Error ? lastError.message : String(lastError)}` : ''}`
  );
}

function stringAttr(key, value) {
  return { key, value: { stringValue: String(value) } };
}

function intAttr(key, value) {
  return { key, value: { intValue: String(value) } };
}

function nowNano() {
  return String(BigInt(Date.now()) * 1_000_000n);
}

async function postOtlp(otlpUrl, path, payload) {
  const response = await fetch(`${otlpUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`OTLP ${path} returned HTTP ${String(response.status)}`);
  }
  await response.text();
}

function metricPoint(name, unit, value, attributes = []) {
  return {
    name,
    unit,
    gauge: { dataPoints: [{ timeUnixNano: nowNano(), asDouble: value, attributes }] },
  };
}

async function sendMetrics(otlpUrl, env, serviceName, metrics) {
  if (metrics.length === 0) return;
  await postOtlp(otlpUrl, '/v1/metrics', {
    resourceMetrics: [
      {
        resource: {
          attributes: [
            stringAttr('service.name', serviceName),
            stringAttr('deployment.environment.name', env),
          ],
        },
        scopeMetrics: [{ scope: {}, metrics }],
      },
    ],
  });
}

function gaugeMetric(name, points) {
  return {
    name,
    unit: '',
    gauge: {
      dataPoints: points.map((point) => ({
        timeUnixNano: nowNano(),
        asDouble: point.value,
        attributes: point.attributes ?? [],
      })),
    },
  };
}

function probeAttributes(instance, probe) {
  return [
    stringAttr('instance', instance),
    stringAttr('probe', probe),
    stringAttr('config_version', '1'),
  ];
}

async function sendProbeMetrics(otlpUrl, env, state, forceFailure = false) {
  const webInstance = 'https://probes.example.invalid/cp/ready';
  if (state.web) {
    const webMetrics = [
      gaugeMetric('probe_success', [
        {
          value: forceFailure ? 0 : state.web.spain,
          attributes: probeAttributes(webInstance, 'Spain'),
        },
        {
          value: forceFailure ? 0 : state.web.paris,
          attributes: probeAttributes(webInstance, 'Paris'),
        },
      ]),
    ];
    if (typeof state.certDays === 'number') {
      const expiry = Math.floor(Date.now() / 1000 + state.certDays * 86_400);
      webMetrics.push(
        gaugeMetric('probe_ssl_earliest_cert_expiry', [
          { value: expiry, attributes: probeAttributes(webInstance, 'Spain') },
          { value: expiry, attributes: probeAttributes(webInstance, 'Paris') },
        ])
      );
    }
    await sendMetrics(otlpUrl, env, 'classroompath-web', webMetrics);
  }
  if (typeof state.extension === 'number') {
    const extensionInstance = 'https://probes.example.invalid/api/extensions/firefox/openpath.xpi';
    await sendMetrics(otlpUrl, env, 'classroompath-extension', [
      gaugeMetric('probe_success', [
        {
          value: state.extension,
          attributes: probeAttributes(extensionInstance, 'Spain'),
        },
      ]),
    ]);
  }
}

async function sendLogs(otlpUrl, env, serviceName, records) {
  if (records.length === 0) return;
  await postOtlp(otlpUrl, '/v1/logs', {
    resourceLogs: [
      {
        resource: {
          attributes: [
            stringAttr('service.name', serviceName),
            stringAttr('deployment.environment.name', env),
          ],
        },
        scopeLogs: [
          {
            scope: {},
            logRecords: records.map((record) => ({
              timeUnixNano: nowNano(),
              observedTimeUnixNano: nowNano(),
              severityText: 'INFO',
              body: { stringValue: record.body },
              attributes: record.attributes,
            })),
          },
        ],
      },
    ],
  });
}

function httpLog(statusCode, route, version = 'v-smoke', bucket, target) {
  return {
    body: 'HTTP request completed',
    attributes: [
      intAttr('http.response.status_code', statusCode),
      stringAttr('http.route', route),
      stringAttr('service.version', version),
      ...(bucket ? [stringAttr('openpath.rate_limit.bucket', bucket)] : []),
      ...(target ? [stringAttr('openpath.rate_limit.target', target)] : []),
    ],
  };
}

function serviceStartedLog() {
  return {
    body: 'Service started',
    attributes: [stringAttr('process.runtime.version', 'v22')],
  };
}

async function main() {
  const startedAt = Date.now();
  const suffix = randomBytes(4).toString('hex');
  const network = `o11y-alerts-net-${suffix}`;
  const grafanaName = `o11y-alerts-grafana-${suffix}`;
  const fakeName = `o11y-alerts-telegram-${suffix}`;
  const tempRoot = mkdtempSync(join(tmpdir(), 'o11y-alerts-smoke-'));
  const fakeScript = join(tempRoot, 'fake-telegram.mjs');
  const dataDir = join(tempRoot, 'data');
  const messagesFile = join(dataDir, 'messages.jsonl');
  const containers = [];
  let networkCreated = false;

  try {
    mkdirSync(dataDir, { recursive: true });
    chmodSync(dataDir, 0o777);
    writeFakeTelegramServer(fakeScript);
    const grafanaPort = await freePort();
    const otlpPort = await freePort();

    mustDocker(['network', 'create', network], 30_000);
    networkCreated = true;

    mustDocker(
      [
        'run',
        '-d',
        '--name',
        fakeName,
        '--network',
        network,
        '-e',
        `LOG_FILE=/data/messages.jsonl`,
        '-v',
        `${fakeScript}:/fake-telegram.mjs:ro`,
        '-v',
        `${dataDir}:/data`,
        FAKE_SERVER_IMAGE,
        'node',
        '/fake-telegram.mjs',
      ],
      60_000
    );
    containers.push(fakeName);

    mustDocker(
      [
        'run',
        '-d',
        '--name',
        grafanaName,
        '--network',
        network,
        '-p',
        `127.0.0.1:${String(grafanaPort)}:3000`,
        '-p',
        `127.0.0.1:${String(otlpPort)}:4318`,
        GRAFANA_IMAGE,
      ],
      120_000
    );
    containers.push(grafanaName);

    const grafanaBase = `http://127.0.0.1:${String(grafanaPort)}`;
    const otlpUrl = `http://127.0.0.1:${String(otlpPort)}`;

    /**
     * @param {string} path
     * @param {{ method?: string, body?: any, token?: string }} [options]
     */
    async function grafana(path, { method = 'GET', body, token } = {}) {
      const response = await fetch(`${grafanaBase}${path}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
      const text = await response.text();
      let data = null;
      if (text.trim()) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      if (!response.ok) {
        throw new Error(
          `${method} ${path} returned HTTP ${String(response.status)}: ${text.slice(0, 500)}`
        );
      }
      return data;
    }

    await waitForAsync(
      'Grafana health',
      async () => {
        try {
          const health = await grafana('/api/health');
          return health && health.database === 'ok';
        } catch {
          return false;
        }
      },
      { timeoutMs: 120_000, intervalMs: 500 }
    );

    for (const [name, type, uid, url, extra] of [
      [
        'grafanacloud-prom',
        'prometheus',
        'grafanacloud-prom',
        'http://127.0.0.1:9090',
        { timeInterval: '1s' },
      ],
      ['grafanacloud-logs', 'loki', 'grafanacloud-logs', 'http://127.0.0.1:3100', {}],
      [
        'grafanacloud-usage',
        'prometheus',
        'grafanacloud-usage',
        'http://127.0.0.1:9090',
        { timeInterval: '1s' },
      ],
    ]) {
      await grafana('/api/datasources', {
        method: 'POST',
        body: { name, type, uid, url, access: 'proxy', jsonData: extra },
      });
    }

    await grafana('/api/v1/provisioning/contact-points', {
      method: 'POST',
      body: {
        uid: RECEIVER,
        name: RECEIVER,
        type: 'telegram',
        settings: {
          bottoken: '123456:smoke-token',
          chatid: '12345',
          api_url: `http://${fakeName}:8080`,
          message: '{{ template "classroompath.telegram" . }}',
          parse_mode: 'HTML',
        },
      },
    });

    await grafana('/api/folders', {
      method: 'POST',
      body: { uid: 'foreign-folder', title: 'foreign-folder' },
    });
    const foreignGroupPath = '/api/v1/provisioning/folder/foreign-folder/rule-groups/foreign-group';
    await grafana(foreignGroupPath, {
      method: 'PUT',
      body: {
        title: 'foreign-group',
        folderUid: 'foreign-folder',
        interval: 60,
        rules: [
          {
            orgID: 1,
            folderUID: 'foreign-folder',
            ruleGroup: 'foreign-group',
            uid: 'foreign-rule',
            title: 'Regla ajena',
            condition: 'C',
            for: '0s',
            noDataState: 'OK',
            execErrState: 'KeepLast',
            isPaused: true,
            annotations: { summary: 'Foreign rule that must stay untouched' },
            labels: {},
            data: [
              {
                refId: 'A',
                queryType: '',
                relativeTimeRange: { from: 600, to: 0 },
                datasourceUid: 'grafanacloud-prom',
                model: {
                  datasource: { type: 'prometheus', uid: 'grafanacloud-prom' },
                  editorMode: 'code',
                  expr: 'vector(1)',
                  instant: true,
                  range: false,
                  refId: 'A',
                },
              },
              {
                refId: 'B',
                queryType: '',
                relativeTimeRange: { from: 0, to: 0 },
                datasourceUid: '__expr__',
                model: {
                  datasource: { type: '__expr__', uid: '__expr__' },
                  expression: 'A',
                  reducer: 'last',
                  refId: 'B',
                  settings: { mode: 'dropNN' },
                  type: 'reduce',
                },
              },
              {
                refId: 'C',
                queryType: '',
                relativeTimeRange: { from: 0, to: 0 },
                datasourceUid: '__expr__',
                model: {
                  conditions: [
                    {
                      evaluator: { params: [0], type: 'gt' },
                      operator: { type: 'and' },
                      query: { params: [] },
                      reducer: { params: [], type: 'last' },
                      type: 'query',
                    },
                  ],
                  datasource: { type: '__expr__', uid: '__expr__' },
                  expression: 'B',
                  refId: 'C',
                  type: 'threshold',
                },
              },
            ],
          },
        ],
      },
    });
    await grafana('/api/v1/provisioning/mute-timings', {
      method: 'POST',
      body: {
        name: 'foreign-mute',
        time_intervals: [{ times: [{ start_time: '01:00', end_time: '02:00' }], location: 'UTC' }],
      },
    });
    const foreignBefore = JSON.stringify(await grafana(foreignGroupPath));
    const foreignMuteBefore = JSON.stringify(
      await grafana('/api/v1/provisioning/mute-timings/foreign-mute')
    );
    const policiesBefore = JSON.stringify(await grafana('/api/v1/provisioning/policies'));
    const contactsBefore = JSON.stringify(await grafana('/api/v1/provisioning/contact-points'));

    const editorAccount = await grafana('/api/serviceaccounts', {
      method: 'POST',
      body: { name: 'alerts-smoke-editor', role: 'Editor', isDisabled: false },
    });
    const editorToken = (
      await grafana(`/api/serviceaccounts/${String(editorAccount.id)}/tokens`, {
        method: 'POST',
        body: { name: 'alerts-smoke-editor-token' },
      })
    ).key;
    const envFile = join(tempRoot, 'grafana-editor.env');
    writeFileSync(envFile, `GRAFANA_SERVER=${grafanaBase}\nGRAFANA_TOKEN=${editorToken}\n`, {
      mode: 0o600,
    });

    const rulesDocument = parseYaml(readFileSync(RULES_FILE, 'utf8'));
    rulesDocument.environments = ENVS;
    const webDownRule = rulesDocument.groups[0].rules.find(
      (rule) => rule.uid === 'classroompath-web-caida'
    );
    if (!webDownRule) throw new Error('classroompath-web-caida rule missing from rules.yaml');
    const productionSelector = 'deployment_environment_name="production"';
    const expandedProductionSelector = `deployment_environment_name=~"production|${ENV_NEG_WEB_CIUDAD}|${ENV_NEG_WEB_VISITA}"`;
    for (const text of [webDownRule.data[0].model, webDownRule.annotations]) {
      const key = text.expr === undefined ? 'query' : 'expr';
      text[key] = String(text[key] ?? '').replaceAll(
        productionSelector,
        expandedProductionSelector
      );
      if (!text[key].includes(ENV_NEG_WEB_CIUDAD)) {
        throw new Error('web-caida query did not expand the production window branch');
      }
    }
    let expectedStart = '09:00';
    let expectedEnd = '21:00';
    const localHour = madridHour(new Date());
    if (localHour < 9 || localHour >= 21) {
      // The real interval stays 09:00-21:00 Europe/Madrid (covered by static
      // tests); outside that window widen only the temporary test copy.
      rulesDocument.muteTimes[0].time_intervals[0].times[0].start_time = '00:00';
      rulesDocument.muteTimes[0].time_intervals[0].times[0].end_time = '23:59';
      expectedStart = '00:00';
      expectedEnd = '23:59';
      console.log('Note: outside 09:00-21:00 Europe/Madrid, widening the test time interval.');
    }
    const rulesText = stringifyYaml(rulesDocument);
    const rulesFile = join(tempRoot, 'rules.smoke.yaml');
    writeFileSync(rulesFile, rulesText, { mode: 0o644 });

    function runApply({ tokenFile = envFile, rules = rulesFile, apply = true, extra = [] } = {}) {
      const args = [
        APPLY_SCRIPT,
        '--env-file',
        tokenFile,
        '--rules-file',
        rules,
        '--template-file',
        TEMPLATE_FILE,
        '--time-scale',
        String(TIME_SCALE),
        ...(apply ? ['--apply'] : []),
        ...extra,
      ];
      return spawnSync(process.execPath, args, {
        cwd: PROJECT_ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      });
    }

    const dryRun = runApply({ apply: false });
    if (dryRun.status !== 0) {
      throw new Error(`dry run failed: ${dryRun.stderr || dryRun.stdout}`);
    }
    if (!/Dry run/u.test(dryRun.stdout)) {
      throw new Error(`dry run did not report a dry run: ${dryRun.stdout}`);
    }
    if (dryRun.stdout.includes(editorToken) || dryRun.stderr.includes(editorToken)) {
      throw new Error('dry run printed the Grafana token');
    }

    const firstApply = runApply();
    if (firstApply.status !== 0) {
      throw new Error(`first apply failed: ${firstApply.stderr || firstApply.stdout}`);
    }
    if (firstApply.stdout.includes(editorToken) || firstApply.stderr.includes(editorToken)) {
      throw new Error('apply printed the Grafana token');
    }
    const mainGroupPath = `/api/v1/provisioning/folder/${FOLDER}/rule-groups/${FOLDER}`;
    const appliedGroup = await grafana(mainGroupPath);
    const mainGroupAfterFirst = JSON.stringify(appliedGroup);
    const appliedDiurno = await grafana('/api/v1/provisioning/mute-timings/classroompath-diurno');
    const appliedTimes = appliedDiurno?.time_intervals?.[0]?.times?.[0] ?? {};
    assertSmoke(
      appliedDiurno?.time_intervals?.[0]?.location === 'Europe/Madrid' &&
        appliedTimes.start_time === expectedStart &&
        appliedTimes.end_time === expectedEnd,
      `unexpected classroompath-diurno interval: ${JSON.stringify(appliedDiurno)}`
    );
    for (const rule of appliedGroup.rules ?? []) {
      const groupBy = rule.notification_settings?.group_by ?? [];
      for (const label of [
        'alertname',
        'grafana_folder',
        'deployment_environment_name',
        'service_name',
        'service_version',
        'usage_source',
      ]) {
        assertSmoke(
          groupBy.includes(label),
          `rule ${rule.uid} group_by misses ${label}: ${JSON.stringify(groupBy)}`
        );
      }
      for (const query of rule.data ?? []) {
        if (query.datasourceUid === 'grafanacloud-logs') {
          assertSmoke(
            query.model?.queryType === 'instant' && query.queryType === 'instant',
            `rule ${rule.uid} log query is not instant: ${JSON.stringify(query)}`
          );
        }
      }
      if (rule.uid === 'classroompath-limite-gratuito') {
        assertSmoke(
          !String(rule.data?.[0]?.model?.expr ?? '').includes('hour('),
          `free tier query still has hour(): ${String(rule.data?.[0]?.model?.expr ?? '')}`
        );
        assertSmoke(
          (rule.notification_settings?.active_time_intervals ?? []).includes(
            'classroompath-diurno'
          ),
          `free tier rule does not reference classroompath-diurno: ${JSON.stringify(rule.notification_settings)}`
        );
      }
    }

    const secondApply = runApply();
    if (secondApply.status !== 0) {
      throw new Error(`second apply failed: ${secondApply.stderr || secondApply.stdout}`);
    }
    if (!/No changes/u.test(secondApply.stdout)) {
      throw new Error(`second apply did not report no changes: ${secondApply.stdout}`);
    }
    const mainGroupAfterSecond = JSON.stringify(await grafana(mainGroupPath));
    if (mainGroupAfterFirst !== mainGroupAfterSecond) {
      throw new Error('second apply changed the rule group');
    }
    if (JSON.stringify(await grafana(foreignGroupPath)) !== foreignBefore) {
      throw new Error('a rule in another folder changed');
    }
    if (
      JSON.stringify(await grafana('/api/v1/provisioning/mute-timings/foreign-mute')) !==
      foreignMuteBefore
    ) {
      throw new Error('a foreign mute timing changed');
    }
    if (
      JSON.stringify(await grafana('/api/v1/provisioning/mute-timings/classroompath-diurno')) !==
      JSON.stringify(appliedDiurno)
    ) {
      throw new Error('second apply changed the time interval');
    }
    if (JSON.stringify(await grafana('/api/v1/provisioning/policies')) !== policiesBefore) {
      throw new Error('notification policies changed');
    }
    if (JSON.stringify(await grafana('/api/v1/provisioning/contact-points')) !== contactsBefore) {
      throw new Error('contact points changed');
    }

    const baseline = {
      [ENV_SIN_DATOS]: { host: false, pg: false, disk: { used: 40, free: 60 }, usage: false },
      [ENV_BASE_DATOS]: { host: true, pg: false, disk: { used: 40, free: 60 }, usage: false },
      [ENV_DISCO]: {
        host: true,
        pg: true,
        disk: { used: 86.31098621426803, free: 13.68901378573197 },
        usage: false,
      },
      [ENV_ERRORES]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_REINICIOS]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_RECHAZOS]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_RECHAZOS_PANEL]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_LIMITE]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: true },
      [ENV_NEG_DEPLOY]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_NEG_CUATRO]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_NEG_LOGIN]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_NEG_RASTREADOR]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_WEB_CAIDA]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_EXTENSION_CAIDA]: {
        host: true,
        pg: true,
        disk: { used: 40, free: 60 },
        usage: false,
      },
      [ENV_CERTIFICADO]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_CERTIFICADO_OK]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_SONDAS_PARADAS]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_NEG_WEB_CIUDAD]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
      [ENV_NEG_WEB_VISITA]: { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false },
    };
    const hostMetricsFor = (env) => {
      const state = baseline[env];
      const metrics = [];
      if (state.host) {
        metrics.push(metricPoint('system.uptime', 's', 100));
        metrics.push(
          metricPoint('system.filesystem.usage', 'By', state.disk.used, [
            stringAttr('state', 'used'),
          ])
        );
        metrics.push(
          metricPoint('system.filesystem.usage', 'By', state.disk.free, [
            stringAttr('state', 'free'),
          ])
        );
      }
      return metrics;
    };
    const pgMetricsFor = (env) =>
      baseline[env].pg ? [metricPoint('postgresql.connection.max', '{connection}', 100)] : [];
    let limiteHigh = true;
    const usageMetricsFor = (env) => {
      if (!baseline[env].usage) return [];
      const logsUsage = env === ENV_LIMITE && limiteHigh ? 85.4 : 50;
      const billableSeries = 50;
      return [
        metricPoint('grafanacloud_org_logs_usage', '{record}', logsUsage),
        metricPoint('grafanacloud_org_logs_included_usage', '{record}', 100),
        metricPoint('grafanacloud_org_metrics_billable_series', '{series}', billableSeries),
        metricPoint('grafanacloud_org_metrics_included_series', '{series}', 100),
      ];
    };

    const anomalies = {
      [ENV_ERRORES]: { errors5xx: true },
      [ENV_REINICIOS]: { serviceStarted: true },
      [ENV_RECHAZOS]: { rate429: true },
      [ENV_RECHAZOS_PANEL]: { rate429Panel: true },
      [ENV_NEG_RASTREADOR]: { scanner429: true },
      [ENV_NEG_DEPLOY]: { errors5xx: true, deployStarted: true },
      [ENV_NEG_CUATRO]: { four5xx: true },
      [ENV_NEG_LOGIN]: { login429: true },
    };
    const probeState = {
      [ENV_WEB_CAIDA]: { web: { spain: 0, paris: 0 } },
      [ENV_EXTENSION_CAIDA]: { web: { spain: 1, paris: 1 }, extension: 0 },
      [ENV_CERTIFICADO]: { web: { spain: 1, paris: 1 }, extension: 1, certDays: 5.5 },
      [ENV_CERTIFICADO_OK]: { web: { spain: 1, paris: 1 }, extension: 1, certDays: 30 },
      [ENV_NEG_WEB_CIUDAD]: { web: { spain: 0, paris: 1 } },
      [ENV_NEG_WEB_VISITA]: { web: { spain: 1, paris: 1 }, isolatedFailures: true },
    };
    for (const env of [
      ENV_SIN_DATOS,
      ENV_BASE_DATOS,
      ENV_DISCO,
      ENV_ERRORES,
      ENV_REINICIOS,
      ENV_RECHAZOS,
      ENV_RECHAZOS_PANEL,
      ENV_LIMITE,
      ENV_NEG_DEPLOY,
      ENV_NEG_CUATRO,
      ENV_NEG_LOGIN,
      ENV_NEG_RASTREADOR,
    ]) {
      probeState[env] = { web: { spain: 1, paris: 1 } };
    }
    const probeTicks = new Map();

    let running = true;
    const nextSend = new Map();
    const due = (key, intervalMs) => {
      const now = Date.now();
      const when = nextSend.get(key) ?? 0;
      if (now < when) return false;
      nextSend.set(key, now + intervalMs);
      return true;
    };

    async function sendLoop() {
      while (running) {
        const tasks = [];
        for (const env of ENVS) {
          if (due(`${env}:metrics`, 1500)) {
            tasks.push(sendMetrics(otlpUrl, env, 'host', hostMetricsFor(env)));
            const pg = pgMetricsFor(env);
            if (pg.length > 0) tasks.push(sendMetrics(otlpUrl, env, 'postgresql', pg));
          }
          if (baseline[env].usage && due(`${env}:usage`, 1500)) {
            tasks.push(sendMetrics(otlpUrl, env, 'usage', usageMetricsFor(env)));
          }
          const anomaly = anomalies[env] ?? {};
          if (anomaly.errors5xx && due(`${env}:errors5xx`, 1000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 5 }, () => httpLog(500, '/api/config'))
              )
            );
          }
          if (anomaly.serviceStarted && due(`${env}:starts`, 1000)) {
            for (const serviceName of ['classroompath-gateway', 'openpath-api']) {
              tasks.push(
                sendLogs(
                  otlpUrl,
                  env,
                  serviceName,
                  Array.from({ length: 3 }, () => serviceStartedLog())
                )
              );
            }
          }
          if (anomaly.rate429 && due(`${env}:rate429`, 1000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 6 }, () =>
                  httpLog(429, 'unmatched', 'v-smoke', 'global', 'machine')
                )
              )
            );
          }
          if (anomaly.rate429Panel && due(`${env}:rate429Panel`, 1000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 6 }, () =>
                  httpLog(429, 'unmatched', 'v-smoke', 'global', 'panel')
                )
              )
            );
          }
          if (anomaly.scanner429 && due(`${env}:scanner429`, 1000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 157 }, () =>
                  httpLog(429, 'unmatched', 'v-smoke', 'global', 'other')
                )
              )
            );
          }
          if (anomaly.deployStarted && due(`${env}:deployStart`, 4500)) {
            tasks.push(sendLogs(otlpUrl, env, 'classroompath-gateway', [serviceStartedLog()]));
          }
          if (anomaly.four5xx && due(`${env}:four5xx`, 6000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 4 }, () => httpLog(500, '/api/config'))
              )
            );
          }
          if (anomaly.login429 && due(`${env}:login429`, 1000)) {
            tasks.push(
              sendLogs(
                otlpUrl,
                env,
                'classroompath-gateway',
                Array.from({ length: 6 }, () => httpLog(429, 'unmatched', 'v-smoke', 'auth'))
              )
            );
          }
          if (probeState[env] && due(`${env}:probes`, 1000)) {
            const state = probeState[env];
            let forceFailure = false;
            if (state.isolatedFailures) {
              const tick = (probeTicks.get(env) ?? 0) + 1;
              probeTicks.set(env, tick);
              forceFailure = tick % 5 === 0;
            }
            tasks.push(sendProbeMetrics(otlpUrl, env, state, forceFailure));
          }
        }
        await Promise.allSettled(tasks);
        await sleep(100);
      }
    }

    const loopPromise = sendLoop();
    await sleep(1000);

    const expected = [
      { env: ENV_SIN_DATOS, title: 'Sin datos' },
      { env: ENV_BASE_DATOS, title: 'Base de datos caída' },
      { env: ENV_DISCO, title: 'Disco lleno' },
      { env: ENV_ERRORES, title: 'Errores nuestros' },
      { env: ENV_REINICIOS, title: 'Reinicios repetidos', service: 'classroompath-gateway' },
      { env: ENV_REINICIOS, title: 'Reinicios repetidos', service: 'openpath-api' },
      { env: ENV_RECHAZOS, title: 'Rechazos a equipos' },
      { env: ENV_RECHAZOS_PANEL, title: 'Rechazos a equipos' },
      { env: ENV_LIMITE, title: 'Límite gratuito' },
      { env: ENV_WEB_CAIDA, title: 'Web caída' },
      { env: ENV_EXTENSION_CAIDA, title: 'Extensión no disponible' },
      { env: ENV_CERTIFICADO, title: 'Certificado a punto de caducar' },
      { env: ENV_SONDAS_PARADAS, title: 'Sondas paradas' },
    ];
    const firingMatches = (messages, entry) =>
      firingMessages(messages, entry.env, entry.title, entry.service).length > 0;
    const resolvedMatches = (messages, entry) =>
      resolvedMessages(messages, entry.env, entry.title, entry.service).length > 0;
    try {
      await waitForAsync(
        'all firing Telegram messages',
        () => {
          const messages = readMessages(messagesFile);
          return expected.every((entry) => firingMatches(messages, entry)) ? messages : null;
        },
        { timeoutMs: 100_000, intervalMs: 500 }
      );
    } catch (error) {
      running = false;
      await loopPromise;
      const messages = readMessages(messagesFile);
      const missing = expected
        .filter((entry) => !firingMatches(messages, entry))
        .map((entry) => `${entry.env}/${entry.title}/${entry.service ?? '*'}`);
      const rules = await grafana('/api/prometheus/grafana/api/v1/rules').catch(() => null);
      const ruleStates = (rules?.data?.groups ?? []).flatMap((group) =>
        (group.rules ?? []).map((rule) => ({
          name: rule.name,
          state: rule.state,
          health: rule.health,
          lastError: rule.lastError,
          lastEvaluation: rule.lastEvaluation,
        }))
      );
      const received = messages.map((entry) => messageText(entry));
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; missing=${missing.join(', ')}; received=${JSON.stringify(received)}; rules=${JSON.stringify(ruleStates)}`
      );
    }

    const firingSnapshot = readMessages(messagesFile);
    if (firingMessages(firingSnapshot, ENV_SIN_DATOS, 'Base de datos caída').length > 0) {
      throw new Error('Sin datos also sent Base de datos caída when the server was also down');
    }
    for (const env of NEGATIVE_ENVS) {
      const messages = envMessages(firingSnapshot, env);
      if (messages.length > 0) {
        throw new Error(
          `negative scenario ${env} sent messages: ${messages.map((entry) => messageText(entry)).join(' | ')}`
        );
      }
    }
    const restartFiring = firingSnapshot.filter((entry) => {
      const text = messageText(entry);
      return (
        /(?:^|\n)Entorno: env-reinicios(?:\n|$)/u.test(text) &&
        text.includes('🔴') &&
        text.includes('<b>Reinicios repetidos</b>')
      );
    });
    if (restartFiring.length !== 2) {
      throw new Error(`expected 2 restart firing messages, got ${String(restartFiring.length)}`);
    }
    const erroresText = messageText(
      firingMessages(firingSnapshot, ENV_ERRORES, 'Errores nuestros')[0]
    );
    if (!erroresText.includes('Versión: v-smoke')) {
      throw new Error(`Errores nuestros message does not show the version: ${erroresText}`);
    }
    const discoText = messageText(firingMessages(firingSnapshot, ENV_DISCO, 'Disco lleno')[0]);
    if (!discoText.includes('Valor: 86 %') || discoText.includes('86.3')) {
      throw new Error(`Disco lleno value was not rounded to whole percent: ${discoText}`);
    }
    if (!discoText.includes('Mira qué carpeta ha crecido')) {
      throw new Error(`Disco lleno text does not match the agreed wording: ${discoText}`);
    }
    const rechazosText = messageText(
      firingMessages(firingSnapshot, ENV_RECHAZOS, 'Rechazos a equipos')[0]
    );
    if (!rechazosText.includes('equipos o el panel')) {
      throw new Error(`Rechazos a equipos text does not mention panel: ${rechazosText}`);
    }
    const limiteText = messageText(
      firingMessages(firingSnapshot, ENV_LIMITE, 'Límite gratuito')[0]
    );
    if (!limiteText.includes('Afecta a: registros') || !limiteText.includes('Valor: 85 %')) {
      throw new Error(`Límite gratuito message is missing source or rounded value: ${limiteText}`);
    }
    const webDownText = messageText(firingMessages(firingSnapshot, ENV_WEB_CAIDA, 'Web caída')[0]);
    if (!webDownText.includes('mira la conexión, el certificado y el proxy')) {
      throw new Error(`Web caída message does not say what to check: ${webDownText}`);
    }
    const extensionText = messageText(
      firingMessages(firingSnapshot, ENV_EXTENSION_CAIDA, 'Extensión no disponible')[0]
    );
    if (!extensionText.includes('Los equipos nuevos no podrán instalarla')) {
      throw new Error(`Extensión no disponible message is missing the impact: ${extensionText}`);
    }
    const certificateText = messageText(
      firingMessages(firingSnapshot, ENV_CERTIFICADO, 'Certificado a punto de caducar')[0]
    );
    if (!certificateText.includes('Valor: 5 días')) {
      throw new Error(`Certificado message is missing days remaining: ${certificateText}`);
    }
    const probesStoppedText = messageText(
      firingMessages(firingSnapshot, ENV_SONDAS_PARADAS, 'Sondas paradas')[0]
    );
    if (!probesStoppedText.includes('quien ha dejado de mirar es Grafana')) {
      throw new Error(`Sondas paradas message is missing its wording: ${probesStoppedText}`);
    }
    if (
      !probesStoppedText.includes('Testing &amp; synthetics') ||
      probesStoppedText.includes('Testing & synthetics')
    ) {
      throw new Error(`Sondas paradas message did not escape the ampersand: ${probesStoppedText}`);
    }
    const allAnomalyTexts = firingSnapshot.map((entry) => messageText(entry)).join('\n');
    if (!allAnomalyTexts.includes('&gt;=') || !allAnomalyTexts.includes('&#34;')) {
      throw new Error('Telegram HTML escaping was not applied to the query');
    }

    for (const env of Object.keys(anomalies)) {
      anomalies[env] = {};
    }
    baseline[ENV_SIN_DATOS] = { host: true, pg: true, disk: { used: 40, free: 60 }, usage: false };
    baseline[ENV_BASE_DATOS].pg = true;
    baseline[ENV_DISCO].disk = { used: 40, free: 60 };
    limiteHigh = false;
    probeState[ENV_WEB_CAIDA].web = { spain: 1, paris: 1 };
    probeState[ENV_EXTENSION_CAIDA].extension = 1;
    probeState[ENV_CERTIFICADO].certDays = 30;
    probeState[ENV_SONDAS_PARADAS] = { web: { spain: 1, paris: 1 } };

    let afterResolved;
    try {
      afterResolved = await waitForAsync(
        'all resolved Telegram messages',
        () => {
          const messages = readMessages(messagesFile);
          return expected.every((entry) => resolvedMatches(messages, entry)) ? messages : null;
        },
        { timeoutMs: 60_000, intervalMs: 500 }
      );
    } catch (error) {
      running = false;
      await loopPromise;
      const messages = readMessages(messagesFile);
      const missing = expected
        .filter((entry) => !resolvedMatches(messages, entry))
        .map((entry) => `${entry.env}/${entry.title}/${entry.service ?? '*'}`);
      throw new Error(
        `${error instanceof Error ? error.message : String(error)}; missing=${missing.join(', ')}; received=${JSON.stringify(messages.map((entry) => messageText(entry)))}`
      );
    }

    running = false;
    await loopPromise;

    for (const env of NEGATIVE_ENVS) {
      const messages = envMessages(afterResolved, env);
      if (messages.length > 0) {
        throw new Error(
          `negative scenario ${env} sent messages: ${messages.map((entry) => messageText(entry)).join(' | ')}`
        );
      }
    }
    if (firingMessages(afterResolved, ENV_SIN_DATOS, 'Base de datos caída').length > 0) {
      throw new Error('Sin datos also sent Base de datos caída after recovery');
    }
    const restartResolved = afterResolved.filter((entry) => {
      const text = messageText(entry);
      return (
        /(?:^|\n)Entorno: env-reinicios(?:\n|$)/u.test(text) &&
        text.includes('✅') &&
        text.includes('<b>Reinicios repetidos</b>')
      );
    });
    if (restartResolved.length !== 2) {
      throw new Error(
        `expected 2 restart recovery messages, got ${String(restartResolved.length)}`
      );
    }
    const resolvedEntries = afterResolved.filter((entry) => messageText(entry).includes('✅'));
    for (const entry of resolvedEntries) {
      const text = messageText(entry);
      if (
        !text.includes('Desde:') ||
        !text.includes(' hasta ') ||
        !text.includes('(hora de Madrid)')
      ) {
        throw new Error(`resolved message has no start/end range: ${text}`);
      }
      for (const forbidden of ['Consulta:', '<code>', 'Valor:', 'Versión:', 'Mira ']) {
        if (text.includes(forbidden)) {
          throw new Error(`resolved message still contains ${forbidden}: ${text}`);
        }
      }
    }
    const limiteResolved = messageText(
      resolvedMessages(afterResolved, ENV_LIMITE, 'Límite gratuito')[0]
    );
    if (!limiteResolved.includes('Afecta a: registros')) {
      throw new Error(`Límite gratuito recovery does not say logs/series: ${limiteResolved}`);
    }

    const viewerAccount = await grafana('/api/serviceaccounts', {
      method: 'POST',
      body: { name: 'alerts-smoke-viewer', role: 'Viewer', isDisabled: false },
    });
    const viewerToken = (
      await grafana(`/api/serviceaccounts/${String(viewerAccount.id)}/tokens`, {
        method: 'POST',
        body: { name: 'alerts-smoke-viewer-token' },
      })
    ).key;
    const viewerEnvFile = join(tempRoot, 'grafana-viewer.env');
    writeFileSync(viewerEnvFile, `GRAFANA_SERVER=${grafanaBase}\nGRAFANA_TOKEN=${viewerToken}\n`, {
      mode: 0o600,
    });
    const viewerRules = parseYaml(rulesText);
    viewerRules.groups[0].rules[0].annotations.summary = 'Permiso insuficiente';
    const viewerRulesFile = join(tempRoot, 'rules.viewer.yaml');
    writeFileSync(viewerRulesFile, stringifyYaml(viewerRules), { mode: 0o644 });
    const viewerApply = runApply({ tokenFile: viewerEnvFile, rules: viewerRulesFile });
    if (viewerApply.status === 0) {
      throw new Error('Viewer role was able to apply a rule change');
    }
    if (!/403|Forbidden|permission/iu.test(`${viewerApply.stdout}${viewerApply.stderr}`)) {
      throw new Error(`Viewer apply failed without a permission error: ${viewerApply.stderr}`);
    }
    if (JSON.stringify(await grafana(mainGroupPath)) !== mainGroupAfterSecond) {
      throw new Error('Viewer apply changed the rule group');
    }

    const brokenRules = parseYaml(rulesText);
    brokenRules.groups[0].rules = [
      {
        ...brokenRules.groups[0].rules[0],
        uid: 'regla-rota',
        title: 'Regla rota a propósito',
        noDataState: 'BROKEN',
      },
    ];
    const brokenRulesFile = join(tempRoot, 'rules.broken.yaml');
    writeFileSync(brokenRulesFile, stringifyYaml(brokenRules), { mode: 0o644 });
    const brokenApply = runApply({ rules: brokenRulesFile });
    if (brokenApply.status === 0) {
      throw new Error('broken rule was accepted');
    }
    if (
      !/Grafana rejected/iu.test(brokenApply.stderr) ||
      !brokenApply.stderr.includes('Regla rota a propósito')
    ) {
      throw new Error(`broken rule error did not name the rule: ${brokenApply.stderr}`);
    }
    if (brokenApply.stderr.includes(editorToken) || brokenApply.stdout.includes(editorToken)) {
      throw new Error('broken rule output printed the Grafana token');
    }
    if (JSON.stringify(await grafana(mainGroupPath)) !== mainGroupAfterSecond) {
      throw new Error('rejected broken rule changed the applied rule group');
    }

    const durationMs = Date.now() - startedAt;
    console.log(
      JSON.stringify(
        {
          ok: true,
          durationMs,
          minimumRole: 'Editor',
          messages: afterResolved.map((entry) => messageText(entry)),
        },
        null,
        2
      )
    );
  } finally {
    for (const container of containers.reverse()) {
      docker(['rm', '-f', container], { timeout: 30_000 });
    }
    if (networkCreated) docker(['network', 'rm', network], { timeout: 30_000 });
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
