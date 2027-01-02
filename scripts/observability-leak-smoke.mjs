#!/usr/bin/env node
/**
 * End-to-end leak smoke test for the observability Collector.
 *
 * Runs the real configuration from docker/observability/ against a second
 * Collector that writes received OTLP to a file on an internal Docker network.
 * Sensitive marks are injected through every line field and path; the test
 * checks received records, the on-disk queue and the Collector logs.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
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
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const COMPOSE_PATH = resolve(PROJECT_ROOT, 'docker/observability/docker-compose.yml');
const REAL_CONFIG = resolve(PROJECT_ROOT, 'docker/observability/collector.yaml');
const REAL_FILTER = resolve(PROJECT_ROOT, 'docker/observability/log-filter.generated.yaml');
let collectorImage = '';

const TABLE_FIELDS = [
  'timestamp',
  'level',
  'service.version',
  'requestId',
  'http.request.method',
  'http.route',
  'http.response.status_code',
  'durationMs',
  'openpath.rate_limit.limit',
  'code.line.number',
  'aborted',
  'slow',
  'trpc.procedures',
  'trpc.result_codes',
  'openpath.result.reason',
  'openpath.machine.id',
  'openpath.classroom.id',
  'openpath.group.id',
  'openpath.request.id',
  'user.id',
  'user.role',
  'openpath.sse.close_reason',
  'openpath.rate_limit.bucket',
  'openpath.rate_limit.target',
  'openpath.rate_limit.key_type',
  'error.type',
  'db.response.status_code',
  'code.file.path',
  'code.function.name',
  'process.runtime.version',
];
const EXPECTED_ATTRIBUTE_KEYS = TABLE_FIELDS.filter(
  (field) => field !== 'timestamp' && field !== 'level'
).sort();

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * @param {string[]} args
 * @param {{ encoding?: 'utf8' | 'buffer'; maxBuffer?: number; timeout?: number; env?: NodeJS.ProcessEnv }} [options]
 * @returns {any}
 */
function docker(args, options = {}) {
  return spawnSync('docker', args, {
    encoding: options.encoding ?? 'utf8',
    maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
    timeout: options.timeout ?? 120_000,
    env: options.env ?? process.env,
  });
}

function resolveCollectorImage() {
  const result = docker(
    [
      'compose',
      '--project-directory',
      dirname(COMPOSE_PATH),
      '-f',
      COMPOSE_PATH,
      'config',
      '--images',
    ],
    {
      env: {
        ...process.env,
        OBSERVABILITY_OTLP_ENDPOINT: 'http://collector.invalid:4318',
        OBSERVABILITY_OTLP_USER: 'smoke-user',
        OBSERVABILITY_OTLP_TOKEN: 'smoke-token',
        OBSERVABILITY_ENVIRONMENT: 'staging',
      },
    }
  );
  if (result.status !== 0) {
    throw new Error(
      `docker compose config --images failed (status ${String(result.status)}): ${String(result.stderr ?? '').trim()}`
    );
  }
  const images = String(result.stdout ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  if (images.length !== 1) {
    throw new Error(`expected exactly one Collector image from Compose, got: ${images.join(', ')}`);
  }
  return images[0];
}

/**
 * @param {string[]} args
 * @param {{ encoding?: 'utf8' | 'buffer'; timeout?: number }} [options]
 * @returns {any}
 */
function mustDocker(args, { encoding = 'utf8', timeout = 120_000 } = {}) {
  const result = docker(args, { encoding, timeout });
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8')
      : String(result.stderr ?? '');
    throw new Error(
      `docker ${args.join(' ')} failed (status ${String(result.status)}): ${stderr.trim() || result.error || ''}`
    );
  }
  return encoding === 'buffer' ? result.stdout : String(result.stdout ?? '');
}

function waitFor(label, check, { timeoutMs = 30_000, intervalMs = 200 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    sleep(intervalMs);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function parseAttributeValue(value) {
  if (!value) return undefined;
  if ('stringValue' in value) return value.stringValue;
  if ('boolValue' in value) return value.boolValue;
  if ('intValue' in value) return Number(value.intValue);
  if ('doubleValue' in value) return Number(value.doubleValue);
  if ('arrayValue' in value) return value.arrayValue;
  if ('kvlistValue' in value) return value.kvlistValue;
  return value;
}

function stateQueueText(containerName) {
  // The sending queue is the file the exporter keeps under /state; the
  // receiver's own offset database is not the outgoing queue.
  const result = docker(['cp', `${containerName}:/state/exporter_otlp_http__logs`, '-'], {
    encoding: 'buffer',
  });
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8')
      : String(result.stderr ?? '');
    throw new Error(
      `docker cp ${containerName}:/state/exporter_otlp_http__logs failed (status ${String(result.status)}): ${stderr.trim() || result.error || ''}`
    );
  }
  const text = result.stdout.toString('latin1');
  if (text.length === 0) {
    throw new Error(
      `docker cp ${containerName}:/state/exporter_otlp_http__logs returned empty text`
    );
  }
  return text;
}

function containerLogs(containerName) {
  const result = docker(['logs', containerName], { encoding: 'buffer' });
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8')
      : String(result.stderr ?? '');
    throw new Error(
      `docker logs ${containerName} failed (status ${String(result.status)}): ${stderr.trim() || result.error || ''}`
    );
  }
  return `${result.stdout.toString('utf8')}\n${result.stderr.toString('utf8')}`;
}

function createDestinationConfig(filePath) {
  const content = `receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  file:
    path: /out/received.jsonl
    flush_interval: 100ms
service:
  telemetry:
    logs:
      level: warn
    metrics:
      level: none
  pipelines:
    logs:
      receivers: [otlp]
      exporters: [file]
`;
  writeFileSync(filePath, content, { mode: 0o644 });
}

