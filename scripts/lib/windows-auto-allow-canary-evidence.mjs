/**
 * Builds and serializes Windows auto-allow canary evidence records from raw probe observations.
 *
 * Invoked by: Imported by `windows-ajax-auto-allow-runtime.mjs`; tested by `runner-diagnostic-execution.test.ts`.
 * Usage: (library module, not invoked directly)
 */
import {
  buildAutoAllowArtifactFailureSummary,
  buildAutoAllowDiagnosticPhase,
  buildAutoAllowEvidenceModel,
  classifyAutoAllowFailureBoundary,
  enrichProbeEvidenceWithRemoteDiagnostics,
  hasCandidateEvidence,
  hasLocalWhitelistEvidence,
  hasNoAutomaticRuleCreationEvidence,
  hasProbeTrafficEvidence,
  hasRemoteRuleEvidence,
} from './auto-allow-boundary-evidence.mjs';

export const WINDOWS_AUTO_ALLOW_ORIGIN_HOST = 'ajax-auto-allow-origin.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_TARGET_HOST = 'ajax-auto-allow-target.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_XHR_HOST = 'ajax-auto-allow-xhr.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_ASSET_HOST = 'ajax-auto-allow-asset.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_SCRIPT_HOST = 'ajax-auto-allow-script.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_STYLESHEET_HOST = 'ajax-auto-allow-stylesheet.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_FONT_HOST = 'ajax-auto-allow-font.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_STYLESHEET_FONT_HOST =
  'ajax-auto-allow-stylesheet-font.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_FETCH_HOST = 'ajax-observe-fetch.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_XHR_HOST = 'ajax-observe-xhr.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_IMAGE_HOST = 'ajax-observe-image.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_SCRIPT_HOST = 'ajax-observe-script.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_STYLESHEET_HOST =
  'ajax-observe-stylesheet.127.0.0.1.sslip.io';
export const WINDOWS_AUTO_ALLOW_OBSERVED_FONT_HOST = 'ajax-observe-font.127.0.0.1.sslip.io';
export const WINDOWS_EXTERNAL_NAVIGATION_ALLOWLIST_HOST = 'example.com';
export const WINDOWS_EXTERNAL_NAVIGATION_ALLOWLIST_URL = `https://${WINDOWS_EXTERNAL_NAVIGATION_ALLOWLIST_HOST}/`;
export const WINDOWS_EXTERNAL_NAVIGATION_ALLOWLIST_HOSTS = Object.freeze([
  WINDOWS_EXTERNAL_NAVIGATION_ALLOWLIST_HOST,
]);

export const REDDIT_AUTO_ALLOW_DIAGNOSTIC_HOSTS = Object.freeze([
  'emoji.redditmedia.com',
  'external-preview.redd.it',
  'i.redd.it',
  'styles.redditmedia.com',
  'www.redditstatic.com',
]);

export const REDDIT_AUTO_ALLOW_DIAGNOSTIC_PROBES = Object.freeze([
  {
    id: 'reddit-emoji-image',
    kind: 'image',
    host: 'emoji.redditmedia.com',
    url: 'https://emoji.redditmedia.com/favicon.ico',
  },
  {
    id: 'reddit-external-preview-image',
    kind: 'image',
    host: 'external-preview.redd.it',
    url: 'https://external-preview.redd.it/reddit-preview-diagnostic.png',
  },
  {
    id: 'reddit-i-image',
    kind: 'image',
    host: 'i.redd.it',
    url: 'https://i.redd.it/reddit-image-diagnostic.png',
  },
  {
    id: 'reddit-stylesheet',
    kind: 'stylesheet',
    host: 'styles.redditmedia.com',
    url: 'https://styles.redditmedia.com/reddit-style-diagnostic.css',
  },
  {
    id: 'reddit-static-script',
    kind: 'script',
    host: 'www.redditstatic.com',
    url: 'https://www.redditstatic.com/reddit-static-diagnostic.js',
  },
]);

