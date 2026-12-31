/**
 * Formats the operator-facing description of a pending production promotion and
 * resolves the next patch tag from the remote version tags.
 *
 * Invoked by: `scripts/describe-promotion.mjs` and the workflow tests.
 * Usage: (library module, not invoked directly)
 */

export const PROMOTION_READY_TEXT = 'Promoción lista: falta tu visto bueno';
export const PROMOTION_CHANGED_PATHS = Object.freeze([
  '.github',
  'scripts',
  'docker',
  'config',
  'package.json',
  'package-lock.json',
]);
export const TELEGRAM_MAX_FILES = 10;
export const SOAK_EXCEPTION_MAX_LENGTH = 200;
export const CANARY_APPROVED_LINE = 'Canario del aula: aprobado';
export const CANARY_NOT_REQUIRED_LINE =
  'Canario del aula: no hace falta (no cambia el agente de Windows ni la extensión)';
const UNSAFE_SOAK_TEXT_PATTERN = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

export function sanitizeSoakExceptionReason(reason) {
  return String(reason ?? '')
    .replace(UNSAFE_SOAK_TEXT_PATTERN, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * @param {{ outcome?: string, reason?: string }} [options]
 * @returns {string}
 */
export function buildCanaryLine({ outcome, reason = '' } = {}) {
  if (outcome === 'passed') return CANARY_APPROVED_LINE;
  if (outcome === 'not-required') return CANARY_NOT_REQUIRED_LINE;
  if (outcome === 'overridden') {
    const cleaned = sanitizeSoakExceptionReason(reason);
    if (!cleaned) return '';
    return `${'Sin canario del aula: '}${cleaned}`.slice(0, SOAK_EXCEPTION_MAX_LENGTH);
  }
  return '';
}

function escapeSummaryHtml(value) {
  return String(value ?? '')
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');
}

/**
 * @param {string} output
 * @returns {Array<{ tag: string, major: number, minor: number, patch: number }>}
 */
export function parseRemoteVersionTags(output) {
  const tags = [];
  for (const line of String(output ?? '').split(/\r?\n/u)) {
    const parts = line.trim().split(/\s+/u);
    if (parts.length < 2) continue;
    const ref = parts[1];
    if (!ref.startsWith('refs/tags/')) continue;
    const tag = ref.slice('refs/tags/'.length);
    const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(tag);
    if (!match) continue;
    tags.push({
      tag,
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
    });
  }
  tags.sort((left, right) => {
    if (left.major !== right.major) return right.major - left.major;
    if (left.minor !== right.minor) return right.minor - left.minor;
    return right.patch - left.patch;
  });
  return tags;
}

/**
 * @param {string} remoteTagsOutput
 * @returns {{ previousTag: string, nextTag: string }}
 */
export function resolveNextPromotionTag(remoteTagsOutput) {
  const tags = parseRemoteVersionTags(remoteTagsOutput);
  if (tags.length === 0) {
    throw new Error('No remote vX.Y.Z tags found to compute the next promotion tag');
  }
  const latest = tags[0];
  return {
    previousTag: latest.tag,
    nextTag: `v${latest.major}.${latest.minor}.${latest.patch + 1}`,
  };
}

/**
 * @param {string|string[]} output
 * @returns {string[]}
 */
export function parseChangedFiles(output) {
  const lines = Array.isArray(output) ? output : String(output ?? '').split(/\r?\n/u);
  return lines.map((line) => line.trim()).filter(Boolean);
}

/**
 * @param {string} reason
 * @returns {string}
 */
export function buildSoakExceptionLine(reason) {
  const collapsed = sanitizeSoakExceptionReason(reason);
  if (!collapsed) return '';
  const prefix = 'Sin canario del aula: ';
  return `${prefix}${collapsed}`.slice(0, SOAK_EXCEPTION_MAX_LENGTH);
}

function formatTelegramFileSection(label, files, maxFiles) {
  const shown = files.slice(0, maxFiles);
  const lines = [`${label}: ${files.length}`];
  for (const file of shown) lines.push(`- ${file}`);
  if (files.length > shown.length) {
    lines.push(`... y ${files.length - shown.length} más`);
  }
  return lines;
}

/**
 * @param {{
 *   tag: string,
 *   commit: string,
 *   previousTag: string,
 *   runUrl: string,
 *   openpathChanged: boolean,
 *   versionFiles?: string[],
 *   toolFiles?: string[],
 *   soakExceptionReason?: string,
 *   canaryLine?: string,
 *   maxFiles?: number,
 * }} input
 * @returns {string}
 */
export function buildPromotionReadyMessage({
  tag,
  commit,
  previousTag,
  runUrl,
  openpathChanged,
  versionFiles = [],
  toolFiles = [],
  soakExceptionReason = '',
  canaryLine = '',
  maxFiles = TELEGRAM_MAX_FILES,
}) {
  const versions = Array.isArray(versionFiles) ? versionFiles : [];
  const tools = Array.isArray(toolFiles) ? toolFiles : [];
  const limit = Math.max(0, Number(maxFiles));
  const lines = [
    PROMOTION_READY_TEXT,
    '',
    `Versión: ${tag}`,
    `Commit: ${commit}`,
    `Etiqueta anterior: ${previousTag}`,
    `Flujo: ${runUrl}`,
    `Cambia OpenPath: ${openpathChanged ? 'sí' : 'no'}`,
  ];
  const soakLine = canaryLine
    ? sanitizeSoakExceptionReason(canaryLine)
    : buildSoakExceptionLine(soakExceptionReason);
  if (soakLine) lines.push(soakLine);
  lines.push(
    ...formatTelegramFileSection('En la versión', versions, limit),
    ...formatTelegramFileSection('En las herramientas que la promueven', tools, limit)
  );
  return lines.join('\n');
}

function formatSummaryFileSection(title, files) {
  const lines = [`### ${title} (${files.length})`, ''];
  if (files.length === 0) {
    lines.push('Ninguno.');
  } else {
    for (const file of files) lines.push(`- \`${file}\``);
  }
  lines.push('');
  return lines;
}

/**
 * @param {{
 *   tag: string,
 *   commit: string,
 *   previousTag: string,
 *   runUrl: string,
 *   openpathChanged: boolean,
 *   versionFiles?: string[],
 *   toolFiles?: string[],
 *   soakExceptionReason?: string,
 *   canaryLine?: string,
 * }} input
 * @returns {string}
 */
export function buildPromotionReadySummary({
  tag,
  commit,
  previousTag,
  runUrl,
  openpathChanged,
  versionFiles = [],
  toolFiles = [],
  soakExceptionReason = '',
  canaryLine = '',
}) {
  const versions = Array.isArray(versionFiles) ? versionFiles : [];
  const tools = Array.isArray(toolFiles) ? toolFiles : [];
  const lines = [
    `## ${PROMOTION_READY_TEXT}`,
    '',
    '| Campo | Valor |',
    '| --- | --- |',
    `| Versión | \`${tag}\` |`,
    `| Commit | \`${commit}\` |`,
    `| Etiqueta anterior | \`${previousTag}\` |`,
    `| Flujo | ${runUrl} |`,
    `| Cambia OpenPath | ${openpathChanged ? 'sí' : 'no'} |`,
  ];
  const soakLine = canaryLine
    ? sanitizeSoakExceptionReason(canaryLine)
    : buildSoakExceptionLine(soakExceptionReason);
  if (soakLine) lines.push('', `<code>${escapeSummaryHtml(soakLine)}</code>`);
  lines.push(
    '',
    ...formatSummaryFileSection('En la versión', versions),
    ...formatSummaryFileSection('En las herramientas que la promueven', tools)
  );
  return lines.join('\n');
}