function writeEnvFile(filePath, { endpoint, token, environment = 'staging' }) {
  writeFileSync(
    filePath,
    [
      `OBSERVABILITY_OTLP_ENDPOINT=${endpoint}`,
      `OBSERVABILITY_OTLP_USER=smoke-user`,
      `OBSERVABILITY_OTLP_TOKEN=${token}`,
      `OBSERVABILITY_ENVIRONMENT=${environment}`,
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
}

function combinedLogFiles(dir) {
  return readdirSync(dir)
    .filter((name) => /^combined.*\.log$/u.test(name))
    .sort();
}

function readCombinedLogText(workDir) {
  const dir = join(workDir, 'logs');
  return combinedLogFiles(dir)
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('');
}

function combinedLineCount(dir) {
  return combinedLogFiles(dir).reduce(
    (sum, name) =>
      sum +
      readFileSync(join(dir, name), 'utf8')
        .split(/\r?\n/u)
        .filter((line) => line.length > 0).length,
    0
  );
}

function runRealLogger({ modulePath, scriptPath, workDir, version, loggerCalls }) {
  const sourcePath = modulePath;
  const code = `
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
void (async () => {
  const calls = ${JSON.stringify(loggerCalls)};
  const firstClock = calls.find((call) => call.clock !== undefined)?.clock;
  if (firstClock !== undefined) {
    mock.timers.enable({ apis: ['Date', 'setInterval'], now: firstClock });
  }
  const loggerModule = await import(${JSON.stringify(pathToFileURL(sourcePath).href)});
  const logger = loggerModule.logger;
  let clock = firstClock;
  for (const call of calls) {
    if (call.clock !== undefined && call.clock !== clock) {
      mock.timers.setTime(call.clock);
      mock.timers.tick(60_000);
      clock = call.clock;
    }
    logger[call.level](call.message, call.meta);
  }
  setTimeout(() => process.exit(0), 600);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
  writeFileSync(scriptPath, code, 'utf8');
  mkdirSync(workDir, { recursive: true });
  const result = spawnSync(resolve(PROJECT_ROOT, 'node_modules/.bin/tsx'), [scriptPath], {
    cwd: workDir,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      LOG_LEVEL: 'debug',
      SERVICE_VERSION: version,
      TSX_TSCONFIG_PATH: join(dirname(scriptPath), 'tsconfig.json'),
      // tsx's CLI IPC socket lives under TMPDIR and has a short path limit.
      TMPDIR: '/tmp',
    },
    encoding: 'utf8',
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(
      `Real logger generation failed: ${result.stderr || result.stdout || result.error}`
    );
  }
}

function writeRealLoggerConfig(tempRoot) {
  const tsconfigPath = join(tempRoot, 'tsconfig.json');
  writeFileSync(
    tsconfigPath,
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          baseUrl: PROJECT_ROOT,
          paths: {
            '@openpath/shared/request-log': ['upstream/openpath/shared/src/request-log.ts'],
          },
        },
      },
      null,
      2
    )
  );
}

function createMarks(serverToken) {
  const suffix = randomBytes(3).toString('hex');
  const hexPart = () => randomBytes(4).toString('hex');
  const studentId = `user_${hexPart()}`;
  const missingRoleId = `user_${hexPart()}`;
  const studentRoleId = `user_${hexPart()}`;
  const nonTextRoleId = `user_${hexPart()}`;
  const sqlValue = `sql-${suffix}-value`;
  const marks = {
    suffix,
    envToken: serverToken,
    token: `tok-${suffix}-secret`,
    jwt: `eyJhbGciOiJIUzI1NiJ9.${suffix}.firma-secreta`,
    email: `alumno.${suffix}@example.invalid`,
    emailEncoded: `alumno.${suffix}%40example.invalid`,
    ipv4: '203.0.113.42',
    ipv6: `2001:db8:${suffix.slice(0, 4)}::42`,
    domain: `dominio-${suffix}.example.invalid`,
    url: `https://portal-${suffix}.example.invalid/ruta?token=tok-${suffix}-secret&email=alumno.${suffix}%40example.invalid`,
    reason: `motivo-${suffix}`,
    origin: `https://origen-${suffix}.example.invalid/pagina?x=1`,
    personHost: 'portatil-maria-garcia',
    personDotted: 'maria.garcia',
    domainNoHyphen: `dominio${suffix}.example.invalid`,
    tokenUnderscore: `tok_${suffix}_secret`,
    userAgent: `Mozilla/5.0-${suffix}-alumno`,
    sql: sqlValue,
    sqlMessage: `invalid input syntax for type uuid: "${sqlValue}"`,
    studentId,
    missingRoleId,
    studentRoleId,
    nonTextRoleId,
    badTimestamp: `MARCA-FECHA-${suffix}`,
    badField: `MARCA-CAMPO-${suffix}`,
    badTarget: `MARCA-OBJETIVO-${suffix}`,
  };
  if (marks.personHost.length !== 21) throw new Error('personHost mark must be 21 characters');
  return marks;
}

function buildContentFixture(gatewayDir, upstreamDir, tempRoot, marks) {
  const gatewayVersion = '1'.repeat(40);
  const gatewayVersion2 = '4'.repeat(40);
  const apiVersion = '2'.repeat(40);
  const nowIso = new Date().toISOString();
  const twoHourTimeMs = Date.now() - 2 * 60 * 60 * 1000;
  const twoHourIso = new Date(twoHourTimeMs).toISOString();
  const testId = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
  const ids = {
    twoHour: testId(1),
    epoch1970: testId(2),
    epoch2099: testId(3),
    unlistedRoute: testId(4),
    unlistedReason: testId(5),
    unlistedProcedure: testId(6),
    unlistedBucket: testId(7),
    secondVersion: testId(8),
    sentinelGateway: testId(9),
    sentinelApi: testId(10),
    unlistedTarget: testId(11),
  };

  const baseValid = {
    level: 'info',
    message: 'HTTP request completed',
    'service.version': gatewayVersion,
    requestId: 'abcdefghijklmnopqrstu',
    'http.request.method': 'GET',
    'http.route': '/cp/health',
    'http.response.status_code': 200,
    durationMs: 12.5,
    aborted: false,
    slow: false,
    'trpc.procedures': 'auth.login,requests.create',
    'trpc.result_codes': 'OK,UNAUTHORIZED',
    'openpath.result.reason': 'rate_limited,request_not_found',
    'openpath.machine.id': 'machine_12345678',
    'openpath.classroom.id': 'room_12345678',
    'openpath.group.id': '123e4567-e89b-12d3-a456-426614174000',
    'openpath.request.id': 'req_abcdefgh',
    'user.id': 'user_12345678',
    'user.role': 'teacher',
    'openpath.sse.close_reason': 'client_closed',
    'openpath.rate_limit.limit': 5,
    'openpath.rate_limit.bucket': 'auth',
    'openpath.rate_limit.target': 'machine',
    'openpath.rate_limit.key_type': 'ip',
    'error.type': 'TypeError',
    'db.response.status_code': '23505',
    'code.file.path': 'api/dist/lib/foo.js',
    'code.line.number': 42,
    'code.function.name': 'Object.<anonymous>',
    'process.runtime.version': 'v22.15.0',
  };

  const gatewayLines = [];
  const apiLines = [];
  const gatewayFixtureLines = [];
  const apiFixtureLines = [];
  let expectedRecords = 0;

  // Real logger lines from both services. Their production Winston format
  // includes the fields and scrubbing that production uses.
  const gatewayLoggerScript = join(tempRoot, 'gen-gateway.ts');
  const apiLoggerScript = join(tempRoot, 'gen-api.ts');
  const gatewayRealDir = join(tempRoot, 'gen-gateway');
  const apiRealDir = join(tempRoot, 'gen-api');
  runRealLogger({
    modulePath: resolve(PROJECT_ROOT, 'api/src/lib/logger.ts'),
    scriptPath: gatewayLoggerScript,
    workDir: gatewayRealDir,
    version: gatewayVersion,
    loggerCalls: [
      {
        clock: Date.parse('2031-01-01T12:00:00.000Z'),
        level: 'info',
        message: 'HTTP request completed',
        meta: {
          requestId: 'realgateway0000000001',
          'http.request.method': 'POST',
          'http.route': '/cp/health',
          'http.response.status_code': 201,
          durationMs: 2.5,
          aborted: false,
          slow: false,
          'trpc.procedures': 'auth.login,requests.create',
          'trpc.result_codes': 'OK,UNAUTHORIZED',
          'openpath.result.reason': 'rate_limited,request_not_found',
          'openpath.machine.id': 'machine_12345678',
          'openpath.classroom.id': 'room_12345678',
          'openpath.group.id': '123e4567-e89b-12d3-a456-426614174000',
          'openpath.request.id': 'appreq_0123456789abcdef0123456789abcdef',
          'user.id': 'user_12345678',
          'user.role': 'teacher',
          'openpath.sse.close_reason': 'client_closed',
          'openpath.rate_limit.limit': 5,
          'openpath.rate_limit.bucket': 'auth',
          'openpath.rate_limit.target': 'machine',
          'openpath.rate_limit.key_type': 'ip',
          'error.type': 'TypeError',
          'db.response.status_code': '23505',
          'code.file.path': 'api/dist/lib/logger.js',
          'code.line.number': 77,
          'code.function.name': 'Object.<anonymous>',
          'process.runtime.version': process.version,
          path: `/w/${marks.token}/whitelist.txt?token=${marks.token}`,
          ip: marks.ipv4,
          userAgent: marks.userAgent,
          error: marks.sqlMessage,
          stack: `Error ${marks.jwt}`,
        },
      },
      {
        clock: Date.parse('2031-01-02T12:00:00.000Z'),
        level: 'warn',
        message: 'tRPC request failed',
        meta: {
          requestId: 'realgateway0000000002',
          path: marks.reason,
          code: 'UNAUTHORIZED',
          error: marks.sqlMessage,
          stack: marks.jwt,
          'user.id': marks.studentId,
          'user.role': 'student',
        },
      },
    ],
  });
  runRealLogger({
    modulePath: resolve(PROJECT_ROOT, 'upstream/openpath/api/src/lib/logger.ts'),
    scriptPath: apiLoggerScript,
    workDir: apiRealDir,
    version: apiVersion,
    loggerCalls: [
      {
        level: 'info',
        message: 'HTTP request completed',
        meta: {
          requestId: 'realapi00000000000001',
          'http.request.method': 'GET',
          'http.route': '/api/enroll/:classroomId',
          'http.response.status_code': 200,
          durationMs: 3.5,
          aborted: false,
          slow: true,
          'trpc.procedures': 'unknown',
          'trpc.result_codes': 'OK',
          'openpath.result.reason': 'request_not_found,rate_limited',
          'openpath.machine.id': 'machine_abcdef12',
          'openpath.classroom.id': 'room_abcdef12',
          'openpath.group.id': '__unrestricted__',
          'openpath.request.id': 'req_ABCDEFGH',
          'user.id': 'user_deadbeef',
          'user.role': 'admin',
          'openpath.sse.close_reason': 'server_closed',
          'openpath.rate_limit.limit': 10,
          'openpath.rate_limit.bucket': 'public_request',
          'openpath.rate_limit.target': 'machine',
          'openpath.rate_limit.key_type': 'machine_token',
          'error.type': 'Error',
          'db.response.status_code': '42P01',
          'code.file.path': 'dist/src/lib/logger.js',
          'code.line.number': 88,
          'code.function.name': 'Server.<anonymous>',
          'process.runtime.version': process.version,
          path: marks.origin,
          ip: marks.ipv6,
          userAgent: `Bearer ${marks.jwt}`,
          error: marks.sqlMessage,
        },
      },
      {
        level: 'debug',
        message: 'Database connection successful',
        meta: {
          timestamp: { leaked: marks.reason },
          error: { message: marks.sqlMessage, stack: marks.jwt },
        },
      },
    ],
  });

  const gatewayRealFiles = combinedLogFiles(join(gatewayRealDir, 'logs'));
  if (
    !gatewayRealFiles.some((name) => name.includes('2031-01-01')) ||
    !gatewayRealFiles.some((name) => name.includes('2031-01-02'))
  ) {
    throw new Error(
      `Real gateway logger did not split the day: ${gatewayRealFiles.join(', ') || '(none)'}`
    );
  }
  const gatewayRealLines = readCombinedLogText(gatewayRealDir).split(/\r?\n/u).filter(Boolean);
  const apiRealLines = readCombinedLogText(apiRealDir).split(/\r?\n/u).filter(Boolean);
  gatewayLines.push(...gatewayRealLines);
  apiLines.push(...apiRealLines);
  expectedRecords += gatewayRealLines.length + apiRealLines.length;

  const pushGateway = (value, keep) => {
    const line = typeof value === 'string' ? value : JSON.stringify(value);
    gatewayLines.push(line);
    gatewayFixtureLines.push(line);
    if (keep) expectedRecords += 1;
  };
  const pushApi = (value, keep) => {
    const line = typeof value === 'string' ? value : JSON.stringify(value);
    apiLines.push(line);
    apiFixtureLines.push(line);
    if (keep) expectedRecords += 1;
  };

  // One good line with every table field, per service.
  pushGateway({ timestamp: nowIso, ...baseValid }, true);
  pushApi(
    {
      timestamp: nowIso,
      ...baseValid,
      'service.version': apiVersion,
      'openpath.result.reason': 'request_not_found',
      'code.file.path': 'dist/src/lib/example.js',
    },
    true
  );

  // Every table field one by one with marks that contain no hyphens: IPv4,
  // student id, maria.garcia, a domain without hyphens and a token with an
  // underscore. Hyphenated marks used to be rejected by every identifier
  // regex, which hid open shapes such as trpc.procedures.
  const noHyphenMarks = [
    ['ipv4', marks.ipv4],
    ['studentId', marks.studentId],
    ['personDotted', marks.personDotted],
    ['domainNoHyphen', marks.domainNoHyphen],
    ['tokenUnderscore', marks.tokenUnderscore],
  ];
  // Accepted shape risks from plan D6, per field. Only describeErrorOrigin
  // writes these three fields, so their open shapes are accepted:
  // - error.type: identifier shape admits studentId and tokenUnderscore.
  // - code.file.path: path shape admits any of these as a component under an
  //   allowed root with a code extension (raw values below are rejected).
  // - code.function.name: dotted identifier shape admits studentId,
  //   personDotted, domainNoHyphen and tokenUnderscore.
  // For the admitted marks we still test the field with a rejected mark from
  // the same no-hyphen set; every other field gets all five marks.
  const shapeAcceptedMarks = {
    'error.type': new Set(['studentId', 'tokenUnderscore']),
    'code.file.path': new Set(),
    'code.function.name': new Set([
      'studentId',
      'personDotted',
      'domainNoHyphen',
      'tokenUnderscore',
    ]),
  };
  for (const field of TABLE_FIELDS) {
    for (const [markName, markValue] of noHyphenMarks) {
      if (shapeAcceptedMarks[field]?.has(markName)) continue;
      const line = { timestamp: nowIso, ...baseValid };
      if (field === 'timestamp') {
        line.timestamp = markValue;
        pushGateway(line, true);
      } else if (field === 'level') {
        line.level = markValue;
        pushGateway(line, false);
      } else if (field === 'user.id') {
        line['user.id'] = markValue;
        line['user.role'] = 'student';
        pushGateway(line, true);
      } else if (field === 'user.role') {
        line['user.id'] = marks.studentId;
        line['user.role'] = markValue;
        pushGateway(line, true);
      } else {
        line[field] = markValue;
        pushGateway(line, true);
      }
    }
  }

  // Unexpected types on ordinary fields, nested data and lists.
  pushGateway(
    {
      timestamp: { leaked: marks.badTimestamp },
      level: [marks.badField],
      message: 'HTTP request completed',
      'service.version': { leaked: marks.badField },
      requestId: ['x', marks.badField],
      'http.request.method': { leaked: marks.badField },
      'http.route': [marks.badField],
      'http.response.status_code': { leaked: marks.badField },
      durationMs: '12',
      aborted: 'false',
      slow: 1,
      'trpc.procedures': [marks.badField],
      'trpc.result_codes': { leaked: marks.badField },
      'openpath.result.reason': [marks.reason],
      'openpath.machine.id': marks.personHost,
      'openpath.classroom.id': [marks.badField],
      'openpath.group.id': { leaked: marks.badField },
      'openpath.request.id': [marks.badField],
      'user.id': marks.missingRoleId,
      'user.role': ['teacher'],
      'openpath.sse.close_reason': { leaked: marks.badField },
      'openpath.rate_limit.limit': '5',
      'openpath.rate_limit.bucket': [marks.badField],
      'openpath.rate_limit.target': [marks.badTarget],
      'openpath.rate_limit.key_type': { leaked: marks.badField },
      'error.type': [marks.badField],
      'db.response.status_code': { leaked: marks.badField },
      'code.file.path': [marks.badField],
      'code.line.number': '42',
      'code.function.name': { leaked: marks.badField },
      'process.runtime.version': [marks.badField],
      meta: { nested: { list: [marks.email, marks.token] } },
      tags: [marks.domain, marks.url],
    },
    false
  );

  // Sensitive marks in their usual fields, nested objects, lists and text.
  pushGateway(
    {
      timestamp: nowIso,
      level: 'warn',
      message: 'Rejected unreadable request',
      'service.version': gatewayVersion,
      requestId: 'abcdefghijklmnopqrstu',
      path: `/w/${marks.token}/whitelist.txt?token=${marks.token}&email=${marks.emailEncoded}`,
      ip: marks.ipv4,
      ipv6: marks.ipv6,
      userAgent: marks.userAgent,
      hostname: marks.personHost,
      domain: marks.domain,
      url: marks.url,
      reason: marks.reason,
      origin: marks.origin,
      email: marks.email,
      emailEncoded: marks.emailEncoded,
      error: {
        message: marks.sqlMessage,
        stack: `at ${marks.jwt}`,
        cause: { message: marks.email },
      },
      stack: `Error: ${marks.sqlMessage}\n at ${marks.jwt}`,
      tokenHash: marks.token,
      tokenId: marks.token,
      userId: marks.studentId,
      authorization: `Bearer ${marks.jwt}`,
      tags: [marks.domain, marks.email, marks.token],
      nested: { deep: { value: marks.reason } },
      'user.id': marks.studentId,
      'user.role': 'student',
    },
    true
  );

  // Unknown message with a valid level is kept as unlisted message without marks.
  pushGateway({ ...baseValid, timestamp: nowIso, message: marks.reason }, true);
  pushGateway({ ...baseValid, timestamp: nowIso, message: marks.jwt }, true);
  pushGateway(
    {
      timestamp: nowIso,
      level: 'error',
      message: `Fallo desconocido ${marks.reason} ${marks.token} ${marks.email}`,
      requestId: 'unknownmsg00000000001',
      'service.version': gatewayVersion,
      'error.type': 'TypeError',
      'code.file.path': 'api/dist/lib/foo.js',
      'code.line.number': 7,
      path: marks.url,
      error: marks.sqlMessage,
    },
    true
  );
  // JSON without level or with an unknown level is dropped.
  pushGateway({ message: 'HTTP request completed', timestamp: nowIso }, false);
  pushGateway({ level: 'verbose', message: 'HTTP request completed', timestamp: nowIso }, false);
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      error: { message: marks.sqlMessage, stack: marks.jwt },
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      path: `/ruta\n${marks.reason}\nfin`,
      error: { message: `linea1\n${marks.sqlMessage}\nlinea3` },
    },
    true
  );

  // Two distinct service.version values in the same combined.log.
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.secondVersion,
      'service.version': gatewayVersion2,
    },
    true
  );

  // A timestamp two hours in the past must keep its time; the 1970 and 2099
  // forged timestamps must fall back to the read (observed) time.
  pushGateway(
    {
      ...baseValid,
      timestamp: twoHourIso,
      requestId: ids.twoHour,
      'service.version': gatewayVersion,
    },
    true
  );
  pushGateway(
    {
      timestamp: '1970-01-01T00:00:00.000Z',
      ...baseValid,
      requestId: ids.epoch1970,
      'openpath.machine.id': marks.personHost,
    },
    true
  );
  pushGateway(
    {
      timestamp: '2099-01-01T00:00:00.000Z',
      ...baseValid,
      requestId: ids.epoch2099,
      'http.route': `/api/machines/${marks.personHost}`,
    },
    true
  );

  // Unknown route, reason, procedure, bucket and target must arrive as literal unlisted.
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.unlistedRoute,
      'http.route': `/api/machines/${marks.personHost}`,
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.unlistedReason,
      'openpath.result.reason': marks.reason,
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.unlistedProcedure,
      'trpc.procedures': marks.personDotted,
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.unlistedBucket,
      'openpath.rate_limit.bucket': marks.badField,
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.unlistedTarget,
      'openpath.rate_limit.target': marks.badTarget,
    },
    true
  );
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      'http.route': `/api/${marks.domain}`,
    },
    true
  );
  for (const [id, role] of [
    [marks.missingRoleId, undefined],
    [marks.studentRoleId, 'student'],
    [marks.nonTextRoleId, { role: 'teacher' }],
  ]) {
    const line = { ...baseValid, timestamp: nowIso, 'user.id': id, 'user.role': role };
    pushGateway(line, true);
  }

  // Lines that are not JSON, JSON that is not an object, and bad message types.
  pushGateway(`${marks.token} not json ${marks.email}`, false);
  pushGateway(marks.jwt, false);
  pushGateway(marks.ipv4, false);
  pushGateway(`linea\n${marks.reason}\nlinea`, false);
  pushGateway(JSON.stringify(marks.jwt), false);
  pushGateway(JSON.stringify([marks.email]), false);
  pushGateway(JSON.stringify([marks.jwt]), false);
  pushGateway(JSON.stringify(123), false);
  pushGateway(JSON.stringify(true), false);
  pushGateway(JSON.stringify(null), false);
  pushGateway(
    JSON.stringify({ message: { leaked: marks.reason }, level: 'info', timestamp: nowIso }),
    true
  );
  pushGateway(JSON.stringify({ message: 123, level: 'info', timestamp: nowIso }), true);
  pushGateway(JSON.stringify({ message: [marks.reason], level: 'info', timestamp: nowIso }), true);

  // Sentinel lines at the end of each combined.log: waiting for both in the
  // on-disk queue guarantees every earlier line was read before inspecting it.
  pushGateway(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.sentinelGateway,
      'service.version': gatewayVersion,
    },
    true
  );
  pushApi(
    {
      ...baseValid,
      timestamp: nowIso,
      requestId: ids.sentinelApi,
      'service.version': apiVersion,
      'openpath.result.reason': 'request_not_found',
      'code.file.path': 'dist/src/lib/example.js',
    },
    true
  );

  mkdirSync(gatewayDir, { recursive: true });
  mkdirSync(upstreamDir, { recursive: true });
  for (const [sourceDir, targetDir] of [
    [gatewayRealDir, gatewayDir],
    [apiRealDir, upstreamDir],
  ]) {
    const sourceLogs = join(sourceDir, 'logs');
    for (const name of combinedLogFiles(sourceLogs)) {
      copyFileSync(join(sourceLogs, name), join(targetDir, name));
    }
  }
  writeFileSync(
    join(gatewayDir, 'combined-2031-01-03.log'),
    `${gatewayFixtureLines.join('\n')}\n`,
    {
      mode: 0o644,
    }
  );
  writeFileSync(join(upstreamDir, 'combined-2031-01-03.log'), `${apiFixtureLines.join('\n')}\n`, {
    mode: 0o644,
  });
  chmodSync(gatewayDir, 0o755);
  chmodSync(upstreamDir, 0o755);

  const marksToCheck = [
    marks.token,
    marks.jwt,
    marks.email,
    marks.emailEncoded,
    marks.ipv4,
    marks.ipv6,
    marks.domain,
    marks.url,
    marks.reason,
    marks.origin,
    marks.personHost,
    marks.personDotted,
    marks.domainNoHyphen,
    marks.tokenUnderscore,
    marks.userAgent,
    marks.sql,
    marks.studentId,
    marks.missingRoleId,
    marks.studentRoleId,
    marks.nonTextRoleId,
    marks.badTimestamp,
    marks.badField,
    marks.badTarget,
    marks.envToken,
  ];
  const allInput = `${gatewayLines.join('\n')}\n${apiLines.join('\n')}`;
  for (const mark of marksToCheck) {
    if (mark === marks.envToken) continue;
    if (!allInput.includes(mark)) {
      throw new Error(`Fixture does not contain mark ${mark}`);
    }
  }
  return {
    gatewayDir,
    upstreamDir,
    expectedRecords,
    marksToCheck,
    gatewayVersion,
    gatewayVersion2,
    apiVersion,
    ids,
    twoHourTimeMs,
    unlistedChecks: [
      { id: ids.unlistedRoute, field: 'http.route' },
      { id: ids.unlistedReason, field: 'openpath.result.reason' },
      { id: ids.unlistedProcedure, field: 'trpc.procedures' },
      { id: ids.unlistedBucket, field: 'openpath.rate_limit.bucket' },
      { id: ids.unlistedTarget, field: 'openpath.rate_limit.target' },
    ],
  };
}

