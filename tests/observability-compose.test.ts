import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const COMPOSE_PATH = join(PROJECT_ROOT, 'docker/observability/docker-compose.yml');
const METRICS_COMPOSE_PATH = join(PROJECT_ROOT, 'docker/observability/docker-compose.metrics.yml');
const JOURNALD_COMPOSE_PATH = join(
  PROJECT_ROOT,
  'docker/observability/docker-compose.journald.yml'
);
const COLLECTOR_PATH = join(PROJECT_ROOT, 'docker/observability/collector.yaml');
const METRICS_PATH = join(PROJECT_ROOT, 'docker/observability/metrics.yaml');
const GENERATED_PATH = join(PROJECT_ROOT, 'docker/observability/log-filter.generated.yaml');
const IMAGE =
  'otel/opentelemetry-collector-contrib@sha256:f563e1c93442c64c14b6922c9ec92ef611b74af509987e17014e685d64f2b8d0';

test('observability Compose project is separate, pinned and hardened', () => {
  const composeText = readFileSync(COMPOSE_PATH, 'utf8');
  const compose = parseYaml(composeText);
  assert.equal(compose.name, 'classroompath-observability');

  const collector = compose.services.collector;
  assert.equal(collector.image, IMAGE);
  assert.equal(String(collector.user), '10001:10001');
  assert.equal(collector.read_only, true);
  assert.ok(Array.isArray(collector.cap_drop) && collector.cap_drop.includes('ALL'));
  assert.ok(collector.security_opt.includes('no-new-privileges:true'));
  assert.equal(collector.exec?.length ?? 0, 0);
  assert.equal(collector.restart, 'unless-stopped');
  assert.equal(String(collector.stop_grace_period), '30s');
  assert.equal(String(collector.mem_limit), '256m');
  assert.ok(Number(collector.pids_limit) > 0);
  assert.equal(collector.ports, undefined);
  assert.equal(String(collector.logging?.options?.['max-size']), '10m');
  assert.equal(String(collector.logging?.options?.['max-file']), '3');
  assert.ok(collector.tmpfs?.some((entry: string) => entry.startsWith('/tmp:')));
  assert.ok(Array.isArray(collector.networks) && collector.networks.length === 1);

  const command: string[] = collector.command;
  assert.ok(command.includes('--config=/etc/otelcol-contrib/collector.yaml'));
  assert.ok(command.includes('--config=/etc/otelcol-contrib/log-filter.generated.yaml'));
  assert.ok(command.includes('--feature-gates=stanza.synchronousLogEmitter'));
  assert.match(composeText, /stanza\.synchronousLogEmitter is required/u);

  const volumes: string[] = collector.volumes;
  assert.ok(volumes.includes('./collector.yaml:/etc/otelcol-contrib/collector.yaml:ro'));
  assert.ok(
    volumes.includes(
      './log-filter.generated.yaml:/etc/otelcol-contrib/log-filter.generated.yaml:ro'
    )
  );
  assert.ok(volumes.includes('gateway-logs:/logs/gateway:ro'));
  assert.ok(volumes.includes('api-logs:/logs/api:ro'));
  assert.ok(volumes.includes('collector-state:/state'));

  assert.equal(compose.volumes['gateway-logs'].external, true);
  assert.equal(
    compose.volumes['gateway-logs'].name,
    'classroompath-${OBSERVABILITY_ENVIRONMENT}_gateway-logs'
  );
  assert.equal(compose.volumes['api-logs'].external, true);
  assert.equal(
    compose.volumes['api-logs'].name,
    'classroompath-${OBSERVABILITY_ENVIRONMENT}_api-logs'
  );
  assert.equal(compose.volumes['collector-state'].external, undefined);
  assert.equal(compose.volumes['collector-state'].name, 'classroompath-observability-state');
});

