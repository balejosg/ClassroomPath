import { accessSync, constants, lstatSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  annotateRequestLog,
  createRequestLog,
  describeErrorOrigin,
  runWithRequestLog,
  scrubLogValue,
  type ErrorOrigin,
} from '../openpath/request-log.js';
import type { NextFunction, Request, Response } from 'express';
import winston from 'winston';

import { getClientIp } from './http-request-meta.js';
import { getRequestId } from './request-id.js';

interface ChildLogger {
  info: (message: string, meta?: Record<string, unknown>) => void;
  warn: (message: string, meta?: Record<string, unknown>) => void;
  error: (message: string, meta?: Record<string, unknown>) => void;
  debug: (message: string, meta?: Record<string, unknown>) => void;
}

interface LogMeta {
  [key: string]: unknown;
}

const isProduction = process.env.NODE_ENV === 'production';
const logLevel = process.env.LOG_LEVEL ?? (isProduction ? 'info' : 'debug');

const SLOW_REQUEST_THRESHOLD_MS = parseInt(process.env.SLOW_REQUEST_THRESHOLD_MS ?? '1000', 10);

const SERVICE_NAME = 'classroompath-gateway';
const SERVICE_VERSION = /^[A-Za-z0-9._-]{1,64}$/u.test(process.env.SERVICE_VERSION ?? '')
  ? process.env.SERVICE_VERSION
  : 'unknown';

// Container and deploy health checks call these all the time.
const HEALTH_CHECK_PATHS = new Set(['/health', '/ready', '/cp/health', '/cp/ready']);

// The folder that holds api/, whether this runs from src or from dist.
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Where an internal error comes from, as safe fields. */
export function errorOrigin(error: unknown): ErrorOrigin {
  return describeErrorOrigin(error, APP_ROOT);
}

/** Only teachers and administrators are named on the request line. */
export function annotateStaffUser(userId: string, roles: readonly string[]): void {
  const role = roles.includes('admin')
    ? 'admin'
    : roles.includes('teacher')
      ? 'teacher'
      : undefined;
  if (role) annotateRequestLog({ 'user.id': userId, 'user.role': role });
}

// Every line passes through here, so that no call site can forget it.
const scrubFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    info[key] = scrubLogValue(info[key]);
  }
  info['service.name'] = SERVICE_NAME;
  info['service.version'] = SERVICE_VERSION;
  return info;
});

