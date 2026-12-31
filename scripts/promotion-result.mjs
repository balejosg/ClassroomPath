#!/usr/bin/env node

/**
 * Decides the final promotion notice from job results, environment approval
 * records, and the real existence of the production tag on GitHub.
 *
 * Invoked by: `.github/workflows/promote-current-staging-candidate.yml` after-promotion.
 * Usage: node scripts/promotion-result.mjs --tag <vX.Y.Z>
 *        [--run-url <url>] [--repo <owner/repo>] [--send-telegram]
 * Env: RC_RUN_ID, GITHUB_RUN_ID, GH_TOKEN/GITHUB_TOKEN, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID,
 *      optional TELEGRAM_API_BASE, RESULT_GATES, RESULT_DESCRIBE, RESULT_TAG, RESULT_VERIFY.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_REPO = 'balejosg/ClassroomPath';
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';

function oneLine(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

function rcLabelFor(rcRunId) {
  const raw = typeof rcRunId === 'string' ? rcRunId : String(rcRunId ?? '');
  return /^\d+$/u.test(raw) ? `RC ${raw}` : 'RC no válida';
}

function tagSentence(tag, tagExists) {
  const name = oneLine(tag);
  if (!name) return 'No hay una etiqueta propuesta que comprobar.';
  if (!tagExists?.ok) {
    return `No se ha podido comprobar si la etiqueta ${name} existe.`;
  }
  return tagExists.exists ? `La etiqueta ${name} EXISTE.` : `La etiqueta ${name} no existe.`;
}

function approvalFailureSentence(approvals) {
  if (!approvals || approvals.ok !== false) return '';
  const detail = oneLine(approvals.error);
  return detail
    ? ` No se ha podido consultar la aprobación (${detail}).`
    : ' No se ha podido consultar la aprobación.';
}

/**
 * @param {{
 *   tag: string,
 *   rcRunId: string,
 *   runUrl: string,
 *   results: { gates?: string, describe?: string, tag?: string, verify?: string },
 *   approvals: { ok: boolean, records?: Array<{ state?: string }>, error?: string },
 *   tagExists: { ok: boolean, exists?: boolean, error?: string },
 * }} input
 */
export function decidePromotionOutcome({
  tag,
  rcRunId,
  runUrl,
  results = {},
  approvals,
  tagExists,
}) {
  const tagName = oneLine(tag);
  const rcLabel = rcLabelFor(rcRunId);
  const url = oneLine(runUrl);
  const gates = oneLine(results.gates);
  const describe = oneLine(results.describe);
  const tagResult = oneLine(results.tag);
  const verify = oneLine(results.verify);
  const rejected =
    approvals?.ok === true &&
    Array.isArray(approvals.records) &&
    approvals.records.some((record) => String(record?.state ?? '').toLowerCase() === 'rejected');
  const approvalNote = approvalFailureSentence(approvals);
  const existsSentence = tagSentence(tagName, tagExists);

  if (
    gates === 'success' &&
    describe === 'success' &&
    tagResult === 'success' &&
    verify === 'success'
  ) {
    return {
      kind: 'verified',
      message:
        `Promoción a producción terminada y comprobada: ${rcLabel}. ${existsSentence}${approvalNote} ${url}`.trim(),
    };
  }

  if (tagExists?.ok === true && tagExists.exists === true) {
    const deployState =
      verify === 'success' ? 'sin verificación completa' : `verify=${verify || 'missing'}`;
    return {
      kind: 'tag-exists-unverified',
      message:
        `La etiqueta ${tagName} EXISTE, pero el despliegue de producción no se ha completado o no se ha podido comprobar (${deployState}). ${rcLabel}. Revisar antes de repetir: ${url}${approvalNote}`.trim(),
    };
  }

  if (tagExists?.ok === true && tagExists.exists === false && tagResult === 'success') {
    return {
      kind: 'tag-exists-unverified',
      message:
        `El trabajo de etiqueta terminó, pero la etiqueta ${tagName} no aparece en GitHub. ${rcLabel}. Revisar el entorno de producción: ${url}${approvalNote}`.trim(),
    };
  }

  if (rejected) {
    return {
      kind: 'rejected',
      message: `Promoción rechazada: ${rcLabel}. ${existsSentence}${approvalNote} ${url}`.trim(),
    };
  }

  const cancelled =
    tagResult === 'cancelled' ||
    (tagResult === 'skipped' && gates === 'success' && describe === 'success');
  if (cancelled) {
    return {
      kind: 'cancelled',
      message: `Promoción cancelada: ${rcLabel}. ${existsSentence}${approvalNote} ${url}`.trim(),
    };
  }

  if (tagResult === 'success') {
    return {
      kind: 'tag-exists-unverified',
      message:
        `El trabajo de etiqueta terminó, pero no se ha podido confirmar el despliegue. ${rcLabel}. ${existsSentence}${approvalNote} Revisar antes de repetir: ${url}`.trim(),
    };
  }

  if (tagResult === 'failure' && tagExists?.ok !== true) {
    return {
      kind: 'tag-failed-unknown',
      message:
        `La promoción a producción ha fallado en el trabajo de la etiqueta y no se ha podido comprobar si la etiqueta ${tagName} existe: ${rcLabel} (gates=${gates || 'unknown'}, describe=${describe || 'unknown'}, tag=${tagResult}, verify=${verify || 'unknown'}).${approvalNote} Revisar antes de repetir: ${url}`.trim(),
    };
  }

  return {
    kind: 'failed-before-tag',
    message:
      `La promoción a producción ha fallado antes de crear la etiqueta: ${rcLabel} (gates=${gates || 'unknown'}, describe=${describe || 'unknown'}, tag=${tagResult || 'unknown'}, verify=${verify || 'unknown'}). ${existsSentence}${approvalNote} Revisar antes de repetir: ${url}`.trim(),
  };
}