export const WINDOWS_AUTO_ALLOW_PROBES = Object.freeze([
  {
    id: 'ajax-fetch',
    kind: 'fetch',
    host: WINDOWS_AUTO_ALLOW_TARGET_HOST,
    path: '/data.json',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_TARGET_HOST,
    failureMessage: 'Explicit AJAX target was not written to whitelist',
  },
  {
    id: 'xhr-subresource',
    kind: 'xhr',
    host: WINDOWS_AUTO_ALLOW_XHR_HOST,
    path: '/xhr.json',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_XHR_HOST,
    failureMessage: 'Explicit XHR target was not written to whitelist',
  },
  {
    id: 'image-subresource',
    kind: 'image',
    host: WINDOWS_AUTO_ALLOW_ASSET_HOST,
    path: '/pixel.png',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_ASSET_HOST,
    failureMessage: 'Explicit image target was not written to whitelist',
  },
  {
    id: 'script-subresource',
    kind: 'script',
    host: WINDOWS_AUTO_ALLOW_SCRIPT_HOST,
    path: '/asset.js',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_SCRIPT_HOST,
    failureMessage: 'Explicit script target was not written to whitelist',
  },
  {
    id: 'stylesheet-subresource',
    kind: 'stylesheet',
    host: WINDOWS_AUTO_ALLOW_STYLESHEET_HOST,
    path: '/style.css',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_STYLESHEET_HOST,
    failureMessage: 'Explicit stylesheet target was not written to whitelist',
  },
  {
    id: 'font-subresource',
    kind: 'font',
    host: WINDOWS_AUTO_ALLOW_FONT_HOST,
    path: '/font.woff2',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_FONT_HOST,
    failureMessage: 'Explicit font target was not written to whitelist',
  },
  {
    id: 'stylesheet-font-subresource',
    kind: 'stylesheet-font',
    host: WINDOWS_AUTO_ALLOW_STYLESHEET_FONT_HOST,
    path: '/font-from-stylesheet.woff2',
    stylesheetHost: WINDOWS_AUTO_ALLOW_STYLESHEET_HOST,
    stylesheetPath: '/font-chain.css',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_STYLESHEET_FONT_HOST,
    expectsPageResourceCandidate: false,
    failureMessage: 'Explicit stylesheet-discovered font target was not written to whitelist',
  },
]);

export const WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES = Object.freeze([
  {
    id: 'observed-fetch',
    kind: 'fetch',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_FETCH_HOST,
    path: '/data.json',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_FETCH_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed fetch probe did not reach canary server',
  },
  {
    id: 'observed-xhr',
    kind: 'xhr',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_XHR_HOST,
    path: '/xhr.json',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_XHR_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed XHR probe did not reach canary server',
  },
  {
    id: 'observed-image',
    kind: 'image',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_IMAGE_HOST,
    path: '/pixel.png',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_IMAGE_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed image probe did not reach canary server',
  },
  {
    id: 'observed-script',
    kind: 'script',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_SCRIPT_HOST,
    path: '/asset.js',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_SCRIPT_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed script probe did not reach canary server',
  },
  {
    id: 'observed-stylesheet',
    kind: 'stylesheet',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_STYLESHEET_HOST,
    path: '/style.css',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_STYLESHEET_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed stylesheet probe did not reach canary server',
  },
  {
    id: 'observed-font',
    kind: 'font',
    host: WINDOWS_AUTO_ALLOW_OBSERVED_FONT_HOST,
    path: '/font.woff2',
    expectedWhitelistHost: WINDOWS_AUTO_ALLOW_OBSERVED_FONT_HOST,
    automaticRuleCreationExpected: false,
    requiresTraffic: true,
    failureMessage: 'Observed font probe did not reach canary server',
  },
]);

export const WINDOWS_AUTO_ALLOW_ALL_PROBES = Object.freeze([
  ...WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES,
  ...WINDOWS_AUTO_ALLOW_PROBES,
]);