test('collector configuration keeps the reading, queue and privacy settings', () => {
  const text = readFileSync(COLLECTOR_PATH, 'utf8');
  const config = parseYaml(text);

  for (const [receiverName, logPath, serviceName] of [
    ['file_log/gateway', '/logs/gateway/combined*.log', 'classroompath-gateway'],
    ['file_log/openpath', '/logs/api/combined*.log', 'openpath-api'],
  ] as const) {
    const receiver = config.receivers[receiverName];
    assert.ok(receiver, `missing ${receiverName}`);
    assert.deepEqual(receiver.include, [logPath]);
    assert.equal(receiver.start_at, 'beginning');
    assert.equal(receiver.storage, 'file_storage');
    assert.equal(receiver.include_file_name, false);
    assert.equal(receiver.include_file_path, false);
    assert.equal(receiver.retry_on_failure.max_elapsed_time, 0);
    assert.equal(receiver.retry_on_failure.enabled, true);
    assert.ok(
      receiver.operators.some(
        (operator: { field?: string; value?: string }) =>
          operator.field === 'resource["service.name"]' && operator.value === serviceName
      )
    );
    assert.ok(
      receiver.operators.some(
        (operator: { field?: string; value?: string }) =>
          operator.field === 'resource["deployment.environment.name"]' &&
          operator.value === '${env:OBSERVABILITY_ENVIRONMENT}'
      )
    );
  }

  assert.equal(config.processors.memory_limiter.limit_mib, 200);
  assert.equal(config.processors.memory_limiter.spike_limit_mib, 50);
  assert.equal(config.processors.filter, undefined);

  const exporter = config.exporters.otlp_http;
  assert.equal(exporter.endpoint, '${env:OBSERVABILITY_OTLP_ENDPOINT}');
  assert.equal(exporter.auth.authenticator, 'basic_auth/otlp');
  assert.equal(exporter.sending_queue.enabled, true);
  assert.equal(exporter.sending_queue.storage, 'file_storage');
  assert.equal(exporter.sending_queue.sizer, 'bytes');
  assert.equal(exporter.sending_queue.queue_size, 52428800);
  assert.equal(exporter.sending_queue.block_on_overflow, true);
  assert.equal(exporter.retry_on_failure.max_elapsed_time, 0);
  assert.equal(exporter.retry_on_failure.enabled, true);

  const storage = config.extensions.file_storage;
  assert.equal(storage.directory, '/state');
  assert.equal(storage.fsync, true);
  assert.equal(storage.compaction.on_start, true);
  assert.equal(storage.compaction.on_rebound, true);
  assert.equal(
    config.extensions['basic_auth/otlp'].client_auth.username,
    '${env:OBSERVABILITY_OTLP_USER}'
  );
  assert.equal(
    config.extensions['basic_auth/otlp'].client_auth.password,
    '${env:OBSERVABILITY_OTLP_TOKEN}'
  );
  assert.doesNotMatch(text, /\bbasicauth\b/u);

  assert.ok(config.service.extensions.includes('file_storage'));
  assert.ok(config.service.extensions.includes('basic_auth/otlp'));
  assert.equal(config.service.telemetry.logs.level, 'warn');
  assert.equal(config.service.telemetry.metrics.level, 'none');
  const pipeline = config.service.pipelines.logs;
  assert.deepEqual(pipeline.receivers, ['file_log/gateway', 'file_log/openpath']);
  assert.deepEqual(pipeline.processors, ['memory_limiter', 'transform', 'filter']);
  assert.deepEqual(pipeline.exporters, ['otlp_http']);

  const generated = parseYaml(readFileSync(GENERATED_PATH, 'utf8'));
  assert.equal(generated.processors.transform.error_mode, 'silent');
  assert.ok(generated.processors.transform.log_statements[0].statements.length > 20);
  const statements: string[] = generated.processors.transform.log_statements[0].statements;
  const emptySeverity = statements.indexOf('set(severity_text, "")');
  const firstSeverity = statements.findIndex((statement) =>
    statement.startsWith('set(severity_text, "error")')
  );
  assert.ok(emptySeverity >= 0 && emptySeverity < firstSeverity);
  assert.equal(generated.processors.filter.error_mode, 'silent');
  const conditions: string[] = generated.processors.filter.logs.log_record;
  assert.equal(conditions.length, 3);
  assert.match(conditions[0], /IsString\(body\) == false/u);
  assert.match(conditions[1], /unlisted message/u);
  assert.match(conditions[2], /severity_text/u);
  for (const condition of conditions) assert.ok(!condition.includes(' or '));

  const sessionsTransform = generated.processors['transform/sessions'];
  assert.equal(sessionsTransform.error_mode, 'silent');
  assert.ok(
    sessionsTransform.log_statements[1].statements.some((statement: string) =>
      statement.includes('set(body, "Database session sample")')
    )
  );
  const sessionsFilter = generated.processors['filter/sessions'];
  assert.equal(sessionsFilter.error_mode, 'silent');
  assert.equal(sessionsFilter.logs.log_record.length, 3);
});