const devFormat = winston.format.combine(
  scrubFormat(),
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message, requestId, ...meta }) => {
    const requestPrefix =
      typeof requestId === 'string' && requestId.length > 0 ? `[${requestId}]` : '';
    const metaStr = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp as string} ${level}: ${requestPrefix} ${message as string}${metaStr}`;
  })
);

const prodFormat = winston.format.combine(
  scrubFormat(),
  winston.format.timestamp(),
  winston.format.json()
);

const baseLogger = winston.createLogger({
  level: logLevel,
  format: isProduction ? prodFormat : devFormat,
  defaultMeta: { service: SERVICE_NAME },
  transports: [
    new winston.transports.Console({
      handleExceptions: true,
      handleRejections: true,
    }),
  ],
});

const LOG_FOLDER = 'logs';
const LOG_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const LOG_TOTAL_LIMITS = { combined: 100 * 1024 * 1024, error: 25 * 1024 * 1024 } as const;
const LOG_FILE_OPTIONS = {
  error: { level: 'error', maxsize: 5 * 1024 * 1024, maxFiles: 5 },
  combined: { maxsize: 10 * 1024 * 1024, maxFiles: 10 },
} as const;
const LOG_WAIT_RETRY_MS = 10;
const LOG_WAIT_MAX_ATTEMPTS = 500;
type LogKind = keyof typeof LOG_TOTAL_LIMITS;
type FileTransport = winston.transports.FileTransportInstance;
interface InternalFileTransport extends FileTransport {
  _rotate?: boolean;
  _opening?: boolean;
  _pendingSize?: number;
  _stream?: { readableLength?: number };
  _endStream?: (callback?: () => void) => void;
}

const utcDay = (timestamp = Date.now()): string => new Date(timestamp).toISOString().slice(0, 10);
const logFilePath = (kind: LogKind, day: string): string =>
  path.join(LOG_FOLDER, `${kind}-${day}.log`);
const dayStart = (day: string): number => Date.parse(`${day}T00:00:00.000Z`);

function removeLogFile(filePath: string): boolean {
  try {
    unlinkSync(filePath);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      baseLogger.warn('Could not delete old log file', { file: filePath, error });
    }
    return code === 'ENOENT';
  }
}

function cleanupLogFiles(day: string): void {
  let entries: string[];
  try {
    entries = readdirSync(LOG_FOLDER);
  } catch {
    return;
  }
  const now = Date.now();
  const current = dayStart(day);
  const active = new Set([logFilePath('combined', day), logFilePath('error', day)]);
  const kept: [string, LogKind, number, number][] = [];
  for (const name of entries) {
    const dated = /^(combined|error)-(\d{4}-\d{2}-\d{2})(\d*)\.log$/u.exec(name);
    const legacy = dated ? null : /^(combined|error)\d*\.log$/u.exec(name);
    if (!dated && !legacy) continue;
    const file = path.join(LOG_FOLDER, name);
    let stats: Stats;
    try {
      stats = lstatSync(file);
    } catch {
      continue;
    }
    if (!stats.isFile() || stats.isSymbolicLink()) continue;
    const dateText = dated?.[2] ?? '';
    const dayMs = dayStart(dateText);
    if (dated && (!Number.isFinite(dayMs) || utcDay(dayMs) !== dateText)) continue;
    const kind = (dated?.[1] ?? legacy?.[1]) as LogKind;
    const time = dated ? dayMs : stats.mtimeMs;
    const age = dated ? current - dayMs : now - stats.mtimeMs;
    if (!active.has(file) && age >= LOG_RETENTION_MS) removeLogFile(file);
    else kept.push([file, kind, stats.size, time]);
  }
  for (const kind of ['combined', 'error'] as const) {
    const files = kept.filter(([, fileKind]) => fileKind === kind).sort((a, b) => a[3] - b[3]);
    let total = files.reduce((sum, file) => sum + file[2], 0);
    for (const file of files) {
      if (total <= LOG_TOTAL_LIMITS[kind]) break;
      if (active.has(file[0])) continue;
      if (removeLogFile(file[0])) total -= file[2];
    }
  }
}

interface FileStreamFactory {
  _createStream: (source: unknown) => NodeJS.EventEmitter;
}

const closingLogFiles = new Set<FileTransport>();
let activeTransports: FileTransport[] = [];
let openDay = '';

function retireLogFile(transport: FileTransport): void {
  if (!transport.writableFinished && !transport.destroyed) {
    closingLogFiles.add(transport);
    const done = (): void => {
      closingLogFiles.delete(transport);
    };
    for (const event of ['finish', 'error', 'close'] as const) transport.once(event, done);
  }
  baseLogger.remove(transport);
}

function deferWhile(
  waits: Set<NodeJS.Timeout>,
  stopped: () => boolean,
  busy: () => boolean,
  run: () => void,
  attempt = 0
): void {
  if (stopped()) return;
  if (!busy() || attempt >= LOG_WAIT_MAX_ATTEMPTS) {
    run();
    return;
  }
  const timer = setTimeout(() => {
    waits.delete(timer);
    deferWhile(waits, stopped, busy, run, attempt + 1);
  }, LOG_WAIT_RETRY_MS);
  waits.add(timer);
}

/**
 * A log file that cannot be written must not stop the service. Winston throws
 * for a folder it cannot create, and hides the errors of the file stream while
 * it holds every later line in memory: drop the file at the first failure.
 */
function addLogFile(
  options: winston.transports.FileTransportOptions & { filename: string }
): FileTransport | undefined {
  let transport: FileTransport | undefined;
  let reported = false;
  let failed = false;
  let originalClosed = false;
  let originalClose: (() => void) | undefined;
  const waits = new Set<NodeJS.Timeout>();
  const closeOriginal = (): void => {
    if (originalClosed) return;
    originalClosed = true;
    originalClose?.();
  };
  const fail = (error: unknown): void => {
    if (!failed) {
      failed = true;
      for (const timer of waits) clearTimeout(timer);
      waits.clear();
      if (transport !== undefined) {
        closingLogFiles.delete(transport);
        activeTransports = activeTransports.filter((current) => current !== transport);
        transport.close = closeOriginal;
        baseLogger.remove(transport);
        closeOriginal();
      }
    }
    if (reported) return;
    reported = true;
    baseLogger.error('Log file unavailable, logging to the console only', {
      file: options.filename,
      error,
    });
  };

  try {
    const folder = path.dirname(options.filename);
    mkdirSync(folder, { recursive: true });
    accessSync(folder, constants.W_OK);
    const created = new winston.transports.File(options);
    transport = created;
    originalClose = created.close?.bind(created);
    const internal = created as InternalFileTransport;
    // The installed File transport drops buffered bytes when it unpipes for rotation.
    const endStream = internal._endStream?.bind(created);
    if (endStream !== undefined) {
      internal._endStream = (callback: () => void = (): void => undefined): void => {
        deferWhile(
          waits,
          () => failed,
          () => (internal._stream?.readableLength ?? 0) > 0 && !created.destroyed,
          () => {
            if (!failed) endStream(callback);
          }
        );
      };
    }
    // File.close() cuts its pending stream; wait for rotation and end() lets _final flush it.
    created.close = (): void => {
      deferWhile(
        waits,
        () => failed,
        () =>
          !created.writableEnded &&
          !created.destroyed &&
          (internal._rotate === true ||
            internal._opening === true ||
            (internal._pendingSize ?? 0) > 0 ||
            created.writableLength > 0),
        () => {
          if (!failed && !created.writableEnded && !created.destroyed) created.end();
        }
      );
    };
  } catch (error) {
    fail(error);
    return undefined;
  }

  // The file is opened later, and again at each rotation.
  const files = transport as unknown as FileStreamFactory;
  const createStream = files._createStream.bind(transport);
  files._createStream = (source): NodeJS.EventEmitter => createStream(source).on('error', fail);
  baseLogger.add(transport);
  transport.on('error', fail);
  return transport;
}

function openLogFiles(day: string): void {
  const previous = activeTransports;
  openDay = day;
  activeTransports = (['error', 'combined'] as const)
    .map((kind) =>
      addLogFile({
        filename: logFilePath(kind, day),
        ...LOG_FILE_OPTIONS[kind],
        tailable: true,
      })
    )
    .filter((transport): transport is FileTransport => transport !== undefined);
  for (const transport of previous) retireLogFile(transport);
  cleanupLogFiles(day);
}

// Add file transports in production; look for a new UTC day every minute.
if (isProduction) {
  // Winston emits the error of a transport on the logger too.
  baseLogger.on('error', () => undefined);
  openLogFiles(utcDay());
  setInterval(() => {
    const day = utcDay();
    if (day !== openDay) openLogFiles(day);
  }, 60_000).unref();
}

function createChildLogger(meta: LogMeta): ChildLogger {
  return {
    info: (message: string, extra: Record<string, unknown> = {}): void => {
      baseLogger.info(message, { ...meta, ...extra });
    },
    warn: (message: string, extra: Record<string, unknown> = {}): void => {
      baseLogger.warn(message, { ...meta, ...extra });
    },
    error: (message: string, extra: Record<string, unknown> = {}): void => {
      baseLogger.error(message, { ...meta, ...extra });
    },
    debug: (message: string, extra: Record<string, unknown> = {}): void => {
      baseLogger.debug(message, { ...meta, ...extra });
    },
  };
}

function createRequestLogger(requestId: string, meta: LogMeta = {}): ChildLogger {
  return createChildLogger({ requestId, ...meta });
}

/** The pattern Express matched, never the URL the caller sent. */
function requestRoute(req: Request): string {
  // A mount path is matched without regard to case. It is unset, whatever the
  // type says, when the answer comes from the Express final handler.
  const mount = (req.baseUrl as string | undefined)?.toLowerCase() ?? '';
  const trpc = /^((?:\/cp)?\/trpc)(?:\/|$)/u.exec(mount);
  if (trpc) return `${String(trpc[1])}/:procedure`;
  const route = req.route as { path: unknown } | undefined;
  if (route === undefined) return mount === '' ? 'unmatched' : mount;
  // Only the SPA entries are registered with a list or a regular expression.
  return typeof route.path === 'string' ? `${mount}${route.path}` : 'static';
}

/**
 * Writes one line per request, when the answer is sent or the connection is
 * gone, and keeps what the rest of the request learns about it.
 */
function requestMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();
  const log = createRequestLog();
  const { socket } = req;
  // Read now: mounts rewrite the path, and a closed socket has no address.
  const requestPath = req.path;
  const ip = getClientIp(req);
  let done = false;

  const complete = (): void => {
    if (done) return;
    done = true;

    const durationMs = Number((performance.now() - startedAt).toFixed(2));
    const status = res.statusCode;
    const clientGone = !res.writableFinished && (socket.readableEnded || socket.errored !== null);
    // An event stream is meant to stay open until one side leaves.
    const isEventStream = String(res.getHeader('content-type')).startsWith('text/event-stream');
    const aborted = !isEventStream && clientGone;
    const slow = !isEventStream && durationMs > SLOW_REQUEST_THRESHOLD_MS;
    const recorded = log.fields();

    let level: 'error' | 'warn' | 'info' | 'debug' = 'info';
    if (status >= 500) {
      level = 'error';
    } else if (!isEventStream && (status >= 400 || aborted || slow)) {
      level = 'warn';
    } else if (HEALTH_CHECK_PATHS.has(requestPath)) {
      level = 'debug';
    }

    baseLogger[level]('HTTP request completed', {
      requestId: getRequestId(req),
      'http.request.method': req.method,
      ...recorded,
      'http.route': recorded['http.route'] ?? requestRoute(req),
      'http.response.status_code': status,
      durationMs,
      aborted,
      ...(isEventStream
        ? { 'openpath.sse.close_reason': clientGone ? 'client_closed' : 'server_closed' }
        : {}),
      path: requestPath,
      ...(status >= 400 ? { ip } : {}),
      userAgent: req.get('user-agent'),
      ...(slow ? { slow, threshold: SLOW_REQUEST_THRESHOLD_MS } : {}),
    });
  };

  res.once('finish', complete);
  res.once('close', complete);
  runWithRequestLog(log, next);
}

const LOG_FLUSH_TIMEOUT_MS = 1_000;
let flushPromise: Promise<void> | null = null;

function waitForClosingLogFiles(): Promise<void> {
  return Promise.all(
    [...closingLogFiles].map(
      (transport) =>
        new Promise<void>((resolve) => {
          if (transport.writableFinished || transport.destroyed) {
            resolve();
            return;
          }
          const done = (): void => {
            resolve();
          };
          for (const event of ['finish', 'error', 'close'] as const) {
            transport.once(event, done);
          }
        })
    )
  ).then(() => undefined);
}

function flushLogs(): Promise<void> {
  if (flushPromise) return flushPromise;
  flushPromise = new Promise<void>((resolve) => {
    let settled = false;
    let remaining = 2;
    let timeout: NodeJS.Timeout | undefined;
    const done = (): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve();
    };
    const oneDone = (): void => {
      remaining -= 1;
      if (remaining === 0) done();
    };
    timeout = setTimeout(done, LOG_FLUSH_TIMEOUT_MS);
    const endLogger = (): void => {
      try {
        baseLogger.end(oneDone);
      } catch {
        oneDone();
      }
    };
    void waitForClosingLogFiles().then(oneDone, oneDone);
    endLogger();
  });
  return flushPromise;
}

export const logger = {
  info: (message: string, meta?: Record<string, unknown>): void => {
    baseLogger.info(message, meta);
  },
  warn: (message: string, meta?: Record<string, unknown>): void => {
    baseLogger.warn(message, meta);
  },
  error: (message: string, meta?: Record<string, unknown>): void => {
    baseLogger.error(message, meta);
  },
  debug: (message: string, meta?: Record<string, unknown>): void => {
    baseLogger.debug(message, meta);
  },
  child: createChildLogger,
  request: createRequestLogger,
  requestMiddleware,
  flush: flushLogs,
};
