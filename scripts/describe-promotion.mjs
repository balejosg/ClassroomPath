#!/usr/bin/env node

/**
 * Independently resolves the RC commit and next tag, compares them with the
 * sanitized laboratory promotion state, writes the workflow summary, and sends
 * the Spanish approval request to Telegram.
 *
 * Invoked by: `.github/workflows/promote-current-staging-candidate.yml`.
 * Usage: node scripts/describe-promotion.mjs --rc-run-id <id>
 *        --state-file <state.json> --promoted-sha <github.sha> [--repo <owner/repo>]
 *        [--run-url <url>] [--soak-exception-reason <reason>] [--message-file <path>]
 *        [--send-telegram]
 * Env: GH_TOKEN/GITHUB_TOKEN, GITHUB_STEP_SUMMARY, GITHUB_OUTPUT,
 *      TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, optional TELEGRAM_API_BASE.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

import {
  buildPromotionReadyMessage,
  buildPromotionReadySummary,
  parseChangedFiles,
  resolveNextPromotionTag,
} from './lib/promotion-announcement.mjs';
import { viewGitHubWorkflowRun } from './lib/github-actions-artifacts.mjs';
import { assertSuccessfulReleaseCandidateRun } from './lib/release-candidate-resolution.mjs';
import {
  assertPromotionStateMatches,
  readSanitizedPromotionStateFile,
} from './lib/promotion-state.mjs';

const DEFAULT_REPO = 'balejosg/ClassroomPath';
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';

export {
  buildPromotionReadyMessage,
  buildPromotionReadySummary,
  parseChangedFiles,
  resolveNextPromotionTag,
} from './lib/promotion-announcement.mjs';

function parseArgs(argv) {
  const options = {
    rcRunId: '',
    repo: '',
    stateFile: '',
    promotedSha: '',
    runUrl: '',
    soakExceptionReason: '',
    messageFile: '',
    sendMessageFile: '',
    sendTelegram: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--send-telegram') {
      options.sendTelegram = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (
      ![
        '--rc-run-id',
        '--repo',
        '--state-file',
        '--promoted-sha',
        '--run-url',
        '--soak-exception-reason',
        '--message-file',
        '--send-message-file',
      ].includes(arg)
    ) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const value = argv[++index];
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${arg} requires a value`);
    }
    if (arg === '--rc-run-id') options.rcRunId = value;
    if (arg === '--repo') options.repo = value;
    if (arg === '--state-file') options.stateFile = value;
    if (arg === '--promoted-sha') options.promotedSha = value;
    if (arg === '--run-url') options.runUrl = value;
    if (arg === '--soak-exception-reason') options.soakExceptionReason = value;
    if (arg === '--message-file') options.messageFile = value;
    if (arg === '--send-message-file') options.sendMessageFile = value;
  }
  return options;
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

async function sendTelegramNotice({ message, env, fetchImpl, log }) {
  let token;
  let chatId;
  let apiBase;
  try {
    token = cleanTelegramSecret('TELEGRAM_BOT_TOKEN', env.TELEGRAM_BOT_TOKEN);
    chatId = cleanTelegramSecret('TELEGRAM_CHAT_ID', env.TELEGRAM_CHAT_ID);
    apiBase =
      cleanTelegramSecret('TELEGRAM_API_BASE', env.TELEGRAM_API_BASE) || DEFAULT_TELEGRAM_API_BASE;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    log(`Telegram notice skipped: ${reason}`);
    return { sent: false, error: reason };
  }

  if (!token || !chatId) {
    const missing = [!token ? 'TELEGRAM_BOT_TOKEN' : '', !chatId ? 'TELEGRAM_CHAT_ID' : ''].filter(
      Boolean
    );
    const reason = `missing ${missing.join(', ')}`;
    log(`Telegram notice skipped: ${reason}`);
    return { sent: false, error: reason };
  }

  try {
    const body = new URLSearchParams({ chat_id: chatId, text: message });
    const response = await fetchImpl(`${apiBase.replace(/\/+$/u, '')}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) {
      throw new Error(`Telegram sendMessage failed (HTTP ${response.status})`);
    }
    log('Promotion ready notice sent to Telegram');
    return { sent: true, error: null };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    const safeMessage = /^Telegram sendMessage failed \(HTTP \d+\)$/u.test(raw)
      ? raw
      : 'Telegram sendMessage failed (network error)';
    log(`Telegram notice failed (continuing): ${safeMessage}`);
    return { sent: false, error: safeMessage };
  }
}

export async function describePromotion({
  rcRunId = '',
  repo = DEFAULT_REPO,
  stateFile = '',
  promotedSha = '',
  runUrl = '',
  soakExceptionReason = '',
  messageFile = '',
  sendTelegram = false,
  env = process.env,
  viewRun = ({ repo: targetRepo, runId }) => viewGitHubWorkflowRun({ repo: targetRepo, runId }),
  runGit = (args) => execFileSync('git', args, { encoding: 'utf8' }),
  fetchImpl = fetch,
  summaryPath = env.GITHUB_STEP_SUMMARY ?? '',
  outputPath = env.GITHUB_OUTPUT ?? '',
  log = console.log,
} = {}) {
  const normalizedRcRunId = String(rcRunId ?? '').trim();
  if (!/^\d+$/u.test(normalizedRcRunId)) {
    throw new Error('--rc-run-id must be a numeric GitHub workflow run id');
  }
  const promotedCommit = String(promotedSha ?? '').trim();
  if (!/^[0-9a-f]{40}$/u.test(promotedCommit)) {
    throw new Error('--promoted-sha must be a full lowercase 40-character SHA');
  }
  if (!stateFile) {
    throw new Error('--state-file is required');
  }

  const run = viewRun({ repo, runId: normalizedRcRunId });
  assertSuccessfulReleaseCandidateRun(run, normalizedRcRunId);
  const candidateSha = String(run?.headSha ?? run?.head_sha ?? '').trim();
  if (!/^[0-9a-f]{40}$/u.test(candidateSha)) {
    throw new Error('The release candidate run has no full head commit SHA');
  }

  const remoteTagsOutput = runGit(['ls-remote', '--tags', '--refs', 'origin', 'v*']);
  const { previousTag, nextTag } = resolveNextPromotionTag(remoteTagsOutput);

  const labState = readSanitizedPromotionStateFile(stateFile);
  assertPromotionStateMatches({
    state: labState,
    expectedTag: nextTag,
    expectedSha: candidateSha,
    expectedRcRunId: normalizedRcRunId,
    label: 'Promotion state artifact',
  });

  try {
    runGit(['merge-base', '--is-ancestor', candidateSha, promotedCommit]);
  } catch {
    throw new Error(
      `RC commit ${candidateSha} is not an ancestor of the promoted workflow commit ${promotedCommit}`
    );
  }

  let previousOpenpathSha = '';
  let candidateOpenpathSha = '';
  try {
    previousOpenpathSha = String(runGit(['rev-parse', `${previousTag}:upstream/openpath`])).trim();
  } catch {
    previousOpenpathSha = '';
  }
  try {
    candidateOpenpathSha = String(
      runGit(['rev-parse', `${candidateSha}:upstream/openpath`])
    ).trim();
  } catch {
    candidateOpenpathSha = '';
  }
  const openpathChanged = previousOpenpathSha !== candidateOpenpathSha;

  const versionFiles = parseChangedFiles(
    runGit([
      'diff',
      '--name-only',
      previousTag,
      candidateSha,
      '--',
      '.github',
      'scripts',
      'docker',
      'config',
      'package.json',
      'package-lock.json',
    ])
  );
  const toolFiles = parseChangedFiles(
    runGit([
      'diff',
      '--name-only',
      candidateSha,
      promotedCommit,
      '--',
      '.github',
      'scripts',
      'docker',
      'config',
      'package.json',
      'package-lock.json',
    ])
  );

  const summary = buildPromotionReadySummary({
    tag: nextTag,
    commit: candidateSha,
    previousTag,
    runUrl,
    openpathChanged,
    versionFiles,
    toolFiles,
    soakExceptionReason,
  });
  const message = buildPromotionReadyMessage({
    tag: nextTag,
    commit: candidateSha,
    previousTag,
    runUrl,
    openpathChanged,
    versionFiles,
    toolFiles,
    soakExceptionReason,
  });

  if (summaryPath) {
    appendFileSync(summaryPath, summary, 'utf8');
  }
  if (messageFile) {
    writeFileSync(messageFile, `${message}\n`, 'utf8');
  }
  if (outputPath) {
    appendFileSync(
      outputPath,
      [
        `tag=${nextTag}`,
        `sha=${candidateSha}`,
        `previous_tag=${previousTag}`,
        `openpath_changed=${openpathChanged ? 'true' : 'false'}`,
        `version_file_count=${versionFiles.length}`,
        `tool_file_count=${toolFiles.length}`,
        '',
      ].join('\n'),
      'utf8'
    );
  }

  log(message);

  /** @type {{ sent: boolean, error: string | null }} */
  let telegram = { sent: false, error: null };
  if (sendTelegram) {
    telegram = await sendTelegramNotice({ message, env, fetchImpl, log });
  }

  return {
    status: 0,
    tag: nextTag,
    sha: candidateSha,
    previousTag,
    openpathChanged,
    versionFiles,
    toolFiles,
    message,
    summary,
    telegram,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      'Usage: node scripts/describe-promotion.mjs --rc-run-id <id> --state-file <state.json> --promoted-sha <sha> [--repo <owner/repo>] [--run-url <url>] [--soak-exception-reason <reason>] [--message-file <path>] [--send-telegram]'
    );
    console.log('       node scripts/describe-promotion.mjs --send-message-file <path>');
    return;
  }
  if (options.sendMessageFile) {
    const message = readFileSync(options.sendMessageFile, 'utf8').trimEnd();
    await sendTelegramNotice({
      message,
      env: process.env,
      fetchImpl: fetch,
      log: console.log,
    });
    return;
  }
  const repo = options.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
  const stateFile =
    options.stateFile || `${process.env.RUNNER_TEMP || ''}/lab-promotion-state/state.json`;
  const promotedSha = options.promotedSha || process.env.GITHUB_SHA || '';
  const runUrl =
    options.runUrl ||
    (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
      ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
      : '');
  await describePromotion({
    rcRunId: options.rcRunId,
    repo,
    stateFile,
    promotedSha,
    runUrl,
    soakExceptionReason: options.soakExceptionReason || process.env.SOAK_EXCEPTION_REASON || '',
    messageFile: options.messageFile,
    sendTelegram: options.sendTelegram,
  });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