function recordKeyList() {
  return EXPECTED_ATTRIBUTE_KEYS.join(', ');
}

function assertNoMarks(label, text, marks, failures) {
  for (const mark of marks) {
    if (text.includes(mark)) failures.push(`${label} contains mark: ${mark}`);
  }
}

function startSourceCollector({
  name,
  network,
  configPath,
  generatedPath,
  gatewayLogsDir,
  apiLogsDir,
  stateDir,
  envFile,
}) {
  mustDocker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    '--user',
    '10001:10001',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=16m',
    '--env-file',
    envFile,
    '-v',
    `${configPath}:/etc/otelcol-contrib/collector.yaml:ro`,
    '-v',
    `${generatedPath}:/etc/otelcol-contrib/log-filter.generated.yaml:ro`,
    '-v',
    `${gatewayLogsDir}:/logs/gateway:ro`,
    '-v',
    `${apiLogsDir}:/logs/api:ro`,
    '-v',
    `${stateDir}:/state`,
    collectorImage,
    '--config',
    '/etc/otelcol-contrib/collector.yaml',
    '--config',
    '/etc/otelcol-contrib/log-filter.generated.yaml',
    '--feature-gates=stanza.synchronousLogEmitter',
  ]);
  return name;
}

function startDestinationCollector({ name, network, configPath, outDir }) {
  mustDocker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    '--user',
    '10001:10001',
    '-v',
    `${configPath}:/etc/otelcol-contrib/dest.yaml:ro`,
    '-v',
    `${outDir}:/out`,
    collectorImage,
    '--config',
    '/etc/otelcol-contrib/dest.yaml',
  ]);
  return name;
}

