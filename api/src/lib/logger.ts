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

interface HttpRequestLogMeta extends LogMeta {
  requestId: string | undefined;
  method: string;
  path: string;
  statusCode: number;
  durationMs: number;
  userAgent: string | undefined;
  ip: string | undefined;
}

// Case-insensitive on purpose: Express also delivers /W/<token>/whitelist.txt.
const MACHINE_TOKEN_PATH_PATTERN = /(\/w\/)[^/?#\s"'<>]+/giu;
const SENSITIVE_QUERY_PARAMETER_PATTERN =
  /([?&](?:ref|email|token|access_token|accessToken|enrollmentToken|jwt|authorization|cookie)=)[^&#\s"'<>]*/giu;
// tRPC queries carry their whole input here, invitation tokens included.
const TRPC_INPUT_PARAMETER_PATTERN = /([?&]input=)[^&#\s]*/giu;

const EMAIL_ADDRESS_PATTERN = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu;

export function redactEmailAddresses(value: string): string {
  return value.replace(EMAIL_ADDRESS_PATTERN, 'REDACTED');
}

export function redactSensitiveUrlText(value: string): string {
  return value
    .replace(MACHINE_TOKEN_PATH_PATTERN, '$1REDACTED')
    .replace(SENSITIVE_QUERY_PARAMETER_PATTERN, '$1REDACTED')
    .replace(TRPC_INPUT_PARAMETER_PATTERN, '$1REDACTED');
}

const isProduction = process.env.NODE_ENV === 'production';
const logLevel = process.env.LOG_LEVEL ?? (isProduction ? 'info' : 'debug');

const devFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
  winston.format.colorize(),
  winston.format.printf(({ timestamp, level, message, requestId, ...meta }) => {
    const requestPrefix =
      typeof requestId === 'string' && requestId.length > 0 ? `[${requestId}] ` : '';
    const metaStr = Object.keys(meta).length > 0 ? ` ${JSON.stringify(meta)}` : '';
    return `${timestamp as string} ${level}: ${requestPrefix}${message as string}${metaStr}`;
  })
);

const prodFormat = winston.format.combine(winston.format.timestamp(), winston.format.json());

const baseLogger = winston.createLogger({
  level: logLevel,
  format: isProduction ? prodFormat : devFormat,
  defaultMeta: { service: 'classroompath-gateway' },
  transports: [
    new winston.transports.Console({
      handleExceptions: true,
      handleRejections: true,
    }),
  ],
});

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

function logHttpRequest(meta: HttpRequestLogMeta): void {
  let level: 'info' | 'warn' | 'error' = 'info';

  if (meta.statusCode >= 500) {
    level = 'error';
  } else if (meta.statusCode >= 400) {
    level = 'warn';
  }

  baseLogger[level]('HTTP request completed', meta);
}

function requestMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();

  res.on('finish', () => {
    logHttpRequest({
      requestId: getRequestId(req),
      method: req.method,
      path: redactSensitiveUrlText(req.originalUrl || req.url),
      statusCode: res.statusCode,
      durationMs: Number((performance.now() - startedAt).toFixed(2)),
      userAgent: req.get('user-agent'),
      ip: getClientIp(req),
    });
  });

  next();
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
  httpRequest: logHttpRequest,
  requestMiddleware,
};
