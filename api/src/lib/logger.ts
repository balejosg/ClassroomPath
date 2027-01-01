import { accessSync, constants, mkdirSync } from 'node:fs';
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

interface FileStreamFactory {
  _createStream: (source: unknown) => NodeJS.EventEmitter;
}

/**
 * A log file that cannot be written must not stop the service. Winston throws
 * for a folder it cannot create, and hides the errors of the file stream while
 * it holds every later line in memory: drop the file at the first failure.
 */
function addLogFile(options: winston.transports.FileTransportOptions & { filename: string }): void {
  let transport: winston.transports.FileTransportInstance | undefined;
  let reported = false;
  const fail = (error: unknown): void => {
    if (transport) baseLogger.remove(transport);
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
    transport = new winston.transports.File(options);
  } catch (error) {
    fail(error);
    return;
  }

  // The file is opened later, and again at each rotation.
  const files = transport as unknown as FileStreamFactory;
  const createStream = files._createStream.bind(transport);
  files._createStream = (source): NodeJS.EventEmitter => createStream(source).on('error', fail);
  baseLogger.add(transport);
  transport.on('error', fail);
}

// `tailable` keeps the current file name.
if (isProduction) {
  // Winston emits the error of a transport on the logger too.
  baseLogger.on('error', () => undefined);
  addLogFile({
    filename: 'logs/error.log',
    level: 'error',
    maxsize: 5 * 1024 * 1024,
    maxFiles: 5,
    tailable: true,
  });
  addLogFile({
    filename: 'logs/combined.log',
    maxsize: 10 * 1024 * 1024,
    maxFiles: 10,
    tailable: true,
  });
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
      ip,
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

function flushLogs(): Promise<void> {
  if (flushPromise) return flushPromise;
  flushPromise = new Promise<void>((resolve) => {
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;
    const done = (): void => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      resolve();
    };
    timeout = setTimeout(done, LOG_FLUSH_TIMEOUT_MS);
    try {
      baseLogger.end(done);
    } catch {
      done();
    }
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