function assertContentPhase({ tempRoot, marks, prefix, network, names }) {
  const contentDir = join(tempRoot, 'content');
  const logsRoot = join(contentDir, 'logs');
  const stateDir = join(contentDir, 'state');
  const destOut = join(contentDir, 'out');
  const configDir = join(contentDir, 'config');
  mkdirSync(join(logsRoot, 'gateway'), { recursive: true });
  mkdirSync(join(logsRoot, 'api'), { recursive: true });
  mkdirSync(join(stateDir, 'compaction'), { recursive: true });
  mkdirSync(destOut, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  chmodSync(stateDir, 0o777);
  chmodSync(join(stateDir, 'compaction'), 0o777);
  chmodSync(destOut, 0o777);
  chmodSync(logsRoot, 0o755);
  chmodSync(join(logsRoot, 'gateway'), 0o755);
  chmodSync(join(logsRoot, 'api'), 0o755);
  // We build fixture log files directly into the mounted log directories.
  const gatewayLogsDir = join(logsRoot, 'gateway');
  const apiLogsDir = join(logsRoot, 'api');
  const built = buildContentFixture(gatewayLogsDir, apiLogsDir, tempRoot, marks);
  const inputLineCount = combinedLineCount(gatewayLogsDir) + combinedLineCount(apiLogsDir);
  if (inputLineCount === 0 || built.expectedRecords === 0) {
    throw new Error('Leak smoke input has zero lines');
  }

  const destConfig = join(configDir, 'dest.yaml');
  createDestinationConfig(destConfig);
  const sourceName = `${prefix}-src`;
  const destName = `${prefix}-dest`;
  names.push(sourceName, destName);
  const destEnv = join(configDir, 'source.env');
  writeEnvFile(destEnv, {
    endpoint: `http://${destName}:4318`,
    token: marks.envToken,
  });

  // Destination is stopped at the beginning so the filtered records wait in
  // the Collector's on-disk queue.
  startSourceCollector({
    name: sourceName,
    network,
    configPath: REAL_CONFIG,
    generatedPath: REAL_FILTER,
    gatewayLogsDir: join(logsRoot, 'gateway'),
    apiLogsDir: join(logsRoot, 'api'),
    stateDir,
    envFile: destEnv,
  });

  waitFor(
    'sentinel lines of both combined.log files in the on-disk queue',
    () => {
      const tarText = stateQueueText(sourceName);
      const sentinels = [built.ids.sentinelGateway, built.ids.sentinelApi];
      return sentinels.every((id) => tarText.includes(id)) ? tarText : null;
    },
    { timeoutMs: 30_000, intervalMs: 200 }
  );

  const failures = [];
  const queueBeforeDestination = stateQueueText(sourceName);
  if (!queueBeforeDestination) {
    throw new Error('on-disk queue text is empty');
  }
  assertNoMarks(
    'on-disk queue (destination stopped)',
    queueBeforeDestination,
    built.marksToCheck,
    failures
  );
  assertNoMarks(
    'Collector logs before destination starts',
    containerLogs(sourceName),
    built.marksToCheck,
    failures
  );

  startDestinationCollector({
    name: destName,
    network,
    configPath: destConfig,
    outDir: destOut,
  });
  const receivedFile = join(destOut, 'received.jsonl');
  const records = waitFor(
    'all expected records to be received',
    () => {
      const current = readReceivedRecords(receivedFile);
      return current.length >= built.expectedRecords ? current : null;
    },
    { timeoutMs: 60_000, intervalMs: 250 }
  );
  sleep(500);
  const finalRecords = readReceivedRecords(receivedFile);
  const receivedRaw = readFileSync(receivedFile, 'utf8');

  assertNoMarks('received records', receivedRaw, built.marksToCheck, failures);
  assertNoMarks('Collector logs', containerLogs(sourceName), built.marksToCheck, failures);
  assertNoMarks(
    'destination Collector logs',
    containerLogs(destName),
    built.marksToCheck,
    failures
  );

  if (finalRecords.length === 0) failures.push('received zero records');
  if (finalRecords.length !== built.expectedRecords) {
    failures.push(
      `received ${finalRecords.length} records, expected exactly ${built.expectedRecords}`
    );
  }

  const seenKeys = new Set();
  const seenFields = new Set();
  const seenServices = new Set();
  const seenVersions = new Set();
  const nowYear = new Date().getUTCFullYear();
  for (const record of finalRecords) {
    const attrKeys = Object.keys(record.attributes);
    for (const key of attrKeys) {
      seenKeys.add(key);
      if (!EXPECTED_ATTRIBUTE_KEYS.includes(key)) {
        failures.push(`unexpected attribute key received: ${key}`);
      }
    }
    const resourceKeys = Object.keys(record.resource).sort();
    const expectedResourceKeys = ['deployment.environment.name', 'service.name'];
    if (JSON.stringify(resourceKeys) !== JSON.stringify(expectedResourceKeys)) {
      failures.push(`unexpected resource keys: ${resourceKeys.join(', ')}`);
    }
    if (record.resource['deployment.environment.name'] !== 'staging') {
      failures.push('missing or wrong deployment.environment.name in resource');
    }
    if (typeof record.body === 'string') seenFields.add('message');
    if (record.severityText) seenFields.add('level');
    if (record.timeUnixNano) seenFields.add('timestamp');
    for (const key of attrKeys) seenFields.add(key);
    if (record.severityText) {
      const year = new Date(Number(BigInt(record.timeUnixNano) / 1_000_000n)).getUTCFullYear();
      if (year === 1970 || year === 2099) {
        failures.push(`record kept a forged timestamp year ${year}`);
      }
    }
    if (record.timeUnixNano) {
      const year = new Date(Number(BigInt(record.timeUnixNano) / 1_000_000n)).getUTCFullYear();
      if (year < nowYear - 1 || year > nowYear + 1) {
        failures.push(`record timestamp year is out of range: ${year}`);
      }
    }
    seenServices.add(record.resource['service.name']);
    seenVersions.add(record.attributes['service.version']);
    if (
      record.resource['service.name'] === 'classroompath-gateway' &&
      record.attributes['service.version'] !== undefined &&
      record.attributes['service.version'] !== built.gatewayVersion &&
      record.attributes['service.version'] !== built.gatewayVersion2
    ) {
      failures.push('gateway record has a foreign service.version');
    }
    if (
      record.resource['service.name'] === 'openpath-api' &&
      record.attributes['service.version'] !== undefined &&
      record.attributes['service.version'] !== built.apiVersion
    ) {
      failures.push('api record has a foreign service.version');
    }
  }

  for (const field of TABLE_FIELDS) {
    if (!seenFields.has(field)) failures.push(`field never received: ${field}`);
  }
  if (!seenServices.has('classroompath-gateway') || !seenServices.has('openpath-api')) {
    failures.push(`expected both services, saw: ${[...seenServices].join(', ')}`);
  }
  if (
    !seenVersions.has(built.gatewayVersion) ||
    !seenVersions.has(built.gatewayVersion2) ||
    !seenVersions.has(built.apiVersion)
  ) {
    failures.push(
      `expected both gateway versions in the same combined.log and the api version, saw: ${[...seenVersions].join(', ')}`
    );
  }

  // The complete lines from each real logger must keep every table field,
  // their own service and their own version even when mixed in one run.
  const fullRecords = [
    {
      requestId: 'realgateway0000000001',
      service: 'classroompath-gateway',
      version: built.gatewayVersion,
    },
    {
      requestId: 'realapi00000000000001',
      service: 'openpath-api',
      version: built.apiVersion,
    },
  ];
  for (const expected of fullRecords) {
    const match = finalRecords.find((record) => record.attributes.requestId === expected.requestId);
    if (!match) {
      failures.push(`complete line not received for ${expected.service}`);
      continue;
    }
    const missing = EXPECTED_ATTRIBUTE_KEYS.filter((key) => !Object.hasOwn(match.attributes, key));
    if (missing.length > 0) {
      failures.push(
        `complete line for ${expected.service} is missing fields: ${missing.join(', ')}`
      );
    }
    if (match.resource['service.name'] !== expected.service) {
      failures.push(
        `complete line for ${expected.service} got service ${String(match.resource['service.name'])}`
      );
    }
    if (match.attributes['service.version'] !== expected.version) {
      failures.push(
        `complete line for ${expected.service} got version ${String(match.attributes['service.version'])}`
      );
    }
    if (match.body !== 'HTTP request completed') {
      failures.push(`complete line for ${expected.service} lost its message`);
    }
  }

  const recordsById = new Map();
  for (const record of finalRecords) {
    const id = record.attributes.requestId;
    if (typeof id === 'string') recordsById.set(id, record);
  }

  // The real gateway logger wrote these across a day change: both daily files
  // must arrive at the Collector exactly once.
  for (const id of ['realgateway0000000001', 'realgateway0000000002', 'realapi00000000000001']) {
    const count = finalRecords.filter((record) => record.attributes.requestId === id).length;
    if (count !== 1) {
      failures.push(`day-change real logger line ${id} arrived ${count} times`);
    }
  }

  const twoHourRecord = recordsById.get(built.ids.twoHour);
  if (!twoHourRecord) {
    failures.push('two-hour timestamp line was not received');
  } else {
    const expectedNs = BigInt(built.twoHourTimeMs) * 1_000_000n;
    const actualNs = BigInt(twoHourRecord.timeUnixNano);
    const difference = actualNs >= expectedNs ? actualNs - expectedNs : expectedNs - actualNs;
    if (difference > 1_000_000_000n) {
      failures.push(
        `two-hour timestamp was not preserved (expected ${expectedNs.toString()} ns, got ${actualNs.toString()} ns)`
      );
    }
  }

  for (const [id, label] of [
    [built.ids.epoch1970, '1970'],
    [built.ids.epoch2099, '2099'],
  ]) {
    const record = recordsById.get(id);
    if (!record) {
      failures.push(`${label} timestamp line was not received`);
      continue;
    }
    if (!record.observedTimeUnixNano) {
      failures.push(`${label} timestamp line has no observed time`);
      continue;
    }
    const timeNs = BigInt(record.timeUnixNano);
    const observedNs = BigInt(record.observedTimeUnixNano);
    const difference = timeNs >= observedNs ? timeNs - observedNs : observedNs - timeNs;
    if (difference > 1_000_000_000n) {
      failures.push(
        `${label} forged timestamp did not use the read time (time=${record.timeUnixNano}, observed=${record.observedTimeUnixNano})`
      );
    }
  }

  for (const check of built.unlistedChecks) {
    const record = recordsById.get(check.id);
    if (!record) {
      failures.push(`unlisted check record for ${check.field} was not received`);
      continue;
    }
    if (record.attributes[check.field] !== 'unlisted') {
      failures.push(
        `${check.field} unknown value should be literal unlisted, got ${String(record.attributes[check.field])}`
      );
    }
  }

  const unknownMessageRecord = finalRecords.find(
    (record) => record.attributes.requestId === 'unknownmsg00000000001'
  );
  if (!unknownMessageRecord) {
    failures.push('unknown-message error line was not received');
  } else {
    if (unknownMessageRecord.body !== 'unlisted message') {
      failures.push(`unknown-message error line body was ${String(unknownMessageRecord.body)}`);
    }
    if (unknownMessageRecord.severityText !== 'error') {
      failures.push(
        `unknown-message error line severity was ${String(unknownMessageRecord.severityText)}`
      );
    }
    if (unknownMessageRecord.attributes['error.type'] !== 'TypeError') {
      failures.push('unknown-message error line lost error.type');
    }
    if (unknownMessageRecord.attributes['code.file.path'] !== 'api/dist/lib/foo.js') {
      failures.push('unknown-message error line lost code.file.path');
    }
  }

  if (failures.length > 0) {
    throw new Error(`Leak smoke failed:\n- ${failures.join('\n- ')}`);
  }

  return {
    records: finalRecords.length,
    expectedRecords: built.expectedRecords,
    keys: [...seenKeys].sort(),
    services: [...seenServices].sort(),
    versions: [...seenVersions].sort(),
  };
}

function assertQueuePhase({ tempRoot, marks, prefix, network, names }) {
  const queueDir = join(tempRoot, 'queue');
  const logsRoot = join(queueDir, 'logs');
  const stateDir = join(queueDir, 'state');
  const destOut = join(queueDir, 'out');
  const configDir = join(queueDir, 'config');
  mkdirSync(join(logsRoot, 'gateway'), { recursive: true });
  mkdirSync(join(logsRoot, 'api'), { recursive: true });
  mkdirSync(join(stateDir, 'compaction'), { recursive: true });
  mkdirSync(destOut, { recursive: true });
  mkdirSync(configDir, { recursive: true });
  chmodSync(stateDir, 0o777);
  chmodSync(join(stateDir, 'compaction'), 0o777);
  chmodSync(destOut, 0o777);
  chmodSync(logsRoot, 0o755);
  chmodSync(join(logsRoot, 'gateway'), 0o755);
  chmodSync(join(logsRoot, 'api'), 0o755);

  const originalConfig = readFileSync(REAL_CONFIG, 'utf8');
  if (!originalConfig.includes('queue_size: 52428800')) {
    throw new Error('Real Collector config no longer has the expected 50 MiB byte queue size');
  }
  const smallQueueConfig = join(configDir, 'collector.queue.yaml');
  writeFileSync(
    smallQueueConfig,
    originalConfig.replace('queue_size: 52428800', 'queue_size: 65536'),
    { mode: 0o644 }
  );

  const total = 1200;
  const lines = [];
  for (let index = 1; index <= total; index += 1) {
    lines.push(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: 'HTTP request completed',
        'service.version': '3'.repeat(40),
        requestId: `q${String(index).padStart(20, '0')}`,
        'http.request.method': 'GET',
        'http.route': '/cp/health',
        'http.response.status_code': 200,
        durationMs: index,
        aborted: false,
        slow: false,
      })
    );
  }
  writeFileSync(join(logsRoot, 'gateway/combined.log'), `${lines.join('\n')}\n`, {
    mode: 0o644,
  });
  writeFileSync(join(logsRoot, 'api/combined.log'), '', { mode: 0o644 });

  const destConfig = join(configDir, 'dest.yaml');
  createDestinationConfig(destConfig);
  const sourceName = `${prefix}-qsrc`;
  const destName = `${prefix}-qdest`;
  names.push(sourceName, destName);
  const envFile = join(configDir, 'source.env');
  writeEnvFile(envFile, {
    endpoint: `http://${destName}:4318`,
    token: marks.envToken,
  });

  const countQueued = () => {
    const text = stateQueueText(sourceName);
    const ids = new Set(text.match(/q[0-9]{20}/gu) ?? []);
    return ids.size;
  };

  startSourceCollector({
    name: sourceName,
    network,
    configPath: smallQueueConfig,
    generatedPath: REAL_FILTER,
    gatewayLogsDir: join(logsRoot, 'gateway'),
    apiLogsDir: join(logsRoot, 'api'),
    stateDir,
    envFile,
  });

  const firstCount = waitFor(
    'records queued with a small byte-limited queue',
    () => {
      const count = countQueued();
      return count > 0 ? count : null;
    },
    { timeoutMs: 20_000, intervalMs: 200 }
  );
  sleep(1000);
  const stalledCount = countQueued();
  if (stalledCount >= total) {
    throw new Error(
      `Queue did not stop reading: ${stalledCount} of ${total} lines were already queued`
    );
  }
  if (stalledCount !== firstCount) {
    // It may still need a moment to reach its limit; require it to stabilize.
    sleep(1500);
  }
  const queuedBeforeRestart = countQueued();
  if (queuedBeforeRestart >= total) {
    throw new Error(
      `Queue did not stop reading before restart: ${queuedBeforeRestart} of ${total} lines queued`
    );
  }

  // Restart while the destination is still stopped and the queue is full.
  mustDocker(['restart', '-t', '30', sourceName], { timeout: 60_000 });
  waitFor(
    'source Collector after restart',
    () => {
      const running = mustDocker([
        'inspect',
        '--format',
        '{{.State.Running}} {{.RestartCount}}',
        sourceName,
      ]).trim();
      return running.startsWith('true ') ? running : null;
    },
    { timeoutMs: 30_000, intervalMs: 250 }
  );
  sleep(500);
  const queuedAfterRestart = countQueued();
  if (queuedAfterRestart === 0) {
    throw new Error('Queue was empty after restart while destination is still stopped');
  }

  startDestinationCollector({
    name: destName,
    network,
    configPath: destConfig,
    outDir: destOut,
  });
  const receivedFile = join(destOut, 'received.jsonl');
  waitFor(
    'all queued and remaining lines to arrive after restart',
    () => {
      const records = readReceivedRecords(receivedFile);
      const ids = new Set(
        records.map((record) => record.attributes.requestId).filter((value) => value)
      );
      return ids.size >= total ? records : null;
    },
    { timeoutMs: 60_000, intervalMs: 250 }
  );
  const records = readReceivedRecords(receivedFile);
  const ids = records
    .map((record) => record.attributes.requestId)
    .filter((value) => typeof value === 'string');
  const unique = new Set(ids);
  const lost = total - unique.size;
  const duplicates = ids.length - unique.size;
  if (lost !== 0) {
    throw new Error(
      `Queue restart lost lines: ${lost} missing (queued before=${queuedBeforeRestart}, after=${queuedAfterRestart})`
    );
  }
  if (records.length !== ids.length) {
    throw new Error('Received a record without requestId');
  }
  return {
    total,
    queuedBeforeRestart,
    queuedAfterRestart,
    received: records.length,
    unique: unique.size,
    lost,
    duplicates,
  };
}

