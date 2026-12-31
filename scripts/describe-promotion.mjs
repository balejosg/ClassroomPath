#!/usr/bin/env node

/**
 * Independently resolves the RC commit and next tag, compares them with the
 * sanitized laboratory promotion state, writes the workflow summary, and sends
 * the Spanish approval request to Telegram.
 *
 * Invoked by: `.github/workflows/promote-current-staging-candidate.yml`.
 * Usage: node scripts/describe-promotion.mjs --rc-run-id <id>
 *        --state-file <state.json> --promoted-sha <github.sha> [--repo <owner/repo>]
 *        [--run-url <url>] [--message-file <path>] [--send-telegram]
 * Env: SOAK_EXCEPTION_REASON, GH_TOKEN/GITHUB_TOKEN, GITHUB_STEP_SUMMARY, GITHUB_OUTPUT,
 *      TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, optional TELEGRAM_API_BASE.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildCanaryLine,
  buildPromotionReadyMessage,
  buildPromotionReadySummary,
  parseChangedFiles,
  resolveNextPromotionTag,
  sanitizeSoakExceptionReason,
} from './lib/promotion-announcement.mjs';
import { writeGitHubOutputs } from './lib/github-actions.mjs';
import { FLEET_SOAK_RESULT_VALUES } from './lib/prepromotion-fleet-soak.mjs';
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

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function buildPromotionApprovalReplyMarkup({ runUrl, expectedRepo }) {
  const repo = String(expectedRepo ?? '').trim();
  if (!repo) return '';
  const candidate = String(runUrl ?? '');
  const expectedPattern = new RegExp(
    `^https://github\\.com/${escapeRegExp(repo)}/actions/runs/\\d+$`,
    'u'
  );
  if (!expectedPattern.test(candidate)) return '';
  return JSON.stringify({
    inline_keyboard: [[{ text: 'Revisar y aprobar', url: candidate }]],
  });
}

export async function sendTelegramNotice({ message, runUrl = '', repo = '', env, fetchImpl, log }) {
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

  const expectedRepo = String(repo || env.GITHUB_REPOSITORY || '').trim();
  const replyMarkup = buildPromotionApprovalReplyMarkup({ runUrl, expectedRepo });
  if (!replyMarkup) {
    log('Telegram notice sent without approval button: run URL is not valid for this repository');
  }

  const sendMessage = async (markup) => {
    const body = new URLSearchParams({ chat_id: chatId, text: message });
    if (markup) body.set('reply_markup', markup);
    return fetchImpl(`${apiBase.replace(/\/+$/u, '')}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
  };

  try {
    let response = await sendMessage(replyMarkup);
    if (replyMarkup && response.status === 400) {
      log('Telegram promotion approval button rejected (HTTP 400); retrying without button');
      response = await sendMessage('');
    }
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

function defaultRunCandidateChecks({ rcRunId, repo, env, resultFile }) {
  const childEnv = {
    ...process.env,
    ...env,
    GITHUB_REPOSITORY: repo,
    FLEET_SOAK_RESULT_FILE: resultFile,
  };
  if (!childEnv.CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON && childEnv.SOAK_EXCEPTION_REASON) {
    childEnv.CLASSROOMPATH_FLEET_SOAK_OVERRIDE_REASON = childEnv.SOAK_EXCEPTION_REASON;
  }
  const result = spawnSync(
    'bash',
    ['scripts/promote-current-staging-candidate.sh', '--rc-run-id', rcRunId, '--dry-run'],
    {
      encoding: 'utf8',
      env: childEnv,
    }
  );
  return {
    status: result.status ?? 1,
    stdout: String(result.stdout ?? ''),
    stderr: String(result.stderr ?? ''),
  };
}

function resolveCanaryLineFromCheck({ checkResult, resultFile, openpathSha, soakExceptionReason }) {
  if (checkResult?.status !== 0) {
    const detail = sanitizeSoakExceptionReason(
      checkResult?.stderr || checkResult?.stdout || ''
    ).slice(0, 300);
    throw new Error(
      `Classroom canary and tag preflight failed (exit ${String(checkResult?.status)})${detail ? `: ${detail}` : ''}`
    );
  }

  let rawResult;
  try {
    rawResult = readFileSync(resultFile, 'utf8');
  } catch {
    throw new Error('Classroom canary check did not write its result file');
  }
  let parsed;
  try {
    parsed = JSON.parse(rawResult);
  } catch {
    throw new Error('Classroom canary result file is invalid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Classroom canary result file is invalid');
  }
  const result = String(parsed.result ?? '');
  if (!FLEET_SOAK_RESULT_VALUES.includes(result)) {
    throw new Error('Classroom canary result is unknown');
  }
  const resultOpenpathSha = String(parsed.openpathSha ?? '');
  if (!/^[0-9a-f]{40}$/u.test(resultOpenpathSha) || resultOpenpathSha !== openpathSha) {
    throw new Error('Classroom canary result OpenPath commit does not match the release candidate');
  }
  if (result === 'blocked') {
    throw new Error('Classroom canary is not approved; refusing to request approval');
  }
  if (result === 'overridden') {
    const reason = sanitizeSoakExceptionReason(soakExceptionReason);
    if (!reason) {
      throw new Error(
        'Classroom canary override is missing a reason; refusing to request approval'
      );
    }
    return buildCanaryLine({ outcome: 'overridden', reason });
  }
  return buildCanaryLine({ outcome: result });
}

function assertNoRemoteTagForCandidate(remoteTagsOutput, candidateSha) {
  for (const line of String(remoteTagsOutput ?? '').split(/\r?\n/u)) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (!sha || !ref || sha !== candidateSha || !ref.startsWith('refs/tags/')) continue;
    const tagName = ref.slice('refs/tags/'.length).replace(/\^\{\}$/u, '');
    if (!tagName.startsWith('v')) continue;
    throw new Error(
      `Remote tag ${tagName} already points at the release candidate commit ${candidateSha}; refusing to request approval`
    );
  }
}

function readRequiredOpenpathSha(runGit, ref, label) {
  let raw;
  try {
    raw = String(runGit(['rev-parse', `${ref}:upstream/openpath`])).trim();
  } catch {
    throw new Error(`Unable to read the OpenPath commit from ${label} ${ref}`);
  }
  if (!/^[0-9a-f]{40}$/u.test(raw)) {
    throw new Error(`Unable to read the OpenPath commit from ${label} ${ref}`);
  }
  return raw;
}

export async function describePromotion({
  rcRunId = '',
  repo = '',
  stateFile = '',
  promotedSha = '',
  runUrl = '',
  soakExceptionReason = '',
  messageFile = '',
  sendTelegram = false,
  env = process.env,
  viewRun = ({ repo: targetRepo, runId }) => viewGitHubWorkflowRun({ repo: targetRepo, runId }),
  runGit = (args) => execFileSync('git', args, { encoding: 'utf8' }),
  runCandidateChecks = defaultRunCandidateChecks,
  fetchImpl = fetch,
  summaryPath = env.GITHUB_STEP_SUMMARY ?? '',
  outputPath = env.GITHUB_OUTPUT ?? '',
  log = console.log,
} = {}) {
  const normalizedRcRunId = String(rcRunId ?? '');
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
  const targetRepo = String(repo || env.GITHUB_REPOSITORY || DEFAULT_REPO).trim();

  const run = viewRun({ repo: targetRepo, runId: normalizedRcRunId });
  assertSuccessfulReleaseCandidateRun(run, normalizedRcRunId);
  const candidateSha = String(run?.headSha ?? run?.head_sha ?? '').trim();
  if (!/^[0-9a-f]{40}$/u.test(candidateSha)) {
    throw new Error('The release candidate run has no full head commit SHA');
  }

  const remoteTagsOutput = runGit(['ls-remote', '--tags', 'origin', 'v*']);
  assertNoRemoteTagForCandidate(remoteTagsOutput, candidateSha);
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

  const previousOpenpathSha = readRequiredOpenpathSha(runGit, previousTag, 'the previous tag');
  const candidateOpenpathSha = readRequiredOpenpathSha(
    runGit,
    candidateSha,
    'the release candidate'
  );
  const openpathChanged = previousOpenpathSha !== candidateOpenpathSha;

  const checkRoot = mkdtempSync(join(tmpdir(), 'classroompath-describe-promotion-'));
  let canaryLine;
  try {
    const resultFile = join(checkRoot, 'fleet-soak-result.json');
    const checkResult = await runCandidateChecks({
      rcRunId: normalizedRcRunId,
      repo: targetRepo,
      env,
      resultFile,
    });
    canaryLine = resolveCanaryLineFromCheck({
      checkResult,
      resultFile,
      openpathSha: candidateOpenpathSha,
      soakExceptionReason,
    });
  } finally {
    rmSync(checkRoot, { recursive: true, force: true });
  }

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
    canaryLine,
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
    canaryLine,
  });

  if (summaryPath) {
    appendFileSync(summaryPath, summary, 'utf8');
  }
  if (messageFile) {
    writeFileSync(messageFile, `${message}\n`, 'utf8');
  }
  if (outputPath) {
    writeGitHubOutputs(outputPath, {
      tag: nextTag,
      sha: candidateSha,
      previous_tag: previousTag,
      openpath_changed: openpathChanged ? 'true' : 'false',
      version_file_count: versionFiles.length,
      tool_file_count: toolFiles.length,
    });
  }

  log(message);

  /** @type {{ sent: boolean, error: string | null }} */
  let telegram = { sent: false, error: null };
  if (sendTelegram) {
    telegram = await sendTelegramNotice({
      message,
      runUrl,
      repo: targetRepo,
      env,
      fetchImpl,
      log,
    });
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
    canaryLine,
    telegram,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(
      'Usage: node scripts/describe-promotion.mjs --rc-run-id <id> --state-file <state.json> --promoted-sha <sha> [--repo <owner/repo>] [--run-url <url>] [--message-file <path>] [--send-telegram]'
    );
    console.log(
      '       node scripts/describe-promotion.mjs --send-message-file <path> [--run-url <url>] [--repo <owner/repo>]'
    );
    return;
  }
  if (options.sendMessageFile) {
    const message = readFileSync(options.sendMessageFile, 'utf8').trimEnd();
    const runUrl =
      options.runUrl ||
      process.env.RUN_URL ||
      (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
        ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
        : '');
    const repo = options.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
    await sendTelegramNotice({
      message,
      runUrl,
      repo,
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
    soakExceptionReason: process.env.SOAK_EXCEPTION_REASON || '',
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