test('the internal OpenPath API service does not publish host ports', () => {
  const compose = parseYaml(readFileSync(join(PROJECT_ROOT, 'docker/docker-compose.yml'), 'utf8'));
  const api = compose.services.api;
  assert.ok(api.expose?.includes('3000'));
  assert.equal(api.ports, undefined);
});

test('the Collector image digest is defined only in the Compose file', () => {
  const composeText = readFileSync(COMPOSE_PATH, 'utf8');
  const startText = readFileSync(join(PROJECT_ROOT, 'scripts/start-observability.sh'), 'utf8');
  const smokeText = readFileSync(
    join(PROJECT_ROOT, 'scripts/observability-leak-smoke.mjs'),
    'utf8'
  );
  const digestPattern = /@sha256:[0-9a-f]{64}/gu;
  const collectorDigest = IMAGE.match(digestPattern)?.[0] ?? '';
  assert.deepEqual(composeText.match(digestPattern), [collectorDigest]);
  assert.ok(!startText.includes(collectorDigest));
  assert.ok(!smokeText.includes(collectorDigest));
  assert.match(startText, /config --images/u);
  assert.match(smokeText, /config --images/u);
});

test('CI checks the generated filter and runs the leak smoke, and sync regenerates it', () => {
  const ci = parseYaml(readFileSync(join(PROJECT_ROOT, '.github/workflows/ci.yml'), 'utf8'));
  const typecheckRuns: string = ci.jobs['typecheck-ratchet'].steps
    .map((step: { run?: string }) => step.run ?? '')
    .join('\n');
  assert.match(typecheckRuns, /npm run observability:filter:check/u);

  const opsRuns: string = ci.jobs['ops-regression'].steps
    .map((step: { run?: string }) => step.run ?? '')
    .join('\n');
  assert.match(opsRuns, /npm run test:observability-leak/u);

  const releaseAutomationRuns: string = ci.jobs['release-automation'].steps
    .map((step: { run?: string }) => step.run ?? '')
    .join('\n');
  assert.match(releaseAutomationRuns, /npm run test:observability-leak/u);

  const syncText = readFileSync(join(PROJECT_ROOT, '.github/workflows/sync-openpath.yml'), 'utf8');
  assert.doesNotMatch(
    syncText,
    /observability-leak-smoke|test:observability-leak/u,
    'sync-openpath must not run the Docker leak smoke'
  );
  const sync = parseYaml(syncText);
  const lockStep = sync.jobs.sync.steps.find((step: { name?: string }) =>
    String(step.name).includes('Sync ClassroomPath lockfile')
  );
  assert.ok(lockStep);
  const run = String(lockStep.run);
  assert.ok(run.indexOf('npm ci') < run.indexOf('npm run observability:filter'));
  assert.match(run, /npm run observability:filter:check/u);
  assert.match(run, /git add docker\/observability\/log-filter\.generated\.yaml/u);
  assert.ok(!String(lockStep.if).includes('mode.outputs.mode'));

  const pkg = JSON.parse(readFileSync(join(PROJECT_ROOT, 'package.json'), 'utf8'));
  assert.equal(
    pkg.scripts['observability:filter'],
    'node scripts/generate-observability-filter.mjs'
  );
  assert.equal(
    pkg.scripts['observability:filter:check'],
    'node scripts/generate-observability-filter.mjs --check'
  );
  assert.equal(pkg.scripts['test:observability-leak'], 'node scripts/observability-leak-smoke.mjs');

  const dockerDocs = readFileSync(join(PROJECT_ROOT, 'docs/DOCKER.md'), 'utf8');
  const envDocs = readFileSync(join(PROJECT_ROOT, 'docs/contracts/env.md'), 'utf8');
  for (const docs of [dockerDocs, envDocs]) {
    for (const variable of [
      'OBSERVABILITY_OTLP_ENDPOINT',
      'OBSERVABILITY_OTLP_USER',
      'OBSERVABILITY_OTLP_TOKEN',
      'OBSERVABILITY_ENVIRONMENT',
      'OBSERVABILITY_PG_USER',
      'OBSERVABILITY_PG_PASSWORD',
      'OBSERVABILITY_PG_DATABASE',
    ]) {
      assert.ok(docs.includes(variable), `docs missing ${variable}`);
    }
  }
  for (const docs of [dockerDocs, envDocs]) {
    assert.match(docs, /provision-observability-db-user\.sh/u);
  }
  assert.match(dockerDocs, /docker-compose\.metrics\.yml/u);
  assert.match(dockerDocs, /metrics\.yaml/u);
});