const REAL_METRICS_CONFIG = resolve(PROJECT_ROOT, 'docker/observability/metrics.yaml');
const PROVISION_DB_USER_SCRIPT = resolve(
  PROJECT_ROOT,
  'scripts/provision-observability-db-user.sh'
);
const POSTGRES_IMAGE = 'postgres:16-alpine';

const EXPECTED_METRIC_NAMES = [
  'postgresql.backends',
  'postgresql.blks_hit',
  'postgresql.blks_read',
  'postgresql.commits',
  'postgresql.connection.max',
  'postgresql.db_size',
  'postgresql.deadlocks',
  'postgresql.rollbacks',
  'system.cpu.load_average.15m',
  'system.cpu.load_average.1m',
  'system.cpu.load_average.5m',
  'system.cpu.logical.count',
  'system.cpu.time',
  'system.disk.io',
  'system.disk.io_time',
  'system.disk.operations',
  'system.filesystem.inodes.usage',
  'system.filesystem.usage',
  'system.memory.usage',
  'system.uptime',
].sort();

const EXPECTED_METRIC_ATTRIBUTE_KEYS = ['device', 'direction', 'state'];

const EXPECTED_SESSION_ATTRIBUTE_KEYS = [
  'db.collection.name',
  'db.operation.name',
  'postgresql.backend.type',
  'postgresql.blocking.lock.mode',
  'postgresql.blocking.lock.relation',
  'postgresql.blocking.lock.type',
  'postgresql.blocking.pids',
  'postgresql.blocking.transaction.start_time',
  'postgresql.blocking.wait_duration',
  'postgresql.pid',
  'postgresql.state',
  'postgresql.total_exec_time',
  'postgresql.wait_event',
  'postgresql.wait_event_type',
].sort();

const ALLOWED_METRIC_STATES = new Set([
  'user',
  'system',
  'nice',
  'idle',
  'wait',
  'interrupt',
  'softirq',
  'steal',
  'used',
  'free',
  'reserved',
  'cached',
  'buffered',
  'inactive',
  'slab_reclaimable',
  'slab_unreclaimable',
]);
const ALLOWED_DEVICE_PATTERN = /^(?:sd[a-z]{1,2}|vd[a-z]|nvme[0-9]{1,2}n[0-9]{1,2})$/u;

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function readAttributeMap(attributes) {
  const result = {};
  for (const attribute of attributes ?? []) {
    result[attribute.key] = parseAttributeValue(attribute.value);
  }
  return result;
}

function readReceivedRecords(filePath) {
  if (!statSync(filePath, { throwIfNoEntry: false })?.isFile()) return [];
  const records = [];
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const payload = JSON.parse(line);
    if (!payload) continue;
    for (const resourceLogs of payload.resourceLogs ?? []) {
      const resource = readAttributeMap(resourceLogs.resource?.attributes);
      for (const scopeLogs of resourceLogs.scopeLogs ?? []) {
        for (const record of scopeLogs.logRecords ?? []) {
          const attributes = readAttributeMap(record.attributes);
          records.push({
            resource,
            body: parseAttributeValue(record.body),
            eventName: record.eventName,
            severityText: record.severityText,
            severityNumber: record.severityNumber,
            timeUnixNano: record.timeUnixNano,
            observedTimeUnixNano: record.observedTimeUnixNano,
            attributes,
          });
        }
      }
    }
  }
  return records;
}

function readReceivedMetrics(filePath) {
  if (!statSync(filePath, { throwIfNoEntry: false })?.isFile()) return [];
  const points = [];
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const payload = JSON.parse(line);
    if (!payload) continue;
    for (const resourceMetrics of payload.resourceMetrics ?? []) {
      const resource = readAttributeMap(resourceMetrics.resource?.attributes);
      for (const scopeMetrics of resourceMetrics.scopeMetrics ?? []) {
        for (const metric of scopeMetrics.metrics ?? []) {
          for (const kind of ['gauge', 'sum']) {
            for (const dataPoint of metric[kind]?.dataPoints ?? []) {
              points.push({
                resource,
                name: metric.name,
                kind,
                attributes: readAttributeMap(dataPoint.attributes),
                timeUnixNano: dataPoint.timeUnixNano,
                value:
                  dataPoint.asInt !== undefined
                    ? Number(dataPoint.asInt)
                    : dataPoint.asDouble !== undefined
                      ? Number(dataPoint.asDouble)
                      : undefined,
              });
            }
          }
        }
      }
    }
  }
  return points;
}

function stateVolumeTarText(containerName) {
  const result = docker(['cp', `${containerName}:/state`, '-'], { encoding: 'buffer' });
  if (result.status !== 0) {
    const stderr = Buffer.isBuffer(result.stderr)
      ? result.stderr.toString('utf8')
      : String(result.stderr ?? '');
    throw new Error(
      `docker cp ${containerName}:/state - failed (status ${String(result.status)}): ${stderr.trim() || result.error || ''}`
    );
  }
  return result.stdout.toString('latin1');
}

function createMetricsDestinationConfig(filePath, { includeMetrics }) {
  const lines = [
    'receivers:',
    '  otlp:',
    '    protocols:',
    '      http:',
    '        endpoint: 0.0.0.0:4318',
    'exporters:',
    '  file:',
    '    path: /out/received.jsonl',
    '    flush_interval: 100ms',
    'service:',
    '  telemetry:',
    '    logs:',
    '      level: warn',
    '    metrics:',
    '      level: none',
    '  pipelines:',
    '    logs:',
    '      receivers: [otlp]',
    '      exporters: [file]',
  ];
  if (includeMetrics) {
    lines.push('    metrics:', '      receivers: [otlp]', '      exporters: [file]');
  }
  writeFileSync(filePath, `${lines.join('\n')}\n`, { mode: 0o644 });
}

/**
 * @param {string} filePath
 * @param {{ endpoint: string, token: string, environment?: string, metricsInterval?: string, sessionsInterval?: string, extraLines?: string[] }} options
 */
function writeMetricsEnvFile(
  filePath,
  {
    endpoint,
    token,
    environment = 'staging',
    metricsInterval = '1s',
    sessionsInterval = '1s',
    extraLines = [],
  }
) {
  writeFileSync(
    filePath,
    [
      `OBSERVABILITY_OTLP_ENDPOINT=${endpoint}`,
      'OBSERVABILITY_OTLP_USER=smoke-user',
      `OBSERVABILITY_OTLP_TOKEN=${token}`,
      `OBSERVABILITY_ENVIRONMENT=${environment}`,
      `OBSERVABILITY_METRICS_INTERVAL=${metricsInterval}`,
      `OBSERVABILITY_SESSIONS_INTERVAL=${sessionsInterval}`,
      ...extraLines,
      '',
    ].join('\n'),
    { mode: 0o600 }
  );
}

function envFileValue(filePath, key) {
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1);
  }
  return undefined;
}

function copyEnvFileWithEndpoint(sourcePath, targetPath, endpoint) {
  const lines = readFileSync(sourcePath, 'utf8').split(/\r?\n/u);
  let replaced = false;
  const output = lines.map((line) => {
    if (line.startsWith('OBSERVABILITY_OTLP_ENDPOINT=')) {
      replaced = true;
      return `OBSERVABILITY_OTLP_ENDPOINT=${endpoint}`;
    }
    return line;
  });
  if (!replaced) output.unshift(`OBSERVABILITY_OTLP_ENDPOINT=${endpoint}`);
  writeFileSync(targetPath, output.join('\n'), { mode: 0o600 });
}

function createMetricsMarks() {
  const suffix = randomBytes(4).toString('hex');
  const marks = {
    suffix,
    email1: `alumno.${suffix}@example.invalid`,
    email2: `profe.${suffix}@example.invalid`,
    hostHyphen: `portatil-maria-${suffix}`,
    hostPlain: `pc_lucia_${suffix}`,
    tablePlain: `tabla_ajena_${suffix}`,
    tableHyphen: `tabla-ajena-${suffix}`,
    indexMachinePlain: `idx_maquinas_${suffix}`,
    indexMachineHyphen: `idx-maquinas-${suffix}`,
    indexForeignPlain: `idx_ajeno_${suffix}`,
    indexForeignHyphen: `idx-ajeno-${suffix}`,
    ownerPlain: `owner_${suffix}`,
    ownerHyphen: `owner-${suffix}`,
    commentPlain: `comentario_${suffix}`,
    commentHyphen: `comentario-${suffix}`,
    valuePlain: `valor_${suffix}`,
    valueHyphen: `valor-${suffix}`,
    envToken: `metrics-env-token-${suffix}`,
    inactiveApp: `inactiva_${suffix}`,
    foreignBlockerApp: `bloqueo_${suffix}`,
    foreignWaiterPlainApp: `portatil_${suffix}`,
    foreignWaiterHyphenApp: `pc_${suffix}`,
    foreignWaiterIndexApp: `pc_${suffix}_idx`,
    sentinelRequestId: `metricsphase_${suffix}`,
  };
  marks.marksToCheck = [
    marks.email1,
    marks.email2,
    marks.hostHyphen,
    marks.hostPlain,
    marks.tablePlain,
    marks.tableHyphen,
    marks.indexMachinePlain,
    marks.indexMachineHyphen,
    marks.indexForeignPlain,
    marks.indexForeignHyphen,
    marks.ownerPlain,
    marks.ownerHyphen,
    marks.commentPlain,
    marks.commentHyphen,
    marks.valuePlain,
    marks.valueHyphen,
    marks.envToken,
  ];
  return marks;
}

function parseBlockingPids(value) {
  if (typeof value !== 'string') return [];
  const match = /^\{([0-9,]*)\}$/u.exec(value);
  if (!match) return [];
  return match[1]
    .split(',')
    .filter(Boolean)
    .map((entry) => Number(entry));
}

function startMetricsDestination({ name, network, configPath, outDir }) {
  mustDocker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    '--user',
    '10001:10001',
    '-v',
    `${configPath}:/etc/otelcol-contrib/dest.yaml:ro`,
    '-v',
    `${outDir}:/out`,
    collectorImage,
    '--config',
    '/etc/otelcol-contrib/dest.yaml',
  ]);
  return name;
}

function startMetricsSourceCollector({
  name,
  network,
  envFile,
  gatewayLogsDir,
  apiLogsDir,
  stateDir,
}) {
  mustDocker([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    '--user',
    '10001:10001',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=16m',
    '--env-file',
    envFile,
    '-v',
    `${REAL_CONFIG}:/etc/otelcol-contrib/collector.yaml:ro`,
    '-v',
    `${REAL_FILTER}:/etc/otelcol-contrib/log-filter.generated.yaml:ro`,
    '-v',
    `${REAL_METRICS_CONFIG}:/etc/otelcol-contrib/metrics.yaml:ro`,
    '-v',
    `${gatewayLogsDir}:/logs/gateway:ro`,
    '-v',
    `${apiLogsDir}:/logs/api:ro`,
    '-v',
    `${stateDir}:/state`,
    collectorImage,
    '--config',
    '/etc/otelcol-contrib/collector.yaml',
    '--config',
    '/etc/otelcol-contrib/log-filter.generated.yaml',
    '--config',
    '/etc/otelcol-contrib/metrics.yaml',
    '--feature-gates=stanza.synchronousLogEmitter',
  ]);
  return name;
}

function containerStateLine(name) {
  return mustDocker([
    'inspect',
    '--format',
    '{{.State.Status}} {{.State.Running}} {{.RestartCount}}',
    name,
  ]).trim();
}

function waitForPostgresReady(pgName, database) {
  waitFor(
    'PostgreSQL container to accept connections',
    () => {
      const result = docker([
        'exec',
        pgName,
        'psql',
        '-X',
        '-q',
        '-U',
        'postgres',
        '-d',
        database,
        '-c',
        'SELECT 1',
      ]);
      return result.status === 0;
    },
    { timeoutMs: 60_000, intervalMs: 250 }
  );
}

function runPsql(pgName, database, user, sql) {
  return mustDocker([
    'exec',
    pgName,
    'psql',
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    user,
    '-d',
    database,
    '-At',
    '-F',
    '|',
    '-c',
    sql,
  ]);
}