export const WINDOWS_AUTO_ALLOW_DIAGNOSTIC_PHASE_IDS = Object.freeze([
  'firefox-extension-ready',
  'origin-page-load',
  'page-observer',
  'page-resource-candidates',
  'observed-probe-traffic',
  'no-automatic-rule-creation',
  'explicit-whitelist-apply',
  'explicit-probe-traffic',
  'blocked-page-unblock-request',
  'external-allowlisted-navigation',
  'artifact-written',
]);

export const WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES = Object.freeze({
  'firefox-extension-ready': {
    label: 'Firefox extension ready',
    message: 'Firefox did not report the OpenPath extension as ready before the canary page ran.',
    recommendedNextAction:
      'Inspect Firefox enterprise policy, profile extension registry, XPI delivery, and warmup logs.',
  },
  'blocked-page-unblock-request': {
    label: 'Blocked-page unblock request',
    message:
      'Firefox blocked-page request form did not submit cleanly from a real user click path.',
    recommendedNextAction:
      'Inspect blocked-page permissions.request user activation, request configuration, and background request submission evidence.',
  },
  'origin-page-load': {
    label: 'Origin page load',
    message: 'The allowed origin page did not reach the local canary server.',
    recommendedNextAction:
      'Inspect Firefox launch/navigation, local DNS for the origin host, and local server reachability.',
  },
  'page-observer': {
    label: 'Page observer',
    message:
      'Neither Firefox page-resource observer installation nor observed probe traffic was confirmed for the origin page.',
    recommendedNextAction:
      'Inspect extension content-script injection, page observer registration, webRequest observation, and local canary server hit evidence.',
  },
  'page-resource-candidates': {
    label: 'Page resource candidates',
    message:
      'The page did not emit resource-candidate events and the local canary server did not see every observed probe.',
    recommendedNextAction:
      'Inspect extension page-resource detection, candidate matching, webRequest observation, and browser console evidence.',
  },
  'observed-probe-traffic': {
    label: 'Observed probe traffic',
    message:
      'Controlled observed page-resource probes did not reach the canary server, even if candidate telemetry was present.',
    recommendedNextAction:
      'Inspect the browser page-resource load path, canary host routing, and local server hit evidence before treating candidate events as success.',
  },
  'no-automatic-rule-creation': {
    label: 'No automatic rule creation',
    message:
      'Observed page-resource candidates appeared in whitelist state even though automatic rule creation is not expected.',
    recommendedNextAction:
      'Inspect Firefox/Core runtime and server-side request automation before treating this as a valid canary success.',
  },
  'explicit-whitelist-apply': {
    label: 'Explicit whitelist apply',
    message:
      'The explicit ClassroomPath/OpenPath whitelist state did not contain every expected probe host.',
    recommendedNextAction:
      'Inspect canary provisioning seed rules, remote whitelist publication, native-host update-whitelist, and local whitelist files.',
  },
  'explicit-probe-traffic': {
    label: 'Explicit probe traffic',
    message: 'Explicitly whitelisted browser probes still did not reach the canary server.',
    recommendedNextAction:
      'Inspect Windows DNS/firewall application, active DNS engine state (Acrylic or OpenPathAgentSvc), Firefox DNS cache, and native protocol check output.',
  },
  'external-allowlisted-navigation': {
    label: 'External allowlisted navigation',
    message:
      'Firefox could not navigate to an externally resolved allowlisted domain after explicit whitelist application.',
    recommendedNextAction:
      'Inspect upstream DNS resolution, active DNS engine forwarding (Acrylic or openpathd), Windows firewall policy, and real Firefox navigation for non-sslip allowlisted domains.',
  },
  'artifact-written': {
    label: 'Evidence artifact written',
    message: 'The Windows AJAX canary did not write a usable evidence artifact.',
    recommendedNextAction:
      'Inspect runner filesystem state and the canary process output before treating functional evidence as complete.',
  },
  'reddit-real-navigation': {
    label: 'Reddit real navigation',
    message: 'The optional Reddit real-navigation gate did not complete cleanly.',
    recommendedNextAction:
      'Inspect redditDiagnostics.navigation before treating this as an OpenPath auto-allow regression.',
  },
  'artifact-upload': {
    label: 'Evidence artifact upload',
    message: 'Functional canary evidence was produced but GitHub artifact upload failed.',
    recommendedNextAction:
      'Inspect runner DNS/connectivity to the GitHub artifact service and rerun the diagnostic lane if needed.',
  },
  none: {
    label: 'No failure boundary',
    message:
      'Windows dependency observation completed without automatic rule creation, explicit allowlist probes succeeded, and external allowlisted navigation loaded.',
    recommendedNextAction: 'No follow-up required for this canary run.',
  },
});

