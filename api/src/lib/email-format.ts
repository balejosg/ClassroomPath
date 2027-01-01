import { getScheduleTimeZone } from '../services/schedules/schedule-time.js';
import type { ApiLocale } from './api-content.js';

const FORMAT_CHARACTERS = /\p{Cf}/gu;
const LINE_BREAKS = /[\t\n\r\f\v\u0085\u2028\u2029]+/gu;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/gu;
const DOT_VARIANTS = /[\u3002\uFF0E\uFF61]/gu;
const FULLWIDTH_URL_PUNCTUATION = /[\uFF1A\uFF0F]/gu;
const DOMAIN_LIKE = /(?:^|[\s.])(?:[A-Za-z0-9-]+\.)+[a-z]{2,63}(?=$|[\s/?#:])/u;
const IPV4_LIKE =
  /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?![\d.])/u;
const MAX_DISPLAY_NAME_CODE_POINTS = 80;
const TRUNCATION_SCAN_CODE_UNITS = 512;

export function sanitizeEmailDisplayName(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const cleaned = value
    .replace(FORMAT_CHARACTERS, '')
    .replace(LINE_BREAKS, ' ')
    .replace(CONTROL_CHARACTERS, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(DOT_VARIANTS, '.');

  if (cleaned.length === 0) {
    return null;
  }

  // Bound the input before any code-point array or address check so an
  // attacker-controlled name can never trigger expensive pattern matching.
  const bounded = cleaned.slice(0, TRUNCATION_SCAN_CODE_UNITS);
  const codePoints = Array.from(bounded);
  const truncated = codePoints.length > MAX_DISPLAY_NAME_CODE_POINTS;
  const base = codePoints.slice(0, MAX_DISPLAY_NAME_CODE_POINTS).join('');

  if (base.length === 0) {
    return null;
  }

  const detection = base.replace(FULLWIDTH_URL_PUNCTUATION, (character) =>
    character === '\uFF1A' ? ':' : '/'
  );

  if (
    detection.includes('://') ||
    detection.includes('@') ||
    /www\./iu.test(detection) ||
    DOMAIN_LIKE.test(detection) ||
    IPV4_LIKE.test(detection)
  ) {
    return null;
  }

  const spaced = base.replace(/\.(?=\p{L}{2,})/gu, '. ');
  const spacedCodePoints = Array.from(spaced);

  if (truncated || spacedCodePoints.length > MAX_DISPLAY_NAME_CODE_POINTS + 1) {
    return `${spacedCodePoints.slice(0, MAX_DISPLAY_NAME_CODE_POINTS).join('')}…`;
  }

  return spaced;
}

export function formatEmailDate(
  iso: string,
  locale: ApiLocale,
  timeZone: string = getScheduleTimeZone()
): string {
  const date = new Date(iso);
  const parts = new Intl.DateTimeFormat(locale === 'es' ? 'es-ES' : 'en-GB', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);

  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? '';

  const weekday = part('weekday');
  const day = part('day');
  const month = part('month');
  const year = part('year');
  const rawHour = part('hour');
  const hour = rawHour === '24' ? '00' : rawHour;
  const minute = part('minute');

  return locale === 'es'
    ? `${weekday}, ${day} de ${month} de ${year}, a las ${hour}:${minute}`
    : `${weekday}, ${day} ${month} ${year}, at ${hour}:${minute}`;
}

export function formatEmailTimeZoneLabel(
  locale: ApiLocale,
  timeZone: string = getScheduleTimeZone()
): string {
  if (timeZone === 'Europe/Madrid') {
    return locale === 'es' ? 'hora peninsular española' : 'mainland Spain time';
  }

  return timeZone;
}