function startDetachedPsql({ pgName, database, user, appName, sql, keepOpen }) {
  if (keepOpen) {
    const command = `(printf '%s\\n' ${shellQuote(sql)}; sleep 300) | psql -X -q -U ${shellQuote(user)} -d ${shellQuote(database)}`;
    mustDocker(['exec', '-d', '-e', `PGAPPNAME=${appName}`, pgName, 'sh', '-c', command]);
    return;
  }
  mustDocker([
    'exec',
    '-d',
    '-e',
    `PGAPPNAME=${appName}`,
    pgName,
    'psql',
    '-X',
    '-q',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    user,
    '-d',
    database,
    '-c',
    sql,
  ]);
}

function readFixtureActivity(pgName, database) {
  const output = mustDocker([
    'exec',
    pgName,
    'psql',
    '-X',
    '-q',
    '-U',
    'postgres',
    '-d',
    database,
    '-At',
    '-F',
    '|',
    '-c',
    "SELECT application_name, pid, state, COALESCE(wait_event_type, ''), pg_blocking_pids(pid)::text FROM pg_stat_activity WHERE datname = current_database() AND application_name <> '' ORDER BY pid",
  ]);
  const activity = new Map();
  for (const line of output.split(/\r?\n/u)) {
    if (!line) continue;
    const [applicationName, pid, state, waitEventType, blocking] = line.split('|');
    activity.set(applicationName, {
      pid: Number(pid),
      state,
      waitEventType,
      blocking: parseBlockingPids(blocking),
    });
  }
  return activity;
}

function isSessionLogRecord(record) {
  return record.resource['service.name'] === 'postgresql';
}