export function buildWindowsAutoAllowProbeUrl(probe, port) {
  return `http://${probe.host}:${port}${probe.path}`;
}

export function redactSensitiveWindowsCanaryValue(value) {
  return String(value)
    .replace(/\/w\/[^/?#]+\/whitelist\.txt/gi, '/w/[redacted]/whitelist.txt')
    .replace(/("?(?:machineToken|token)"?\s*[:=]\s*)"?[^",\s}]+"?/gi, '$1"[redacted]"');
}

export function redactWindowsCanaryObject(value) {
  if (typeof value === 'string') {
    return redactSensitiveWindowsCanaryValue(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactWindowsCanaryObject(item));
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        /token/i.test(key) && typeof item === 'string'
          ? '[redacted]'
          : redactWindowsCanaryObject(item),
      ])
    );
  }

  return value;
}

function findProbeEvidence(probeEvidence, id) {
  return probeEvidence.find((probe) => probe.id === id);
}

function hasObservedProbeTrafficEvidence(summary) {
  const probeEvidence = Array.isArray(summary?.probeEvidence) ? summary.probeEvidence : [];
  return WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES.every(
    (probe) => Number(findProbeEvidence(probeEvidence, probe.id)?.hits ?? 0) > 0
  );
}

function phase(id, status, evidence = {}) {
  return buildAutoAllowDiagnosticPhase({
    id,
    status,
    evidence,
    boundaries: WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES,
  });
}