function safeErrorMessage(error) {
  const text = oneLine(error instanceof Error ? error.message : String(error ?? ''));
  return text
    .replace(/\b(?:ghp|github_pat)_[A-Za-z0-9_]+/gu, '[redacted]')
    .replace(/https?:\/\/[^\s)]+/gu, '[url]')
    .slice(0, 160);
}

/**
 * @param {{ repo?: string, runId?: string, runGh?: (args: string[]) => Promise<{ stdout: string }> }} [options]
 */
export async function queryPromotionApprovals({
  repo = DEFAULT_REPO,
  runId = '',
  runGh = async (args) => execFileAsync('gh', args, { encoding: 'utf8' }),
} = {}) {
  try {
    const { stdout } = await runGh(['api', `repos/${repo}/actions/runs/${runId}/approvals`]);
    const parsed = JSON.parse(String(stdout ?? '[]'));
    const records = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.approvals)
        ? parsed.approvals
        : [];
    return { ok: true, records };
  } catch (error) {
    return { ok: false, error: safeErrorMessage(error) };
  }
}

/**
 * @param {{ repo?: string, tag?: string, runGh?: (args: string[]) => Promise<{ stdout: string }> }} [options]
 */
export async function queryTagExists({
  repo = DEFAULT_REPO,
  tag = '',
  runGh = async (args) => execFileAsync('gh', args, { encoding: 'utf8' }),
} = {}) {
  if (!String(tag ?? '').trim()) {
    return { ok: true, exists: false };
  }
  try {
    await runGh(['api', `repos/${repo}/git/ref/tags/${tag}`]);
    return { ok: true, exists: true };
  } catch (error) {
    const text = `${error?.stderr ?? ''} ${error?.message ?? ''}`;
    if (/HTTP 404|\b404\b|Not Found/iu.test(text)) {
      return { ok: true, exists: false };
    }
    return { ok: false, error: safeErrorMessage(error) };
  }
}

function cleanTelegramSecret(name, value) {
  const cleaned = String(value ?? '').trim();
  for (const char of cleaned) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 32 || code === 127) {
      throw new Error(`${name} contains control characters`);
    }
  }
  return cleaned;
}

async function sendTelegram({ message, env, fetchImpl = fetch, log = console.log }) {
  let token;
  let chatId;
  let apiBase;
  try {
    token = cleanTelegramSecret('TELEGRAM_BOT_TOKEN', env.TELEGRAM_BOT_TOKEN);
    chatId = cleanTelegramSecret('TELEGRAM_CHAT_ID', env.TELEGRAM_CHAT_ID);
    apiBase =
      cleanTelegramSecret('TELEGRAM_API_BASE', env.TELEGRAM_API_BASE) || DEFAULT_TELEGRAM_API_BASE;
  } catch (error) {
    log(
      `Telegram result notice skipped: ${error instanceof Error ? error.message : String(error)}`
    );
    return false;
  }
  if (!token || !chatId) {
    log('Telegram result notice skipped: missing credentials');
    return false;
  }
  try {
    const body = new URLSearchParams({ chat_id: chatId, text: message });
    const response = await fetchImpl(`${apiBase.replace(/\/+$/u, '')}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return true;
  } catch {
    log('Telegram result notice failed');
    return false;
  }
}

export async function runPromotionResult({
  argv = process.argv.slice(2),
  env = process.env,
  queryApprovals = queryPromotionApprovals,
  queryTag = queryTagExists,
  fetchImpl = fetch,
  log = console.log,
} = {}) {
  const options = {
    tag: '',
    rcRunId: env.RC_RUN_ID ?? '',
    runId: env.GITHUB_RUN_ID ?? '',
    repo: env.GITHUB_REPOSITORY ?? DEFAULT_REPO,
    runUrl: '',
    sendTelegram: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--send-telegram') {
      options.sendTelegram = true;
      continue;
    }
    const value = argv[++index];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${arg} requires a value`);
    }
    if (arg === '--tag') options.tag = value;
    else if (arg === '--run-id') options.runId = value;
    else if (arg === '--repo') options.repo = value;
    else if (arg === '--run-url') options.runUrl = value;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const runUrl =
    options.runUrl ||
    (env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID
      ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
      : '');

  const [approvals, tagExists] = await Promise.all([
    queryApprovals({ repo: options.repo, runId: options.runId }),
    queryTag({ repo: options.repo, tag: options.tag }),
  ]);
  const outcome = decidePromotionOutcome({
    tag: options.tag,
    rcRunId: options.rcRunId,
    runUrl,
    results: {
      gates: env.RESULT_GATES,
      describe: env.RESULT_DESCRIBE,
      tag: env.RESULT_TAG,
      verify: env.RESULT_VERIFY,
    },
    approvals,
    tagExists,
  });
  log(outcome.message);
  if (options.sendTelegram) {
    await sendTelegram({ message: outcome.message, env, fetchImpl, log });
  }
  return outcome;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  runPromotionResult().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
