/**
 * Resolves and evaluates OpenPath CI required checks (job names, APT check, WEDU captive-portal check) against GitHub Checks API.
 *
 * Invoked by: Imported by `scripts/openpath-required-checks.mjs`; tested by `openpath-required-checks.test.ts`.
 * Usage: (library module, not invoked directly)
 * Env: GITHUB_TOKEN.
 */
export const OPENPATH_CI_JOB_NAMES = [
  'Detect Relevant Changes',
  'Linux Agent Tests (BATS)',
  'Windows Agent Tests (Pester)',
  'Windows Agent Tests (Pester, hosted)',
  'Delivery Contracts (Node)',
];

export const OPENPATH_BASE_REQUIRED_CHECKS = ['CI Success'];

export const OPENPATH_PRERELEASE_APT_REQUIRED_CHECK =
  'Publish Prerelease to APT Repository / Publish to APT Repository (unstable)';

// OpenPath publishes this check only after its APT publish succeeded or, when the
// Linux inputs are unchanged, after re-verifying the inherited .deb by hash. In
// the second case the APT publish job is skipped and its check never exists.
export const OPENPATH_PROMOTION_CONTRACT_CHECK =
  'Publish Promotion Contract v2 / Verify and publish exact-SHA promotion contract';

export const OPENPATH_WEDU_CAPTIVE_PORTAL_REQUIRED_CHECK = 'WEDU captive portal lab';

export const OPENPATH_HIGH_RISK_REQUIRED_CHECKS = [
  {
    check: 'E2E Summary',
    patterns: [
      /^windows\//,
      /^linux\//,
      /^rust\//,
      /^firefox-extension\//,
      /^tests\/e2e\//,
      /^tests\/selenium\//,
      /^api\/.*\/token-delivery[^/]*$/,
      /^api\/.*token-delivery[^/]*$/,
      /^\.github\/workflows\/(?:ci|e2e|installer|prerelease-deb|release-extension|release-scripts).*\.ya?ml$/,
    ],
  },
  {
    check: 'Installer Contracts Success',
    patterns: [
      /^windows\//,
      /^linux\//,
      /^rust\//,
      /^firefox-extension\//,
      /^api\/.*\/token-delivery[^/]*$/,
      /^api\/.*token-delivery[^/]*$/,
      /^\.github\/workflows\/(?:ci|e2e|installer|prerelease-deb|release-extension|release-scripts).*\.ya?ml$/,
    ],
  },
  {
    check: OPENPATH_PRERELEASE_APT_REQUIRED_CHECK,
    patterns: [
      /^package(?:-lock)?\.json$/,
      /^VERSION$/,
      /^\.github\/workflows\/release.*\.ya?ml$/,
      /^scripts\/.*(?:build|release|installer).*$/,
    ],
  },
  {
    check: OPENPATH_WEDU_CAPTIVE_PORTAL_REQUIRED_CHECK,
    patterns: [
      /^rust\/crates\/openpath-dns-forwarder\//,
      /^rust\/crates\/openpathd\//,
      /^windows\/lib\/DNS\.psm1$/,
      /^windows\/lib\/internal\/AgentService\.Build\.ps1$/,
      /^windows\/lib\/internal\/DNS\.AgentService\.ps1$/,
      /^windows\/lib\/CaptivePortal\.psm1$/,
      /^windows\/scripts\/Recover-CaptivePortal\.ps1$/,
      /^windows\/lib\/internal\/NativeHost\.Actions\.ps1$/,
      /^windows\/lib\/internal\/TaskRunner\.ps1$/,
      /^windows\/lib\/internal\/Watchdog\.Runtime\.ps1$/,
      /^firefox-extension\/src\/lib\/captive-portal-recovery-controller\.ts$/,
      /^firefox-extension\/src\/lib\/blocked-screen-navigation-controller\.ts$/,
      /^firefox-extension\/src\/lib\/native-messaging-client\.ts$/,
      /^firefox-extension\/src\/lib\/background-listeners\.ts$/,
      /^firefox-extension\/tests\/background-runtime\.test\.ts$/,
      /^tests\/e2e\/ci\/run-windows-captive-portal-(?:navigation|wedu-lab)\.ps1$/,
      /^tests\/e2e\/ci\/windows-direct-runtime-staging\.ps1$/,
      /^scripts\/run-windows-runner-direct\.mjs$/,
      /^scripts\/run-wedu-captive-portal-lab-ci\.sh$/,
      /^scripts\/wedu-captive-portal-gateway-healthcheck\.sh$/,
      /^scripts\/run-wedu-captive-portal-gateway-client-smoke\.sh$/,
      /^scripts\/assert-wedu-captive-portal-result\.mjs$/,
      /^scripts\/lib\/windows-direct-diagnostic-modes\.mjs$/,
      /^scripts\/lib\/wedu-captive-portal-lab-controller\.sh$/,
      /^\.github\/workflows\/wedu-captive-portal-lab\.ya?ml$/,
    ],
  },
];