export const WINDOWS_AUTO_ALLOW_DIAGNOSTIC_PHASES = Object.freeze([
  {
    id: 'firefox-extension-ready',
    passed: (summary) => summary?.firefoxExtensionWarmup?.ready === true,
    evidence: (summary) => summary?.firefoxExtensionWarmup ?? null,
  },
  {
    id: 'origin-page-load',
    passed: (summary) => Number(summary?.originHits ?? 0) > 0,
    evidence: (summary) => ({ originHits: Number(summary?.originHits ?? 0) }),
  },
  {
    id: 'page-observer',
    passed: (summary) =>
      summary?.pageObserverInstalled === true || hasObservedProbeTrafficEvidence(summary),
    evidence: (summary) => ({
      pageObserverInstalled: summary?.pageObserverInstalled ?? null,
      observedProbeTraffic: hasObservedProbeTrafficEvidence(summary),
    }),
  },
  {
    id: 'page-resource-candidates',
    passed: (summary) =>
      hasCandidateEvidence(summary, WINDOWS_AUTO_ALLOW_ALL_PROBES) ||
      hasObservedProbeTrafficEvidence(summary),
    evidence: (summary) => ({
      completedCandidateEvents: summary?.completedCandidateEvents ?? null,
      candidateEventsCount: Array.isArray(summary?.pageResourceCandidateEvents)
        ? summary.pageResourceCandidateEvents.length
        : 0,
      observedProbeTraffic: hasObservedProbeTrafficEvidence(summary),
    }),
  },
  {
    id: 'observed-probe-traffic',
    passed: (summary) => hasObservedProbeTrafficEvidence(summary),
    evidence: (summary) => ({
      probeEvidence: WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES.map((probe) => {
        const evidence = findProbeEvidence(summary?.probeEvidence ?? [], probe.id);
        return {
          id: probe.id,
          hits: evidence?.hits ?? 0,
        };
      }),
    }),
  },
  {
    id: 'no-automatic-rule-creation',
    passed: (summary) =>
      hasNoAutomaticRuleCreationEvidence(summary, WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES),
    evidence: () => ({
      automaticRuleCreationExpected: false,
      observedHosts: WINDOWS_AUTO_ALLOW_OBSERVATION_PROBES.map(
        (probe) => probe.expectedWhitelistHost
      ),
    }),
  },
  {
    id: 'explicit-whitelist-apply',
    passed: (summary, probes) => {
      const explicitProbes = probes.filter(
        (probe) => probe.automaticRuleCreationExpected !== false
      );
      return (
        hasRemoteRuleEvidence(
          summary,
          explicitProbes.map((probe) => probe.expectedWhitelistHost)
        ) && hasLocalWhitelistEvidence(summary, explicitProbes)
      );
    },
    evidence: (summary, probes) => ({
      explicitHosts: probes
        .filter((probe) => probe.automaticRuleCreationExpected !== false)
        .map((probe) => probe.expectedWhitelistHost),
      probeEvidence: summary?.probeEvidence ?? [],
    }),
  },
  {
    id: 'explicit-probe-traffic',
    passed: (summary, probes) => hasProbeTrafficEvidence(summary, probes),
    evidence: (summary) => ({
      probeEvidence: (summary?.probeEvidence ?? []).map((item) => ({
        id: item.id,
        hits: item.hits ?? 0,
      })),
    }),
  },
  {
    id: 'blocked-page-unblock-request',
    passed: (summary) => summary?.blockedPageUnblockRequest?.success === true,
    evidence: (summary) => summary?.blockedPageUnblockRequest ?? null,
  },
  {
    id: 'external-allowlisted-navigation',
    passed: (summary) => summary?.allowlistedNavigation?.success === true,
    evidence: (summary) => summary?.allowlistedNavigation ?? null,
  },
  {
    id: 'artifact-written',
    passed: (summary) => summary?.artifactWritten !== false && summary?.artifact?.written !== false,
    evidence: (summary) => ({
      artifactWritten: summary?.artifactWritten ?? summary?.artifact?.written ?? true,
    }),
  },
]);

const WINDOWS_AUTO_ALLOW_REDDIT_NAVIGATION_PHASE = Object.freeze({
  id: 'reddit-real-navigation',
  passed: (summary) => {
    const navigation = summary?.redditDiagnostics?.navigation;
    return navigation?.mode !== 'gate' || navigation?.success === true;
  },
  evidence: (summary) => summary?.redditDiagnostics?.navigation ?? null,
});

function buildWindowsAutoAllowDiagnosticPhaseList(summary) {
  const phases = [...WINDOWS_AUTO_ALLOW_DIAGNOSTIC_PHASES];
  const navigation = summary?.redditDiagnostics?.navigation;
  if (navigation?.mode === 'gate') {
    phases.push(WINDOWS_AUTO_ALLOW_REDDIT_NAVIGATION_PHASE);
  }
  return phases;
}

export function buildWindowsAutoAllowDiagnosticPhases(
  summary,
  probes = WINDOWS_AUTO_ALLOW_ALL_PROBES
) {
  return buildAutoAllowEvidenceModel({
    phases: buildWindowsAutoAllowDiagnosticPhaseList(summary),
    summary,
    probes,
    boundaries: WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES,
  }).diagnosticPhases;
}

export function classifyWindowsAutoAllowFailureBoundary(
  summary,
  probes = WINDOWS_AUTO_ALLOW_ALL_PROBES
) {
  const diagnosticPhases =
    summary?.diagnosticPhases ?? buildWindowsAutoAllowDiagnosticPhases(summary, probes);
  return classifyAutoAllowFailureBoundary({
    diagnosticPhases,
    boundaries: WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES,
  });
}

export function withWindowsAutoAllowDiagnostics(summary, probes = WINDOWS_AUTO_ALLOW_ALL_PROBES) {
  return buildAutoAllowEvidenceModel({
    phases: buildWindowsAutoAllowDiagnosticPhaseList(summary),
    summary,
    probes,
    boundaries: WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES,
  });
}