test('metrics overlay extends the Compose collector without relaxing its hardening', () => {
  const baseText = readFileSync(COMPOSE_PATH, 'utf8');
  const overlayText = readFileSync(METRICS_COMPOSE_PATH, 'utf8');
  const overlay = parseYaml(overlayText);

  assert.deepEqual(Object.keys(overlay.services), ['collector']);
  const collector = overlay.services.collector;
  assert.equal(collector.image, undefined, 'overlay must not repeat the image digest');
  assert.equal(collector.user, undefined);
  assert.equal(collector.privileged, undefined);
  assert.equal(collector.ports, undefined);
  assert.equal(collector.network_mode, undefined);
  assert.equal(collector.pid, undefined);
  assert.equal(collector.devices, undefined);
  assert.doesNotMatch(overlayText, /docker\.sock/u);
  assert.doesNotMatch(overlayText, /read_only\s*:\s*false/u);
  assert.doesNotMatch(overlayText, /priviledged|privileged\s*:\s*true/u);

  const command: string[] = collector.command;
  assert.ok(command.includes('--config=/etc/otelcol-contrib/collector.yaml'));
  assert.ok(command.includes('--config=/etc/otelcol-contrib/log-filter.generated.yaml'));
  assert.ok(command.includes('--config=/etc/otelcol-contrib/metrics.yaml'));
  assert.ok(command.includes('--feature-gates=stanza.synchronousLogEmitter'));

  assert.deepEqual(collector.extra_hosts, ['host.docker.internal:host-gateway']);
  assert.deepEqual(collector.volumes, ['./metrics.yaml:/etc/otelcol-contrib/metrics.yaml:ro']);
  assert.equal(
    collector.environment.OBSERVABILITY_PG_ENDPOINT,
    '${OBSERVABILITY_PG_ENDPOINT:-host.docker.internal:5432}'
  );
  for (const key of [
    'OBSERVABILITY_PG_USER',
    'OBSERVABILITY_PG_PASSWORD',
    'OBSERVABILITY_PG_DATABASE',
  ]) {
    assert.equal(
      collector.environment[key],
      '${' + key + ':?' + key + ' is required}',
      `${key} must be required`
    );
  }

  const base = parseYaml(baseText);
  assert.equal(base.services.collector.user, '10001:10001');
  assert.equal(base.services.collector.read_only, true);
  assert.equal(base.services.collector.ports, undefined);
  assert.ok(base.services.collector.cap_drop.includes('ALL'));
  assert.ok(base.services.collector.security_opt.includes('no-new-privileges:true'));
});

test('journald overlay extends only the Collector driver without relaxing hardening', () => {
  const overlayText = readFileSync(JOURNALD_COMPOSE_PATH, 'utf8');
  const overlay = parseYaml(overlayText, { logLevel: 'silent' });

  assert.deepEqual(Object.keys(overlay.services), ['collector']);
  const collector = overlay.services.collector;
  assert.deepEqual(collector.logging, { driver: 'journald', options: {} });
  assert.equal(collector.image, undefined, 'overlay must not repeat the image digest');
  assert.equal(collector.user, undefined);
  assert.equal(collector.privileged, undefined);
  assert.equal(collector.ports, undefined);
  assert.equal(collector.network_mode, undefined);
  assert.equal(collector.pid, undefined);
  assert.equal(collector.devices, undefined);
  assert.equal(collector.read_only, undefined);
  assert.equal(collector.cap_drop, undefined);
  assert.equal(collector.security_opt, undefined);
  assert.equal(collector.volumes, undefined);
  assert.doesNotMatch(overlayText, /docker\.sock/u);
  assert.doesNotMatch(overlayText, /read_only\s*:\s*false/u);
  assert.doesNotMatch(overlayText, /priviledged|privileged\s*:\s*true/u);

  const dockerDocs = readFileSync(join(PROJECT_ROOT, 'docs/DOCKER.md'), 'utf8');
  assert.match(dockerDocs, /docker-compose\.journald\.yml/u);
});

