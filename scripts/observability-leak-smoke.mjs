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

function readReceivedRecords(filePath) {
  if (!statSync(filePath, { throwIfNoEntry: false })?.isFile()) return [];
  const records = [];
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const payload = JSON.parse(line);
    for (const resourceLogs of payload.resourceLogs ?? []) {
      const resource = {};
      for (const attribute of resourceLogs.resource?.attributes ?? []) {
        resource[attribute.key] = parseAttributeValue(attribute.value);
      }
      for (const scopeLogs of resourceLogs.scopeLogs ?? []) {
        for (const record of scopeLogs.logRecords ?? []) {
          const attributes = {};
          for (const attribute of record.attributes ?? []) {
            attributes[attribute.key] = parseAttributeValue(attribute.value);
          }
          records.push({
            resource,
            body: parseAttributeValue(record.body),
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

function runRealLogger({ modulePath, scriptPath, workDir, version, loggerCalls }) {
  const sourcePath = modulePath;
  const code = `
import { pathToFileURL } from 'node:url';
import { logger } from ${JSON.stringify(pathToFileURL(sourcePath).href)};
const calls = ${JSON.stringify(loggerCalls)};
for (const call of calls) {
  logger[call.level](call.message, call.meta);
}
setTimeout(() => process.exit(0), 600);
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
  };
  if (marks.personHost.length !== 21) throw new Error('personHost mark must be 21 characters');
  return marks;
}

function buildContentFixture(gatewayLog, apiLog, tempRoot, marks) {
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

  const gatewayRealLines = readFileSync(join(gatewayRealDir, 'logs/combined.log'), 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean);
  const apiRealLines = readFileSync(join(apiRealDir, 'logs/combined.log'), 'utf8')
    .split(/\r?\n/u)
    .filter(Boolean);
  gatewayLines.push(...gatewayRealLines);
  apiLines.push(...apiRealLines);
  expectedRecords += gatewayRealLines.length + apiRealLines.length;

  const pushGateway = (value, keep) => {
    gatewayLines.push(typeof value === 'string' ? value : JSON.stringify(value));
    if (keep) expectedRecords += 1;
  };
  const pushApi = (value, keep) => {
    apiLines.push(typeof value === 'string' ? value : JSON.stringify(value));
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

  // Unknown route, reason, procedure and bucket must arrive as literal unlisted.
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

  mkdirSync(dirname(gatewayLog), { recursive: true });
  mkdirSync(dirname(apiLog), { recursive: true });
  writeFileSync(gatewayLog, `${gatewayLines.join('\n')}\n`, { mode: 0o644 });
  writeFileSync(apiLog, `${apiLines.join('\n')}\n`, { mode: 0o644 });
  chmodSync(dirname(gatewayLog), 0o755);
  chmodSync(dirname(apiLog), 0o755);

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
    gatewayLog,
    apiLog,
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
  const gatewayLogPath = join(logsRoot, 'gateway/combined.log');
  const apiLogPath = join(logsRoot, 'api/combined.log');
  const built = buildContentFixture(gatewayLogPath, apiLogPath, tempRoot, marks);
  const inputLineCount =
    readFileSync(gatewayLogPath, 'utf8')
      .split(/\r?\n/u)
      .filter((line) => line.length > 0).length +
    readFileSync(apiLogPath, 'utf8')
      .split(/\r?\n/u)
      .filter((line) => line.length > 0).length;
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

async function main() {
  if (!statSync(REAL_CONFIG, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing Collector config: ${REAL_CONFIG}`);
  }
  if (!statSync(REAL_FILTER, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`Missing generated filter: ${REAL_FILTER}`);
  }
  const tempRoot = mkdtempSync(join(tmpdir(), 'obs-leak-'));
  const prefix = `obs-leak-${process.pid}-${randomBytes(3).toString('hex')}`;
  const network = `${prefix}-net`;
  const names = [];
  let result;
  const cleanup = () => {
    for (const name of names) {
      docker(['rm', '-f', name], { timeout: 30_000 });
    }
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
    const content = assertContentPhase({ tempRoot, marks, prefix, network, names });
    const queue = assertQueuePhase({ tempRoot, marks, prefix, network, names });
    result = { content, queue, expectedAttributeKeys: EXPECTED_ATTRIBUTE_KEYS };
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