export function buildWindowsAutoAllowArtifactFailureSummary({ id, message, artifactPath, error }) {
  const summary = buildAutoAllowArtifactFailureSummary({
    id,
    message,
    artifactPath,
    error,
    phaseIds: WINDOWS_AUTO_ALLOW_DIAGNOSTIC_PHASE_IDS,
    boundaries: WINDOWS_AUTO_ALLOW_FAILURE_BOUNDARIES,
  });

  return {
    ...summary,
    diagnosticPhases: WINDOWS_AUTO_ALLOW_DIAGNOSTIC_PHASE_IDS.map((phaseId) =>
      phase(phaseId, phaseId === 'artifact-written' ? 'failed' : 'pending', { artifactPath })
    ),
  };
}

export function buildWindowsAutoAllowCanarySummary({
  result,
  probeEvidence,
  originHits,
  attempts,
  completedProbes,
  completedCandidateEvents,
  completedRedditDiagnosticEvents,
  pageResourceCandidateEvents,
  redditDiagnostics,
  allowlistedNavigation,
  blockedPageUnblockRequest,
  lastAttemptAt,
  whitelistPath,
  firefoxExtensionWarmup,
  firefoxOutput,
  diagnostics,
}) {
  const ajaxEvidence = findProbeEvidence(probeEvidence, 'ajax-fetch');
  const xhrEvidence = findProbeEvidence(probeEvidence, 'xhr-subresource');
  const imageEvidence = findProbeEvidence(probeEvidence, 'image-subresource');
  const scriptEvidence = findProbeEvidence(probeEvidence, 'script-subresource');
  const stylesheetEvidence = findProbeEvidence(probeEvidence, 'stylesheet-subresource');
  const fontEvidence = findProbeEvidence(probeEvidence, 'font-subresource');
  const stylesheetFontEvidence = findProbeEvidence(probeEvidence, 'stylesheet-font-subresource');
  const mergedRedditDiagnostics = redditDiagnostics
    ? {
        ...redditDiagnostics,
        page: result?.redditDiagnostics ?? redditDiagnostics.page ?? null,
      }
    : (result?.redditDiagnostics ?? null);
  if (mergedRedditDiagnostics?.navigation) {
    mergedRedditDiagnostics.navigation = {
      ...mergedRedditDiagnostics.navigation,
      firstPass:
        mergedRedditDiagnostics.navigation.firstPass ??
        mergedRedditDiagnostics.page?.firstPass ??
        mergedRedditDiagnostics.page?.probes ??
        null,
      secondPass:
        mergedRedditDiagnostics.navigation.secondPass ??
        mergedRedditDiagnostics.page?.secondPass ??
        null,
    };
  }
  const resolvedAllowlistedNavigation =
    allowlistedNavigation ?? result?.allowlistedNavigation ?? null;
  const resolvedBlockedPageUnblockRequest =
    blockedPageUnblockRequest ?? result?.blockedPageUnblockRequest ?? null;

  const summary = {
    ...result,
    success:
      result?.success === true &&
      resolvedAllowlistedNavigation?.success === true &&
      resolvedBlockedPageUnblockRequest?.success === true,
    originHost: WINDOWS_AUTO_ALLOW_ORIGIN_HOST,
    contract: 'page-resource-observation-no-auto-allow',
    automaticRuleCreationExpected: false,
    targetHost: WINDOWS_AUTO_ALLOW_TARGET_HOST,
    xhrHost: WINDOWS_AUTO_ALLOW_XHR_HOST,
    assetHost: WINDOWS_AUTO_ALLOW_ASSET_HOST,
    scriptHost: WINDOWS_AUTO_ALLOW_SCRIPT_HOST,
    stylesheetHost: WINDOWS_AUTO_ALLOW_STYLESHEET_HOST,
    fontHost: WINDOWS_AUTO_ALLOW_FONT_HOST,
    stylesheetFontHost: WINDOWS_AUTO_ALLOW_STYLESHEET_FONT_HOST,
    targetUrl: ajaxEvidence?.url ?? result?.targetUrl,
    xhrUrl: xhrEvidence?.url ?? result?.xhrUrl,
    assetUrl: imageEvidence?.url ?? result?.assetUrl,
    fontUrl: fontEvidence?.url ?? result?.fontUrl,
    originHits,
    targetHits: ajaxEvidence?.hits ?? 0,
    xhrHits: xhrEvidence?.hits ?? 0,
    assetHits: imageEvidence?.hits ?? 0,
    scriptHits: scriptEvidence?.hits ?? 0,
    stylesheetHits: stylesheetEvidence?.hits ?? 0,
    fontHits: fontEvidence?.hits ?? 0,
    stylesheetFontHits: stylesheetFontEvidence?.hits ?? 0,
    attempts: result?.attempts ?? attempts,
    completedProbes: result?.completedProbes ?? completedProbes,
    completedCandidateEvents: result?.completedCandidateEvents ?? completedCandidateEvents,
    completedRedditDiagnosticEvents:
      result?.completedRedditDiagnosticEvents ?? completedRedditDiagnosticEvents,
    pageResourceCandidateEvents:
      result?.pageResourceCandidateEvents ?? pageResourceCandidateEvents ?? [],
    redditDiagnostics: mergedRedditDiagnostics,
    allowlistedNavigation: resolvedAllowlistedNavigation,
    blockedPageUnblockRequest: resolvedBlockedPageUnblockRequest,
    lastAttemptAt: result?.lastAttemptAt ?? lastAttemptAt,
    probeEvidence,
    whitelistPath,
    whitelistContainsTarget: ajaxEvidence?.whitelistContainsExpectedHost ?? false,
    whitelistContainsAsset: imageEvidence?.whitelistContainsExpectedHost ?? false,
    firefoxExtensionWarmup,
    firefoxOutput,
    diagnostics,
  };
  summary.probeEvidence = enrichProbeEvidenceWithRemoteDiagnostics(
    probeEvidence,
    summary,
    WINDOWS_AUTO_ALLOW_PROBES
  );

  return withWindowsAutoAllowDiagnostics(summary);
}