test('metrics configuration has no credentials, no per-table metrics and closed filters', () => {
  const text = readFileSync(METRICS_PATH, 'utf8');
  const config = parseYaml(text);

  for (const receiverName of ['postgresql/metrics', 'postgresql/sessions']) {
    const receiver = config.receivers[receiverName];
    assert.ok(receiver, `missing ${receiverName}`);
    assert.equal(receiver.endpoint, '${env:OBSERVABILITY_PG_ENDPOINT}');
    assert.equal(receiver.username, '${env:OBSERVABILITY_PG_USER}');
    assert.equal(receiver.password, '${env:OBSERVABILITY_PG_PASSWORD}');
    assert.equal(receiver.connect_database, '${env:OBSERVABILITY_PG_DATABASE}');
  }
  const metricsReceiver = config.receivers['postgresql/metrics'];
  assert.deepEqual(metricsReceiver.databases, ['${env:OBSERVABILITY_PG_DATABASE}']);
  assert.equal(metricsReceiver.collection_interval, '${env:OBSERVABILITY_METRICS_INTERVAL:-60s}');
  assert.equal(metricsReceiver.timeout, '10s');
  assert.equal(
    config.receivers['postgresql/sessions'].collection_interval,
    '${env:OBSERVABILITY_SESSIONS_INTERVAL:-15s}'
  );
  assert.equal(config.receivers['postgresql/sessions'].timeout, '10s');
  assert.equal(
    config.receivers['host_metrics'].collection_interval,
    '${env:OBSERVABILITY_METRICS_INTERVAL:-60s}'
  );
  assert.equal(config.receivers.host_metrics.scrapers.filesystem.include_virtual_filesystems, true);
  assert.match(text, /A Docker volume is mounted as a bind mount/u);

  const disabledMetrics = Object.keys(metricsReceiver.metrics);
  for (const metric of [
    'postgresql.table.size',
    'postgresql.table.count',
    'postgresql.index.size',
    'postgresql.index.scans',
    'postgresql.rows',
    'postgresql.operations',
  ]) {
    assert.ok(disabledMetrics.includes(metric), `missing disabled metric ${metric}`);
    assert.equal(metricsReceiver.metrics[metric].enabled, false);
  }
  assert.equal(metricsReceiver.metrics['postgresql.blks_hit'].enabled, true);
  assert.equal(metricsReceiver.metrics['postgresql.blks_read'].enabled, true);
  assert.equal(metricsReceiver.metrics['postgresql.deadlocks'].enabled, true);
  assert.doesNotMatch(text, /(?:password|token)\s*:\s*['"]?[0-9a-zA-Z_-]{6,}/u);

  assert.ok(config.processors['transform/metrics']);
  assert.ok(config.processors['filter/metrics']);
  assert.equal(config.processors['transform/sessions'], undefined);
  assert.equal(config.processors['filter/sessions'], undefined);
  assert.equal(config.service.extensions, undefined);

  const exporter = config.exporters['otlp_http/metrics'];
  assert.equal(exporter.endpoint, '${env:OBSERVABILITY_OTLP_ENDPOINT}');
  assert.equal(exporter.auth.authenticator, 'basic_auth/otlp');
  assert.equal(exporter.sending_queue.enabled, true);
  assert.equal(exporter.sending_queue.storage, undefined);
  assert.notEqual(exporter.sending_queue.block_on_overflow, true);
  assert.equal(exporter.retry_on_failure.enabled, true);
  assert.equal(exporter.retry_on_failure.max_elapsed_time, '5m');

  for (const [pipelineName, receiver, processors, exporterName] of [
    [
      'metrics/host',
      'host_metrics',
      ['memory_limiter', 'transform/metrics', 'filter/metrics', 'resource/host'],
      'otlp_http/metrics',
    ],
    [
      'metrics/postgresql',
      'postgresql/metrics',
      ['memory_limiter', 'transform/metrics', 'filter/metrics', 'resource/postgresql'],
      'otlp_http/metrics',
    ],
    [
      'logs/sessions',
      'postgresql/sessions',
      ['memory_limiter', 'transform/sessions', 'filter/sessions', 'resource/postgresql'],
      'otlp_http',
    ],
  ] as const) {
    const pipeline = config.service.pipelines[pipelineName];
    assert.deepEqual(pipeline.receivers, [receiver]);
    assert.deepEqual(pipeline.processors, processors);
    assert.deepEqual(pipeline.exporters, [exporterName]);
  }
});