function assertMetricsPhase({ tempRoot, prefix, network, names }) {
  const startedAt = Date.now();
  const metricsDir = join(tempRoot, 'metrics');
  const configDir = join(metricsDir, 'config');
  const logsRoot = join(metricsDir, 'logs');
  const outFull = join(metricsDir, 'out-full');
  const outReject = join(metricsDir, 'out-reject');
  const outDown = join(metricsDir, 'out-down');
  const stateMain = join(metricsDir, 'state-main');
  const stateReject = join(metricsDir, 'state-reject');
  const stateDown = join(metricsDir, 'state-down');
  for (const dir of [
    configDir,
    join(logsRoot, 'gateway'),
    join(logsRoot, 'api'),
    outFull,
    outReject,
    outDown,
    stateMain,
    stateReject,
    stateDown,
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  for (const dir of [outFull, outReject, outDown, stateMain, stateReject, stateDown]) {
    chmodSync(dir, 0o777);
  }
  for (const stateDir of [stateMain, stateReject, stateDown]) {
    mkdirSync(join(stateDir, 'compaction'), { recursive: true });
    chmodSync(join(stateDir, 'compaction'), 0o777);
  }
  for (const dir of [join(logsRoot, 'gateway'), join(logsRoot, 'api')]) {
    chmodSync(dir, 0o755);
  }

  const marks = createMetricsMarks();
  const database = 'classroompath';
  const pgName = `${prefix}-mpg`;
  const fullDestName = `${prefix}-mfull`;
  const rejectDestName = `${prefix}-mreject`;
  const mainSourceName = `${prefix}-msrc`;
  const rejectSourceName = `${prefix}-mrsrc`;
  const downDestName = `${prefix}-mdown-dest`;
  const downSourceName = `${prefix}-mdown-src`;
  names.push(
    pgName,
    fullDestName,
    rejectDestName,
    mainSourceName,
    rejectSourceName,
    downDestName,
    downSourceName
  );

  const fixtureSql = [
    `CREATE TABLE users (id int primary key, name text);`,
    `INSERT INTO users VALUES (1, ${shellQuote(marks.valuePlain)}), (2, ${shellQuote(marks.valueHyphen)});`,
    `CREATE TABLE machines (id int primary key, name text);`,
    `INSERT INTO machines VALUES (1, ${shellQuote(marks.valuePlain)}), (2, ${shellQuote(marks.valueHyphen)});`,
    `COMMENT ON TABLE machines IS ${shellQuote(`${marks.commentPlain} ${marks.commentHyphen}`)};`,
    `CREATE INDEX ${marks.indexMachinePlain} ON machines(name);`,
    `CREATE INDEX "${marks.indexMachineHyphen}" ON machines(id);`,
    `CREATE ROLE ${marks.ownerPlain} LOGIN;`,
    `CREATE ROLE "${marks.ownerHyphen}" LOGIN;`,
    `CREATE TABLE ${marks.tablePlain} (uid int primary key, label text);`,
    `ALTER TABLE ${marks.tablePlain} OWNER TO ${marks.ownerPlain};`,
    `INSERT INTO ${marks.tablePlain} VALUES (1, ${shellQuote(marks.valuePlain)});`,
    `CREATE TABLE "${marks.tableHyphen}" (uid int primary key, label text);`,
    `ALTER TABLE "${marks.tableHyphen}" OWNER TO "${marks.ownerHyphen}";`,
    `INSERT INTO "${marks.tableHyphen}" VALUES (1, ${shellQuote(marks.valueHyphen)});`,
  ];

  const sessionDefinitions = [
    {
      key: 'rowBlocker',
      app: marks.email1,
      user: 'postgres',
      keepOpen: true,
      sql: `BEGIN; UPDATE users SET name = ${shellQuote(marks.valuePlain)} WHERE id = 1; /* ${marks.commentPlain} */`,
    },
    {
      key: 'rowWaiter',
      app: marks.hostHyphen,
      user: 'postgres',
      sql: `UPDATE users SET name = ${shellQuote(marks.valueHyphen)} WHERE id = 1 /* ${marks.commentHyphen} */`,
    },
    {
      key: 'tableBlocker',
      app: marks.email2,
      user: 'postgres',
      keepOpen: true,
      sql: 'BEGIN; LOCK TABLE machines IN ACCESS EXCLUSIVE MODE;',
    },
    {
      key: 'tableWaiter',
      app: marks.hostPlain,
      user: 'postgres',
      sql: `UPDATE machines SET name = ${shellQuote(marks.valuePlain)} WHERE id = 1`,
    },
    {
      key: 'inactive',
      app: marks.inactiveApp,
      user: 'postgres',
      keepOpen: true,
      inactive: true,
      sql: 'SELECT 1;',
    },
    {
      key: 'foreignBlocker',
      app: marks.foreignBlockerApp,
      user: 'postgres',
      keepOpen: true,
      sql: `BEGIN; LOCK TABLE ${marks.tablePlain}, "${marks.tableHyphen}" IN ACCESS EXCLUSIVE MODE; /* ${marks.commentPlain} ${marks.commentHyphen} */`,
    },
    {
      key: 'foreignWaiterPlain',
      app: marks.foreignWaiterPlainApp,
      user: marks.ownerPlain,
      sql: `UPDATE ${marks.tablePlain} SET label = ${shellQuote(marks.valuePlain)} WHERE uid = 1 /* ${marks.indexForeignPlain} */`,
    },
    {
      key: 'foreignWaiterHyphen',
      app: marks.foreignWaiterHyphenApp,
      user: marks.ownerHyphen,
      sql: `CREATE INDEX "${marks.indexForeignHyphen}" ON "${marks.tableHyphen}"(uid)`,
    },
  ];

  const fixtureText = [
    ...fixtureSql,
    ...sessionDefinitions.map((session) => `${session.app}\n${session.sql}`),
  ].join('\n');
  for (const mark of marks.marksToCheck) {
    if (mark === marks.envToken) continue;
    if (!fixtureText.includes(mark)) {
      throw new Error(`Metrics fixture does not contain mark ${mark}`);
    }
  }

  mustDocker([
    'run',
    '-d',
    '--name',
    pgName,
    '--network',
    network,
    '-e',
    'POSTGRES_USER=postgres',
    '-e',
    'POSTGRES_PASSWORD=fixture-admin-password',
    '-e',
    `POSTGRES_DB=${database}`,
    POSTGRES_IMAGE,
  ]);
  waitForPostgresReady(pgName, database);
  runPsql(pgName, database, 'postgres', fixtureSql.join('\n'));

  for (const session of sessionDefinitions) {
    startDetachedPsql({
      pgName,
      database,
      user: session.user,
      appName: session.app,
      sql: session.sql,
      keepOpen: Boolean(session.keepOpen),
    });
  }

  const expectedSessionApps = new Set(sessionDefinitions.map((session) => session.app));
  let activity = new Map();
  waitFor(
    'blocked database sessions to be visible in pg_stat_activity',
    () => {
      activity = readFixtureActivity(pgName, database);
      if (![...expectedSessionApps].every((app) => activity.has(app))) return false;
      const rowBlocker = activity.get(marks.email1);
      const rowWaiter = activity.get(marks.hostHyphen);
      const tableBlocker = activity.get(marks.email2);
      const tableWaiter = activity.get(marks.hostPlain);
      const foreignBlocker = activity.get(marks.foreignBlockerApp);
      const foreignWaiterPlain = activity.get(marks.foreignWaiterPlainApp);
      const foreignWaiterHyphen = activity.get(marks.foreignWaiterHyphenApp);
      if (
        !rowBlocker ||
        !rowWaiter ||
        !tableBlocker ||
        !tableWaiter ||
        !foreignBlocker ||
        !foreignWaiterPlain ||
        !foreignWaiterHyphen
      ) {
        return false;
      }
      return (
        rowWaiter.blocking.includes(rowBlocker.pid) &&
        tableWaiter.blocking.includes(tableBlocker.pid) &&
        foreignWaiterPlain.blocking.includes(foreignBlocker.pid) &&
        foreignWaiterHyphen.blocking.includes(foreignBlocker.pid)
      );
    },
    { timeoutMs: 25_000, intervalMs: 250 }
  );
  const expectedPids = {};
  for (const session of sessionDefinitions) {
    expectedPids[session.key] = activity.get(session.app).pid;
  }

  const sentinelLine = JSON.stringify({
    timestamp: new Date().toISOString(),
    level: 'info',
    message: 'HTTP request completed',
    'service.version': '5'.repeat(40),
    requestId: marks.sentinelRequestId,
    'http.request.method': 'GET',
    'http.route': '/cp/health',
    'http.response.status_code': 200,
    durationMs: 1.5,
    aborted: false,
    slow: false,
  });
  writeFileSync(join(logsRoot, 'gateway/combined.log'), `${sentinelLine}\n`, { mode: 0o644 });
  writeFileSync(join(logsRoot, 'api/combined.log'), '', { mode: 0o644 });

  const envBase = join(configDir, 'base.env');
  writeMetricsEnvFile(envBase, {
    endpoint: `http://${fullDestName}:4318`,
    token: marks.envToken,
    extraLines: [`OBSERVABILITY_PG_ENDPOINT=${pgName}:5432`],
  });
  const provisionResult = spawnSync('bash', [PROVISION_DB_USER_SCRIPT], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      OBSERVABILITY_ENV_FILE: envBase,
      POSTGRES_CONTAINER: pgName,
      OBSERVABILITY_PG_DATABASE: database,
    },
  });
  if (provisionResult.status !== 0) {
    throw new Error(
      `Provision script failed in metrics phase: ${provisionResult.stderr || provisionResult.stdout || provisionResult.error}`
    );
  }
  const pgUser = envFileValue(envBase, 'OBSERVABILITY_PG_USER');
  const pgPassword = envFileValue(envBase, 'OBSERVABILITY_PG_PASSWORD');
  const pgDatabase = envFileValue(envBase, 'OBSERVABILITY_PG_DATABASE');
  if (!pgUser || !pgPassword || !pgDatabase) {
    throw new Error('Provision script did not write all three PostgreSQL variables');
  }
  marks.marksToCheck.push(pgPassword);

  const envMain = join(configDir, 'main.env');
  const envReject = join(configDir, 'reject.env');
  const envDown = join(configDir, 'down.env');
  copyEnvFileWithEndpoint(envBase, envMain, `http://${fullDestName}:4318`);
  copyEnvFileWithEndpoint(envBase, envReject, `http://${rejectDestName}:4318`);
  copyEnvFileWithEndpoint(envBase, envDown, `http://${downDestName}:4318`);

  const destFullConfig = join(configDir, 'dest-full.yaml');
  const destRejectConfig = join(configDir, 'dest-reject.yaml');
  createMetricsDestinationConfig(destFullConfig, { includeMetrics: true });
  createMetricsDestinationConfig(destRejectConfig, { includeMetrics: false });

  const fullReceivedFile = join(outFull, 'received.jsonl');
  const rejectReceivedFile = join(outReject, 'received.jsonl');
  const keptPids = new Set(
    sessionDefinitions
      .filter((session) => !session.inactive)
      .map((session) => expectedPids[session.key])
  );
  const inactivePid = expectedPids.inactive;

  // Run the logs-only destination first, while the fixture sessions are alive
  // and before the database-down phase stops them, so the role's 5-connection
  // limit is never shared by two Collectors.
  startMetricsDestination({
    name: rejectDestName,
    network,
    configPath: destRejectConfig,
    outDir: outReject,
  });
  startMetricsSourceCollector({
    name: rejectSourceName,
    network,
    envFile: envReject,
    gatewayLogsDir: join(logsRoot, 'gateway'),
    apiLogsDir: join(logsRoot, 'api'),
    stateDir: stateReject,
  });
  let rejectReady;
  try {
    rejectReady = waitFor(
      'logs at a destination that rejects metrics',
      () => {
        const records = readReceivedRecords(rejectReceivedFile);
        const sessionPids = new Set(
          records
            .filter(isSessionLogRecord)
            .map((record) => Number(record.attributes['postgresql.pid']))
        );
        if (![...keptPids].every((pid) => sessionPids.has(pid))) return null;
        if (!records.some((record) => record.attributes.requestId === marks.sentinelRequestId)) {
          return null;
        }
        return records;
      },
      { timeoutMs: 30_000, intervalMs: 300 }
    );
  } catch (error) {
    const records = readReceivedRecords(rejectReceivedFile);
    const sessionPids = [
      ...new Set(
        records
          .filter(isSessionLogRecord)
          .map((record) => Number(record.attributes['postgresql.pid']))
      ),
    ].sort((left, right) => left - right);
    throw new Error(
      `${error.message}; sessionPids=${sessionPids.join(',')}; keptPids=${[...keptPids].join(',')}; sentinel=${records.some((record) => record.attributes.requestId === marks.sentinelRequestId)}; rejectDestState=${containerStateLine(rejectDestName)}; rejectSourceState=${containerStateLine(rejectSourceName)}; pgConns=${runPsql(pgName, database, 'postgres', "SELECT count(*) FROM pg_stat_activity WHERE usename = 'observability_monitor'")}; sourceLogs=${containerLogs(rejectSourceName)}; destLogs=${containerLogs(rejectDestName)}`
    );
  }
  const rejectMetrics = readReceivedMetrics(rejectReceivedFile);
  if (rejectMetrics.length !== 0) {
    throw new Error(`A logs-only destination received ${rejectMetrics.length} metric points`);
  }
  const rejectState = containerStateLine(rejectSourceName);
  if (rejectState !== 'running true 0') {
    throw new Error(`Logs-only destination source Collector state is ${rejectState}`);
  }
  const rejectRaw = readFileSync(rejectReceivedFile, 'utf8');
  const rejectStateTar = stateVolumeTarText(rejectSourceName);
  const rejectCollectorLogs = containerLogs(rejectSourceName);
  const rejectDestinationLogs = containerLogs(rejectDestName);
  docker(['rm', '-f', '-v', rejectSourceName, rejectDestName], { timeout: 30_000 });

  startMetricsDestination({
    name: fullDestName,
    network,
    configPath: destFullConfig,
    outDir: outFull,
  });
  startMetricsSourceCollector({
    name: mainSourceName,
    network,
    envFile: envMain,
    gatewayLogsDir: join(logsRoot, 'gateway'),
    apiLogsDir: join(logsRoot, 'api'),
    stateDir: stateMain,
  });

  try {
    waitFor(
      'all metrics and session logs from the real Collector configuration',
      () => {
        const metrics = readReceivedMetrics(fullReceivedFile);
        const records = readReceivedRecords(fullReceivedFile);
        const namesSeen = new Set(metrics.map((metric) => metric.name));
        if (!EXPECTED_METRIC_NAMES.every((name) => namesSeen.has(name))) return false;
        const sessionPids = new Set(
          records
            .filter(isSessionLogRecord)
            .map((record) => Number(record.attributes['postgresql.pid']))
        );
        if (![...keptPids].every((pid) => sessionPids.has(pid))) return false;
        return records.some((record) => record.attributes.requestId === marks.sentinelRequestId);
      },
      { timeoutMs: 30_000, intervalMs: 300 }
    );
  } catch (error) {
    const metrics = readReceivedMetrics(fullReceivedFile);
    const records = readReceivedRecords(fullReceivedFile);
    const namesSeen = [...new Set(metrics.map((metric) => metric.name))].sort();
    const sessionPids = [
      ...new Set(
        records
          .filter(isSessionLogRecord)
          .map((record) => Number(record.attributes['postgresql.pid']))
      ),
    ].sort((left, right) => left - right);
    throw new Error(
      `${error.message}; metricNames=${namesSeen.join(',')}; sessionPids=${sessionPids.join(',')}; keptPids=${[...keptPids].join(',')}; sentinel=${records.some((record) => record.attributes.requestId === marks.sentinelRequestId)}; fullState=${containerStateLine(fullDestName)}; sourceState=${containerStateLine(mainSourceName)}; sourceLogs=${containerLogs(mainSourceName).slice(-3000)}; fullLogs=${containerLogs(fullDestName).slice(-2000)}`
    );
  }

  // Database down: stop PostgreSQL, verify three new host scrapes arrive, verify
  // a fresh Collector starts while the database is down, and verify PostgreSQL
  // metrics resume after restarting PostgreSQL without restarting the Collector.
  const mainStateBeforeStop = containerStateLine(mainSourceName);
  if (mainStateBeforeStop !== 'running true 0') {
    throw new Error(
      `Metrics source Collector state before database stop is ${mainStateBeforeStop}`
    );
  }
  mustDocker(['stop', '-t', '1', pgName], { timeout: 30_000 });
  const stoppedAtMs = Date.now();
  const stoppedAtNs = BigInt(stoppedAtMs) * 1_000_000n;

  startMetricsDestination({
    name: downDestName,
    network,
    configPath: destFullConfig,
    outDir: outDown,
  });
  const downStartMs = Date.now();
  const downStartNs = BigInt(downStartMs) * 1_000_000n;
  startMetricsSourceCollector({
    name: downSourceName,
    network,
    envFile: envDown,
    gatewayLogsDir: join(logsRoot, 'gateway'),
    apiLogsDir: join(logsRoot, 'api'),
    stateDir: stateDown,
  });
  const downOutFile = join(outDown, 'received.jsonl');
  const downMetrics = waitFor(
    'a Collector started with PostgreSQL down to emit host metrics',
    () => {
      const state = containerStateLine(downSourceName);
      if (state !== 'running true 0') return null;
      const points = readReceivedMetrics(downOutFile);
      const freshHost = points.filter(
        (point) =>
          point.resource['service.name'] === 'host' &&
          !point.name.startsWith('postgresql.') &&
          BigInt(point.timeUnixNano) >= downStartNs
      );
      return freshHost.length > 0 ? points : null;
    },
    { timeoutMs: 20_000, intervalMs: 300 }
  );
  const downStalePostgres = downMetrics.filter(
    (point) => point.name.startsWith('postgresql.') && BigInt(point.timeUnixNano) > stoppedAtNs
  );

  const hostTimesAfterStop = waitFor(
    'three new host scrapes after PostgreSQL stopped',
    () => {
      const points = readReceivedMetrics(fullReceivedFile);
      const times = new Set(
        points
          .filter(
            (point) =>
              point.resource['service.name'] === 'host' &&
              point.name === 'system.cpu.load_average.1m' &&
              BigInt(point.timeUnixNano) > stoppedAtNs
          )
          .map((point) => String(point.timeUnixNano))
      );
      return times.size >= 3 ? times : null;
    },
    { timeoutMs: 20_000, intervalMs: 300 }
  );
  const pointsWhileDown = readReceivedMetrics(fullReceivedFile);
  const postgresWhileDown = pointsWhileDown.filter(
    (point) => point.name.startsWith('postgresql.') && BigInt(point.timeUnixNano) > stoppedAtNs
  );

  const downLogsBeforeRemove = containerLogs(downSourceName);
  const downDestLogs = containerLogs(downDestName);
  docker(['rm', '-f', '-v', downSourceName, downDestName], { timeout: 30_000 });

  mustDocker(['start', pgName], { timeout: 30_000 });
  waitForPostgresReady(pgName, database);
  const restartedAtMs = Date.now();
  const restartedAtNs = BigInt(restartedAtMs) * 1_000_000n;
  const recoveredPoints = waitFor(
    'PostgreSQL metrics to resume after the database starts again',
    () => {
      const points = readReceivedMetrics(fullReceivedFile).filter(
        (point) =>
          point.name.startsWith('postgresql.') && BigInt(point.timeUnixNano) > restartedAtNs
      );
      return points.length > 0 ? points : null;
    },
    { timeoutMs: 20_000, intervalMs: 300 }
  );
  const mainStateAfterRestart = containerStateLine(mainSourceName);
  if (mainStateAfterRestart !== 'running true 0') {
    throw new Error(
      `Metrics source Collector state after database restart is ${mainStateAfterRestart}`
    );
  }

  const finalRecords = readReceivedRecords(fullReceivedFile);
  const finalMetrics = readReceivedMetrics(fullReceivedFile);
  const finalRaw = readFileSync(fullReceivedFile, 'utf8');
  const mainStateTar = stateVolumeTarText(mainSourceName);
  const mainCollectorLogs = containerLogs(mainSourceName);
  const fullDestinationLogs = containerLogs(fullDestName);
  const memoryUsage = mustDocker([
    'stats',
    '--no-stream',
    '--format',
    '{{.MemUsage}}',
    mainSourceName,
  ]).trim();

  const failures = [];
  assertNoMarks('metrics received records and metrics', finalRaw, marks.marksToCheck, failures);
  assertNoMarks('logs-only destination received records', rejectRaw, marks.marksToCheck, failures);
  assertNoMarks('metrics Collector state volume', mainStateTar, marks.marksToCheck, failures);
  assertNoMarks(
    'logs-only source Collector state volume',
    rejectStateTar,
    marks.marksToCheck,
    failures
  );
  for (const [label, text] of [
    ['metrics source Collector logs', mainCollectorLogs],
    ['logs-only source Collector logs', rejectCollectorLogs],
    ['metrics destination Collector logs', fullDestinationLogs],
    ['logs-only destination Collector logs', rejectDestinationLogs],
  ]) {
    assertNoMarks(label, text, marks.marksToCheck, failures);
  }
  assertNoMarks(
    'Collector logs started with database down',
    downLogsBeforeRemove,
    marks.marksToCheck,
    failures
  );
  assertNoMarks(
    'destination logs for database-down Collector',
    downDestLogs,
    marks.marksToCheck,
    failures
  );

  if (postgresWhileDown.length > 0) {
    failures.push(
      `received ${postgresWhileDown.length} postgresql.* point(s) after the database stopped (${postgresWhileDown
        .slice(0, 3)
        .map((point) => `${point.name}@${point.timeUnixNano}`)
        .join(', ')})`
    );
  }
  if (downStalePostgres.length > 0) {
    failures.push(
      `a Collector started with the database down emitted ${downStalePostgres.length} postgresql.* point(s)`
    );
  }
  if (hostTimesAfterStop.size < 3) {
    failures.push('host metrics did not continue for three scrapes after the database stopped');
  }
  if (recoveredPoints.length === 0) {
    failures.push('PostgreSQL metrics did not resume after the database started again');
  }

  const seenMetricNames = new Set();
  const seenMetricAttributeKeys = new Set();
  const seenSeries = new Set();
  let filesystemStateSeen = false;
  for (const point of finalMetrics) {
    seenMetricNames.add(point.name);
    const resourceKeys = Object.keys(point.resource).sort();
    if (
      JSON.stringify(resourceKeys) !==
      JSON.stringify(['deployment.environment.name', 'service.name'])
    ) {
      failures.push(`unexpected metric resource keys: ${resourceKeys.join(', ')}`);
    }
    if (point.resource['deployment.environment.name'] !== 'staging') {
      failures.push('metric resource is missing staging deployment.environment.name');
    }
    const expectedService = point.name.startsWith('postgresql.') ? 'postgresql' : 'host';
    if (point.resource['service.name'] !== expectedService) {
      failures.push(
        `metric ${point.name} has service.name ${String(point.resource['service.name'])} instead of ${expectedService}`
      );
    }
    for (const [key, value] of Object.entries(point.attributes)) {
      seenMetricAttributeKeys.add(key);
      if (!EXPECTED_METRIC_ATTRIBUTE_KEYS.includes(key)) {
        failures.push(`unexpected metric attribute key ${key} on ${point.name}`);
      }
      if (key === 'state') {
        if (!ALLOWED_METRIC_STATES.has(String(value))) {
          failures.push(`unexpected metric state value ${String(value)} on ${point.name}`);
        }
        if (
          point.name === 'system.filesystem.usage' ||
          point.name === 'system.filesystem.inodes.usage'
        ) {
          filesystemStateSeen = true;
        }
      }
      if (key === 'direction' && !['read', 'write'].includes(String(value))) {
        failures.push(`unexpected metric direction value ${String(value)} on ${point.name}`);
      }
      if (key === 'device' && !ALLOWED_DEVICE_PATTERN.test(String(value))) {
        failures.push(`unexpected metric device value ${String(value)} on ${point.name}`);
      }
    }
    const seriesKey = JSON.stringify([
      point.resource['service.name'],
      point.name,
      Object.entries(point.attributes).sort(([left], [right]) => left.localeCompare(right)),
    ]);
    seenSeries.add(seriesKey);
  }
  const missingMetrics = EXPECTED_METRIC_NAMES.filter((name) => !seenMetricNames.has(name));
  const extraMetrics = [...seenMetricNames].filter((name) => !EXPECTED_METRIC_NAMES.includes(name));
  if (missingMetrics.length > 0)
    failures.push(`missing metric names: ${missingMetrics.join(', ')}`);
  if (extraMetrics.length > 0) failures.push(`unexpected metric names: ${extraMetrics.join(', ')}`);
  const seenMetricAttributeKeysSorted = [...seenMetricAttributeKeys].sort();
  if (
    JSON.stringify(seenMetricAttributeKeysSorted) !==
    JSON.stringify([...EXPECTED_METRIC_ATTRIBUTE_KEYS].sort())
  ) {
    failures.push(
      `metric attribute keys are ${seenMetricAttributeKeysSorted.join(', ')}, expected ${EXPECTED_METRIC_ATTRIBUTE_KEYS.join(', ')}`
    );
  }
  if (!filesystemStateSeen)
    failures.push('filesystem state attribute is missing from disk metrics');
  if (seenSeries.size >= 200) {
    failures.push(`received ${seenSeries.size} series (must be under 200)`);
  }

  const sessionRecords = finalRecords.filter(isSessionLogRecord);
  const sessionRecordsByPid = new Map();
  const seenSessionAttributeKeys = new Set();
  for (const record of sessionRecords) {
    const resourceKeys = Object.keys(record.resource).sort();
    if (
      JSON.stringify(resourceKeys) !==
      JSON.stringify(['deployment.environment.name', 'service.name'])
    ) {
      failures.push(`unexpected session resource keys: ${resourceKeys.join(', ')}`);
    }
    if (record.resource['service.name'] !== 'postgresql') {
      failures.push(`session record service.name is ${String(record.resource['service.name'])}`);
    }
    if (record.resource['deployment.environment.name'] !== 'staging') {
      failures.push('session resource is missing staging deployment.environment.name');
    }
    if (record.body !== 'Database session sample') {
      failures.push(`unexpected session body: ${String(record.body)}`);
    }
    for (const key of Object.keys(record.attributes)) {
      seenSessionAttributeKeys.add(key);
      if (!EXPECTED_SESSION_ATTRIBUTE_KEYS.includes(key)) {
        failures.push(`unexpected session attribute key ${key}`);
      }
    }
    const pid = Number(record.attributes['postgresql.pid']);
    if (!sessionRecordsByPid.has(pid)) sessionRecordsByPid.set(pid, []);
    sessionRecordsByPid.get(pid).push(record);
  }
  const missingSessionKeys = EXPECTED_SESSION_ATTRIBUTE_KEYS.filter(
    (key) => !seenSessionAttributeKeys.has(key)
  );
  const extraSessionKeys = [...seenSessionAttributeKeys].filter(
    (key) => !EXPECTED_SESSION_ATTRIBUTE_KEYS.includes(key)
  );
  if (missingSessionKeys.length > 0) {
    failures.push(`missing session attribute keys: ${missingSessionKeys.join(', ')}`);
  }
  if (extraSessionKeys.length > 0) {
    failures.push(`unexpected session attribute keys: ${extraSessionKeys.join(', ')}`);
  }
  if (sessionRecordsByPid.has(inactivePid)) {
    failures.push('the normal idle session was exported');
  }
  for (const pid of keptPids) {
    if (!sessionRecordsByPid.has(pid))
      failures.push(`expected session pid ${pid} was not exported`);
  }
  const recordsFor = (key) => sessionRecordsByPid.get(expectedPids[key]) ?? [];
  for (const key of ['rowBlocker', 'tableBlocker', 'foreignBlocker']) {
    const records = recordsFor(key);
    if (records.length === 0) {
      failures.push(`${key} session was not exported`);
      continue;
    }
    for (const record of records) {
      if (record.attributes['postgresql.state'] !== 'idle in transaction') {
        failures.push(`${key} session state is ${String(record.attributes['postgresql.state'])}`);
      }
      if (Object.hasOwn(record.attributes, 'postgresql.blocking.pids')) {
        failures.push(`${key} blocker unexpectedly has blocking.pids`);
      }
    }
  }
  const rowWaiterRecords = recordsFor('rowWaiter');
  if (
    rowWaiterRecords.length === 0 ||
    !rowWaiterRecords.some(
      (record) =>
        record.attributes['postgresql.state'] === 'active' &&
        record.attributes['postgresql.blocking.lock.type'] === 'transactionid' &&
        parseBlockingPids(record.attributes['postgresql.blocking.pids']).length === 1 &&
        parseBlockingPids(record.attributes['postgresql.blocking.pids'])[0] ===
          expectedPids.rowBlocker
    )
  ) {
    failures.push('row lock waiter does not point to the row blocker');
  }
  const tableWaiterRecords = recordsFor('tableWaiter');
  if (
    tableWaiterRecords.length === 0 ||
    !tableWaiterRecords.some(
      (record) =>
        record.attributes['postgresql.state'] === 'active' &&
        record.attributes['postgresql.blocking.lock.type'] === 'relation' &&
        record.attributes['postgresql.blocking.lock.relation'] === 'machines' &&
        record.attributes['db.collection.name'] === 'machines' &&
        parseBlockingPids(record.attributes['postgresql.blocking.pids']).length === 1 &&
        parseBlockingPids(record.attributes['postgresql.blocking.pids'])[0] ===
          expectedPids.tableBlocker
    )
  ) {
    failures.push('table lock waiter does not point to the table blocker on machines');
  }
  for (const key of ['foreignWaiterPlain', 'foreignWaiterHyphen']) {
    const records = recordsFor(key);
    if (
      records.length === 0 ||
      !records.some(
        (record) =>
          record.attributes['postgresql.state'] === 'active' &&
          record.attributes['postgresql.blocking.lock.type'] === 'relation' &&
          record.attributes['postgresql.blocking.lock.relation'] === 'unlisted' &&
          parseBlockingPids(record.attributes['postgresql.blocking.pids']).length === 1 &&
          parseBlockingPids(record.attributes['postgresql.blocking.pids'])[0] ===
            expectedPids.foreignBlocker
      )
    ) {
      failures.push(
        `${key} does not point to the foreign table blocker with relation unlisted: ${JSON.stringify(
          records.map((record) => ({
            state: record.attributes['postgresql.state'],
            pids: record.attributes['postgresql.blocking.pids'],
            lockType: record.attributes['postgresql.blocking.lock.type'],
            relation: record.attributes['postgresql.blocking.lock.relation'],
            operation: record.attributes['db.operation.name'],
          }))
        )}`
      );
    }
  }
  if (
    !recordsFor('foreignWaiterPlain').some(
      (record) =>
        record.attributes['db.collection.name'] === 'unlisted' &&
        record.attributes['db.operation.name'] === 'UPDATE'
    )
  ) {
    failures.push('unlisted table query did not map db.collection.name to unlisted');
  }
  if (
    !recordsFor('foreignWaiterHyphen').some(
      (record) => record.attributes['db.operation.name'] === 'CREATE'
    )
  ) {
    failures.push('unlisted index query did not map db.operation.name to CREATE');
  }

  const rejectSessionPids = new Set(
    rejectReady
      .filter(isSessionLogRecord)
      .map((record) => Number(record.attributes['postgresql.pid']))
  );
  const missingRejectPids = [...keptPids].filter((pid) => !rejectSessionPids.has(pid));
  if (missingRejectPids.length > 0) {
    failures.push(`logs-only destination is missing session pids: ${missingRejectPids.join(', ')}`);
  }
  if (!rejectReady.some((record) => record.attributes.requestId === marks.sentinelRequestId)) {
    failures.push('logs-only destination is missing the gateway sentinel log');
  }

  if (failures.length > 0) {
    throw new Error(`Metrics leak smoke failed:\n- ${failures.join('\n- ')}`);
  }

  const durationMs = Date.now() - startedAt;
  if (durationMs >= 60_000) {
    throw new Error(`Metrics phase took ${durationMs} ms (must be under 60000 ms)`);
  }
  return {
    durationMs,
    series: seenSeries.size,
    memory: memoryUsage,
    metricNames: [...seenMetricNames].sort(),
    metricAttributeKeys: seenMetricAttributeKeysSorted,
    sessionAttributeKeys: [...seenSessionAttributeKeys].sort(),
    sessionRecords: sessionRecords.length,
    keptSessionPids: [...keptPids].sort((left, right) => left - right),
    inactiveSessionPid: inactivePid,
    logsOnlyDestinationRecords: rejectReady.length,
    logsOnlySessionPids: [...rejectSessionPids].sort((left, right) => left - right),
    filesystemState: filesystemStateSeen,
    databaseDown: {
      stoppedAtMs,
      hostScrapesAfterStop: hostTimesAfterStop.size,
      postgresqlPointsAfterStop: postgresWhileDown.length,
      downCollectorHostPoints: downMetrics.filter(
        (point) => point.resource['service.name'] === 'host'
      ).length,
      downCollectorPostgresqlPoints: downMetrics.filter((point) =>
        point.name.startsWith('postgresql.')
      ).length,
      restartedAtMs,
      recoveredPostgresqlPoints: recoveredPoints.length,
    },
  };
}