function uniqueValues(values) {
  return [...new Set(values)];
}

export function evaluateOpenPathChangedFilesRisk(changedFiles) {
  const matchedFiles = [];
  const matchedChecks = new Set();

  for (const changedFile of changedFiles) {
    const fileChecks = OPENPATH_HIGH_RISK_REQUIRED_CHECKS.filter((rule) =>
      rule.patterns.some((pattern) => pattern.test(changedFile))
    );

    if (fileChecks.length === 0) {
      continue;
    }

    matchedFiles.push(changedFile);
    for (const rule of fileChecks) {
      matchedChecks.add(rule.check);
    }
  }

  return {
    highRisk: matchedChecks.size > 0,
    matchedFiles,
    matchedChecks: [...matchedChecks],
  };
}

export function resolveOpenPathRequiredChecks({ explicitRequiredChecks, changedFiles = [] } = {}) {
  const risk = evaluateOpenPathChangedFilesRisk(changedFiles);

  if (explicitRequiredChecks && explicitRequiredChecks.length > 0) {
    return {
      requiredChecks: uniqueValues(explicitRequiredChecks),
      highRisk: risk.highRisk,
      matchedFiles: risk.matchedFiles,
    };
  }

  return {
    requiredChecks: uniqueValues([...OPENPATH_BASE_REQUIRED_CHECKS, ...risk.matchedChecks]),
    highRisk: risk.highRisk,
    matchedFiles: risk.matchedFiles,
  };
}

export function parseTimestamp(value) {
  if (!value) {
    return 0;
  }

  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp) ? 0 : timestamp;
}

export function selectLatestCheckRuns(checkRuns) {
  const latestByName = new Map();

  for (const checkRun of checkRuns) {
    const previous = latestByName.get(checkRun.name);

    if (!previous) {
      latestByName.set(checkRun.name, checkRun);
      continue;
    }

    const previousTime = parseTimestamp(previous.completed_at ?? previous.started_at);
    const nextTime = parseTimestamp(checkRun.completed_at ?? checkRun.started_at);

    if (nextTime >= previousTime) {
      latestByName.set(checkRun.name, checkRun);
    }
  }

  const contractRun = latestByName.get(OPENPATH_PROMOTION_CONTRACT_CHECK);
  if (contractRun && !latestByName.has(OPENPATH_PRERELEASE_APT_REQUIRED_CHECK)) {
    latestByName.set(OPENPATH_PRERELEASE_APT_REQUIRED_CHECK, contractRun);
  }

  return latestByName;
}

export function parseRunIdFromUrl(value) {
  if (!value) {
    return null;
  }

  const match = value.match(/\/actions\/runs\/(\d+)(?:\/|$)/);
  return match ? match[1] : null;
}

function formatRequiredCheckStatus({ checkName, checkRun, evaluation }) {
  const missingChecks = evaluation?.missing ?? [];

  if (!checkRun) {
    return missingChecks.includes(checkName) ? 'missing' : 'success';
  }

  if (checkRun.status === 'completed') {
    return checkRun.conclusion ?? 'unknown';
  }

  return 'pending';
}

function formatRunSuffix(checkRun) {
  const runId = parseRunIdFromUrl(checkRun?.details_url ?? checkRun?.html_url ?? '');
  return runId ? ` (run ${runId})` : '';
}

function formatRunHint({ repo, checkRun }) {
  const runId = parseRunIdFromUrl(checkRun?.details_url ?? checkRun?.html_url ?? '');
  return runId ? `  gh run view ${runId} --repo ${repo}` : '';
}

export function formatOpenPathRequiredChecksReport({
  repo,
  sha,
  requiredChecks,
  checkRuns,
  evaluation,
  requiredCheckResolution,
} = {}) {
  const latestByName = selectLatestCheckRuns(checkRuns ?? []);
  const lines = [
    `OpenPath required checks for ${repo}@${String(sha ?? '').slice(0, 8)}`,
    'Required checks:',
  ];
  const runHints = [];
  const missingHints = [];

  for (const checkName of requiredChecks ?? []) {
    const checkRun = latestByName.get(checkName);
    const status = formatRequiredCheckStatus({ checkName, checkRun, evaluation });
    lines.push(`  - ${checkName}: ${status}${formatRunSuffix(checkRun)}`);

    if (status !== 'success') {
      const runHint = formatRunHint({ repo, checkRun });
      if (runHint) {
        runHints.push(runHint);
      } else {
        missingHints.push(`  ${checkName}`);
      }
    }
  }

  const matchedFiles = requiredCheckResolution?.matchedFiles ?? [];
  if (matchedFiles.length > 0) {
    lines.push('', `Risk basis: ${matchedFiles.join(', ')}`);
  }

  if (runHints.length > 0 || missingHints.length > 0) {
    lines.push('', 'Next action:');
    if (missingHints.length > 0) {
      lines.push(
        '  Missing checks have no run yet. Wait for OpenPath workflows or dispatch the required workflow.'
      );
      lines.push(...missingHints);
    }
    if (runHints.length > 0) {
      lines.push('  Wait for pending checks, or inspect:');
      lines.push(...runHints);
    }
  }

  return lines.join('\n');
}