export function assertWindowsAutoAllowCanarySuccess(
  summary,
  probes = WINDOWS_AUTO_ALLOW_ALL_PROBES
) {
  if (!summary.success) {
    throw new Error(`Windows AJAX auto-allow canary failed: ${JSON.stringify(summary)}`);
  }

  const explicitProbes = probes.filter((probe) => probe.automaticRuleCreationExpected !== false);
  const observedProbes = probes.filter((probe) => probe.automaticRuleCreationExpected === false);

  for (const probe of explicitProbes) {
    const evidence = summary.probeEvidence?.find((item) => item.id === probe.id);
    if (!evidence?.whitelistContainsExpectedHost) {
      throw new Error(probe.failureMessage);
    }
  }

  for (const probe of explicitProbes.filter((probe) => probe.requiresTraffic !== false)) {
    const evidence = summary.probeEvidence?.find((item) => item.id === probe.id);
    if (Number(evidence?.hits ?? 0) <= 0) {
      throw new Error(`Explicit ${probe.kind} probe did not reach canary server: ${probe.id}`);
    }
  }

  const failureBoundaryId = summary.failureBoundary?.id;
  if (failureBoundaryId && failureBoundaryId !== 'none') {
    const message = summary.failureBoundary?.message ?? 'diagnostic flow did not complete';
    throw new Error(`Windows AJAX auto-allow canary stopped at ${failureBoundaryId}: ${message}`);
  }

  for (const probe of observedProbes.filter((probe) => probe.requiresTraffic !== false)) {
    const evidence = summary.probeEvidence?.find((item) => item.id === probe.id);
    if (Number(evidence?.hits ?? 0) <= 0) {
      throw new Error(`Observed ${probe.kind} probe did not reach canary server: ${probe.id}`);
    }
  }
}