async function main() {
  if (!statSync(REAL_CONFIG, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing Collector config: ${REAL_CONFIG}`);
  }
  if (!statSync(REAL_FILTER, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing generated filter: ${REAL_FILTER}`);
  }
  if (!statSync(REAL_METRICS_CONFIG, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing metrics config: ${REAL_METRICS_CONFIG}`);
  }
  if (!statSync(PROVISION_DB_USER_SCRIPT, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing database role provision script: ${PROVISION_DB_USER_SCRIPT}`);
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'obs-leak-'));
  const prefix = `obs-leak-${process.pid}-${randomBytes(3).toString('hex')}`;
  const network = `${prefix}-net`;
  const metricsNetwork = `${prefix}-mnet`;
  const names = [];
  let result;
  const cleanup = () => {
    for (const name of names) {
      docker(['rm', '-f', '-v', name], { timeout: 30_000 });
    }
    docker(['network', 'rm', metricsNetwork], { timeout: 30_000 });
    docker(['network', 'rm', network], { timeout: 30_000 });
    try {
      rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // Best effort: Docker-created state files may be owned by another uid.
    }
  };
  try {
    collectorImage = resolveCollectorImage();
    writeRealLoggerConfig(tempRoot);
    const serverToken = `smoke-env-token-${randomBytes(4).toString('hex')}`;
    const marks = createMarks(serverToken);
    mustDocker(['network', 'create', '--internal', network], { timeout: 30_000 });
    mustDocker(['network', 'create', '--internal', metricsNetwork], { timeout: 30_000 });
    const content = assertContentPhase({ tempRoot, marks, prefix, network, names });
    const queue = assertQueuePhase({ tempRoot, marks, prefix, network, names });
    const metricsStart = Date.now();
    const metrics = assertMetricsPhase({
      tempRoot,
      prefix,
      network: metricsNetwork,
      names,
    });
    const metricsDurationMs = Date.now() - metricsStart;
    result = {
      content,
      queue,
      metrics: { ...metrics, phaseDurationMs: metricsDurationMs },
      expectedAttributeKeys: EXPECTED_ATTRIBUTE_KEYS,
    };
    console.log(
      JSON.stringify(
        {
          ok: true,
          content: {
            records: content.records,
            expectedRecords: content.expectedRecords,
            keys: content.keys,
            services: content.services,
            versions: content.versions.filter(Boolean),
          },
          queue: result.queue,
          metrics: result.metrics,
        },
        null,
        2
      )
    );
  } finally {
    cleanup();
  }
  void result;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
