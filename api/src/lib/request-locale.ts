import type { ApiLocale } from './api-content.js';
import { resolveProductLocaleFromAcceptLanguage } from './public-spa-ssr.js';

interface LocaleRequest {
  headers?: unknown;
}

function readAcceptLanguage(headers: unknown): string | string[] | undefined {
  if (!headers || typeof headers !== 'object') {
    return undefined;
  }

  const record = headers as Record<string, unknown>;
  const value = record['accept-language'] ?? record['Accept-Language'];

  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.filter((entry): entry is string => typeof entry === 'string');
  }

  return undefined;
}

export function resolveRequestLocale(req?: LocaleRequest | null): ApiLocale {
  return resolveProductLocaleFromAcceptLanguage(readAcceptLanguage(req?.headers), 'en');
}