export function selectLatestWorkflowJobsByName(workflowJobs) {
  const latestByName = new Map();

  for (const workflowJob of workflowJobs) {
    const previous = latestByName.get(workflowJob.name);

    if (!previous) {
      latestByName.set(workflowJob.name, workflowJob);
      continue;
    }

    const previousTime = parseTimestamp(previous.completed_at ?? previous.started_at);
    const nextTime = parseTimestamp(workflowJob.completed_at ?? workflowJob.started_at);

    if (nextTime >= previousTime) {
      latestByName.set(workflowJob.name, workflowJob);
    }
  }

  return latestByName;
}

export function workflowJobSucceeded(workflowJob) {
  if (!workflowJob) {
    return false;
  }

  const steps = workflowJob.steps ?? [];
  const completeJobStep = steps.find((step) => step.name === 'Complete job');
  const allStepsSucceeded =
    steps.length > 0 &&
    completeJobStep &&
    completeJobStep.status === 'completed' &&
    completeJobStep.conclusion === 'success' &&
    steps.every((step) => step.status === 'completed' && step.conclusion === 'success');

  if (allStepsSucceeded) {
    return true;
  }

  if (workflowJob.status === 'completed') {
    return workflowJob.conclusion === 'success' || workflowJob.conclusion === 'skipped';
  }

  if (workflowJob.status !== 'in_progress' || workflowJob.conclusion) {
    return false;
  }

  return false;
}

export function ciWorkflowSatisfiedByJobs(workflowJobs) {
  const latestByName = selectLatestWorkflowJobsByName(workflowJobs);

  return OPENPATH_CI_JOB_NAMES.every((jobName) => workflowJobSucceeded(latestByName.get(jobName)));
}

export function evaluateRequiredChecks({ checkRuns, requiredChecks, workflowJobs = [] }) {
  const latestByName = selectLatestCheckRuns(checkRuns);
  const missing = [];
  const failing = [];
  const recoveredChecks = new Set();

  if (requiredChecks.includes('CI Success') && ciWorkflowSatisfiedByJobs(workflowJobs)) {
    recoveredChecks.add('CI Success');
  }

  for (const checkName of requiredChecks) {
    if (recoveredChecks.has(checkName)) {
      continue;
    }

    const checkRun = latestByName.get(checkName);

    if (!checkRun) {
      missing.push(checkName);
      continue;
    }

    if (checkRun.status !== 'completed' || checkRun.conclusion !== 'success') {
      failing.push({
        name: checkRun.name,
        status: checkRun.status ?? 'unknown',
        conclusion: checkRun.conclusion ?? 'unknown',
      });
    }
  }

  return {
    ok: missing.length === 0 && failing.length === 0,
    missing,
    failing,
  };
}

export function classifyRequiredCheckWaitState({ checkRuns, requiredChecks, workflowJobs = [] }) {
  const evaluation = evaluateRequiredChecks({ checkRuns, requiredChecks, workflowJobs });

  if (evaluation.ok) {
    return {
      kind: 'passed',
      pending: [],
      terminalFailures: [],
      evaluation,
    };
  }

  const latestByName = selectLatestCheckRuns(checkRuns);
  const terminalFailures = [];
  const pending = [];

  for (const checkName of requiredChecks) {
    const checkRun = latestByName.get(checkName);

    if (!checkRun) {
      pending.push(checkName);
      continue;
    }

    if (checkRun.status === 'completed' && checkRun.conclusion !== 'success') {
      terminalFailures.push({
        name: checkName,
        status: checkRun.status ?? 'unknown',
        conclusion: checkRun.conclusion ?? 'unknown',
      });
      continue;
    }

    if (checkRun.status !== 'completed') {
      pending.push(checkName);
    }
  }

  return {
    kind: terminalFailures.length > 0 ? 'terminal_failure' : 'pending',
    pending,
    terminalFailures,
    evaluation,
  };
}
