/**
 * Library: assembles, validates, and serializes the full release evidence bundle from per-platform artifacts.
 *
 * Invoked by: Imported by `scripts/release-evidence-bundle.mjs`; tested by `release-evidence-bundle.test.ts`.
 * Usage: (library module, not invoked directly)
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';

import {
  LINUX_PRODUCTION_BOOTSTRAP_CANARY_ARTIFACT,
  PREPRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ARTIFACT,
  WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_ARTIFACT,
  assertReleaseEvidenceBundleCompleteness,
  buildCanaryEvidenceFallback,
  buildFallbackWindowsRedditHosts,
  isTrueFlag,
  parseLinuxBootstrapCanaryArtifact,
  parseWindowsBootstrapCanaryArtifact,
  shouldRequireCanaryArtifact,
  valueOrNull,
  verifyArtifactIntegrity,
  withReleaseTargetMetadata,
} from './release-evidence-contract.mjs';
import { renderReleaseEvidenceMarkdown } from './release-evidence.mjs';
import { verifyReleaseBundleArtifacts } from './release-bundle.mjs';
import {
  NETWORK_RETRY_ATTEMPTS,
  fetchWithConnectionRetry,
  isTransientGitHubCliReadError,
} from './network-retry.mjs';

export {
  parseLinuxBootstrapCanaryArtifact,
  parseWindowsBootstrapCanaryArtifact,
  validateReleaseEvidenceChecklist,
  verifyArtifactIntegrity,
} from './release-evidence-contract.mjs';

function artifactTimestamp(artifact) {
  for (const field of ['updated_at', 'created_at']) {
    const value = artifact?.[field];
    if (!value) {
      continue;
    }
    const timestamp = Date.parse(String(value));
    if (Number.isFinite(timestamp)) {
      return timestamp;
    }
  }
  return Number.NEGATIVE_INFINITY;
}

function compareArtifactIds(left, right) {
  try {
    const leftId = BigInt(String(left?.id));
    const rightId = BigInt(String(right?.id));
    return leftId === rightId ? 0 : leftId > rightId ? -1 : 1;
  } catch {
    return String(right?.id ?? '').localeCompare(String(left?.id ?? ''));
  }
}

/**
 * Selects one immutable artifact instance from a run. A rerun can publish
 * multiple instances with the same name, so callers must use the newest
 * non-expired API record and its ID for the subsequent download.
 */
export function selectNewestArtifact(artifacts, artifactName) {
  return (
    artifacts
      .filter(
        (artifact) =>
          artifact?.name === artifactName &&
          artifact?.expired !== true &&
          artifact?.id !== undefined &&
          artifact?.id !== null
      )
      .sort((left, right) => {
        const leftTimestamp = artifactTimestamp(left);
        const rightTimestamp = artifactTimestamp(right);
        if (rightTimestamp > leftTimestamp) {
          return 1;
        }
        if (rightTimestamp < leftTimestamp) {
          return -1;
        }
        return compareArtifactIds(left, right);
      })[0] ?? null
  );
}

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function writeJsonFile(filePath, value) {
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function ensureOutputDir(outputDir) {
  mkdirSync(outputDir, { recursive: true });
  mkdirSync(resolve(outputDir, 'canary-evidence'), { recursive: true });
}

export function buildBundleCanaryEvidence({
  integrity,
  artifactDir,
  parser,
  fallbackFailureBoundary,
  fallbackDiagnosticPhases,
  fallbackRedditHosts,
}) {
  return integrity?.status === 'ok'
    ? parser(artifactDir)
    : buildCanaryEvidenceFallback({
        failureBoundary: fallbackFailureBoundary,
        diagnosticPhases: fallbackDiagnosticPhases,
        redditHosts: fallbackRedditHosts,
      });
}

function findDownloadedFile(directory, fileName) {
  const pending = [directory];

  while (pending.length > 0) {
    const current = pending.shift();
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((left, right) =>
      left.name.localeCompare(right.name)
    )) {
      const entryPath = resolve(current, entry.name);
      if (entry.isFile() && entry.name === fileName) {
        return entryPath;
      }
      if (entry.isDirectory()) {
        pending.push(entryPath);
      }
    }
  }

  return null;
}

function requireReleaseBundleIdentity(releaseEvidence) {
  const release = releaseEvidence?.release ?? {};
  const releaseId = valueOrNull(release.releaseId);
  if (!releaseId) {
    return null;
  }

  const identity = {
    releaseId,
    classroomPathSha: valueOrNull(release.classroomPathSha),
    openpathSha: valueOrNull(release.openPathSha),
    contractSha256: valueOrNull(release.openPathContractSha256),
    rcRunId: valueOrNull(release.rcRunId),
  };
  if (Object.values(identity).some((value) => !value)) {
    throw new Error('exact Release Bundle proof is required: release identity is incomplete');
  }

  return identity;
}

/**
 * Verifies the exact Release Bundle artifact downloaded from the RC run named
 * by promotion evidence. The bundle and contract are checked as bytes and are
 * never reconstructed from the legacy manifest projection.
 */
export function verifyReleaseBundleEvidence({ releaseEvidence, bundleDir, runId }) {
  const identity = requireReleaseBundleIdentity(releaseEvidence);
  if (!identity) {
    return null;
  }

  const normalizedRunId = valueOrNull(runId ?? identity.rcRunId);
  if (!normalizedRunId) {
    throw new Error('exact Release Bundle proof is required: RC run ID is missing');
  }
  if (identity.rcRunId && normalizedRunId !== identity.rcRunId) {
    throw new Error(
      'exact Release Bundle proof is required: RC run ID does not match release evidence'
    );
  }
  if (!bundleDir) {
    throw new Error('exact Release Bundle proof is required: bundle directory is missing');
  }
  if (!existsSync(bundleDir)) {
    throw new Error(
      'exact Release Bundle proof is required: downloaded Release Bundle directory does not exist'
    );
  }

  const bundlePath = findDownloadedFile(bundleDir, 'classroompath-release-bundle.json');
  const contractPath = findDownloadedFile(bundleDir, 'openpath-promotion-contract.json');
  if (!bundlePath || !contractPath) {
    throw new Error(
      'exact Release Bundle proof is required: downloaded bundle or contract file is missing'
    );
  }

  const verified = verifyReleaseBundleArtifacts({
    bundleBytes: readFileSync(bundlePath),
    contractBytes: readFileSync(contractPath),
    expectedReleaseId: identity.releaseId,
    expectedClassroomPathSha: identity.classroomPathSha,
    expectedOpenpathSha: identity.openpathSha,
  });
  if (verified.contractSha256 !== identity.contractSha256) {
    throw new Error(
      'exact Release Bundle proof is required: contract SHA-256 does not match release evidence'
    );
  }

  return {
    artifactName: `release-bundle-${identity.classroomPathSha}`,
    rcRunId: normalizedRunId,
    releaseId: verified.releaseId,
    classroomPathSha: verified.bundle.classroomPathSha,
    openpathSha: verified.bundle.openPath.sourceSha,
    contractSha256: verified.contractSha256,
    bundlePath: 'release-bundle/classroompath-release-bundle.json',
    contractPath: 'release-bundle/openpath-promotion-contract.json',
  };
}

function assertReleaseBundleProofMatchesEvidence(releaseEvidence, releaseBundle) {
  const identity = requireReleaseBundleIdentity(releaseEvidence);
  if (!identity) {
    return;
  }
  if (!releaseBundle) {
    throw new Error('exact Release Bundle proof is required for release evidence with releaseId');
  }

  for (const [label, actual, expected] of [
    ['releaseId', releaseBundle.releaseId, identity.releaseId],
    ['classroomPathSha', releaseBundle.classroomPathSha, identity.classroomPathSha],
    ['openpathSha', releaseBundle.openpathSha, identity.openpathSha],
    ['contractSha256', releaseBundle.contractSha256, identity.contractSha256],
    ['rcRunId', releaseBundle.rcRunId, identity.rcRunId],
  ]) {
    if (String(actual ?? '') !== expected) {
      throw new Error(
        `exact Release Bundle proof is required: ${label} does not match release evidence`
      );
    }
  }
}

export function buildReleaseEvidenceBundle({
  releaseEvidence,
  productionHealth,
  outputDir,
  preproductionWindowsBootstrapCanary,
  windowsProductionBootstrapCanary = {},
  linuxProductionBootstrapCanary = {},
  releaseBundle = null,
}) {
  assertReleaseBundleProofMatchesEvidence(releaseEvidence, releaseBundle);
  const preproductionWindowsEvidence =
    preproductionWindowsBootstrapCanary ?? windowsProductionBootstrapCanary;
  /** @type {{ artifactDir?: string | null }} */
  const liveWindowsEvidence = windowsProductionBootstrapCanary ?? {};
  const artifactIntegrity = verifyArtifactIntegrity({
    releaseEvidence,
    preproductionWindowsBootstrapCanary: preproductionWindowsEvidence,
    windowsProductionBootstrapCanary,
    linuxProductionBootstrapCanary,
  });

  const windowsCanary = buildBundleCanaryEvidence({
    integrity: artifactIntegrity.preproductionWindowsBootstrapCanary,
    artifactDir: preproductionWindowsEvidence.artifactDir,
    parser: parseWindowsBootstrapCanaryArtifact,
    fallbackFailureBoundary:
      releaseEvidence?.diagnostics?.preproductionWindowsBootstrapFailureBoundary ??
      releaseEvidence?.diagnostics?.windowsProductionBootstrapFailureBoundary,
    fallbackRedditHosts: buildFallbackWindowsRedditHosts(),
  });

  const windowsProductionCanary = buildBundleCanaryEvidence({
    integrity: artifactIntegrity.windowsProductionBootstrapCanary,
    artifactDir: liveWindowsEvidence.artifactDir,
    parser: parseWindowsBootstrapCanaryArtifact,
    fallbackFailureBoundary: releaseEvidence?.diagnostics
      ?.windowsProductionBootstrapFailureBoundary ?? {
      id: 'windows-production-bootstrap-canary',
      message: 'Windows production bootstrap canary did not produce a failure boundary.',
    },
    fallbackDiagnosticPhases: undefined,
    fallbackRedditHosts: buildFallbackWindowsRedditHosts(),
  });

  const linuxCanary = buildBundleCanaryEvidence({
    integrity: artifactIntegrity.linuxProductionBootstrapCanary,
    artifactDir: linuxProductionBootstrapCanary.artifactDir,
    parser: parseLinuxBootstrapCanaryArtifact,
    fallbackFailureBoundary: releaseEvidence?.diagnostics?.linuxProductionBootstrapFailureBoundary,
  });

  const bundle = {
    ...releaseEvidence,
    artifactIntegrity,
    canaries: {
      windows: withReleaseTargetMetadata(windowsCanary, {
        targetUrl: releaseEvidence?.targets?.staging?.publicUrl,
        targetSha: releaseEvidence?.release?.classroomPathSha,
        targetTag: releaseEvidence?.release?.tagName,
      }),
      windowsProduction: withReleaseTargetMetadata(windowsProductionCanary, {
        targetUrl: releaseEvidence?.targets?.production?.publicUrl,
        targetSha: releaseEvidence?.release?.classroomPathSha,
        targetTag: releaseEvidence?.release?.tagName,
      }),
      linux: withReleaseTargetMetadata(linuxCanary, {
        targetUrl: releaseEvidence?.targets?.production?.publicUrl,
        targetSha: releaseEvidence?.release?.classroomPathSha,
        targetTag: releaseEvidence?.release?.tagName,
      }),
    },
    production: {
      health: productionHealth?.health ?? null,
      ready: productionHealth?.ready ?? null,
    },
    releaseBundle,
  };

  if (outputDir) {
    ensureOutputDir(outputDir);
    writeJsonFile(resolve(outputDir, 'release-evidence.json'), bundle);
    writeFileSync(
      resolve(outputDir, 'release-evidence.md'),
      `${renderReleaseEvidenceMarkdown(bundle)}\n`,
      'utf8'
    );
    writeJsonFile(resolve(outputDir, 'artifact-integrity.json'), artifactIntegrity);
    writeJsonFile(resolve(outputDir, 'production-health.json'), productionHealth ?? {});
    writeJsonFile(
      resolve(outputDir, 'canary-evidence/preproduction-windows-bootstrap.json'),
      bundle.canaries.windows
    );
    writeJsonFile(
      resolve(outputDir, 'canary-evidence/windows-production-bootstrap.json'),
      bundle.canaries.windowsProduction
    );
    writeJsonFile(
      resolve(outputDir, 'canary-evidence/linux-production-bootstrap.json'),
      bundle.canaries.linux
    );
  }

  return bundle;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function spawnGhWithRetry(args, options) {
  const delayMs = Number(process.env.CLASSROOMPATH_NETWORK_RETRY_DELAY_MS ?? 5000);
  for (let attempt = 1; ; attempt += 1) {
    const result = spawnSync('gh', args, options);
    if (
      result.status === 0 ||
      attempt >= NETWORK_RETRY_ATTEMPTS ||
      // Only read-only `gh api` GETs go through here, so server 5xx is retried too.
      !isTransientGitHubCliReadError(String(result.stderr ?? ''))
    ) {
      return result;
    }
    process.stderr.write(
      `gh failed transiently (attempt ${String(attempt)}/${String(NETWORK_RETRY_ATTEMPTS)}); retrying\n`
    );
    sleepSync(delayMs * attempt);
  }
}

function runGh(args) {
  const result = spawnGhWithRetry(args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `gh ${args.join(' ')} failed`);
  }

  return result.stdout;
}

function listRunArtifacts({ repo, runId }) {
  const output = runGh(['api', `repos/${repo}/actions/runs/${runId}/artifacts`]).trim();
  const payload = JSON.parse(output || '{"artifacts":[]}');
  return Array.isArray(payload.artifacts) ? payload.artifacts : [];
}

function commandOutput(value) {
  return Buffer.isBuffer(value) ? value.toString('utf8') : value;
}

function tryDownloadRunArtifact({ repo, artifact, outputDir }) {
  const artifactId = valueOrNull(artifact?.id);
  if (!artifactId) {
    return {
      success: false,
      error: 'artifact ID is missing from the GitHub API record',
    };
  }

  mkdirSync(outputDir, { recursive: true });
  const archivePath = resolve(outputDir, `.github-artifact-${artifactId}.zip`);
  const download = spawnGhWithRetry(['api', `repos/${repo}/actions/artifacts/${artifactId}/zip`], {
    encoding: null,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  if (download.status !== 0) {
    return {
      success: false,
      error:
        valueOrNull(commandOutput(download.stderr)) ??
        valueOrNull(commandOutput(download.stdout)) ??
        'artifact download failed',
    };
  }

  try {
    if (!download.stdout || download.stdout.length === 0) {
      return {
        success: false,
        error: 'artifact download returned an empty archive',
      };
    }
    writeFileSync(archivePath, download.stdout);
    const extraction = spawnSync('unzip', ['-q', archivePath, '-d', outputDir], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (extraction.status !== 0) {
      return {
        success: false,
        error:
          valueOrNull(extraction.stderr) ??
          valueOrNull(extraction.stdout) ??
          'artifact archive extraction failed',
      };
    }
    return { success: true, error: null };
  } finally {
    if (existsSync(archivePath)) {
      unlinkSync(archivePath);
    }
  }
}

export async function collectProductionHealth(productionUrl) {
  const [healthResponse, readyResponse] = await Promise.all([
    fetchWithConnectionRetry(`${productionUrl}/cp/health`),
    fetchWithConnectionRetry(`${productionUrl}/cp/ready`),
  ]);
  const [healthBody, readyBody] = await Promise.all([healthResponse.text(), readyResponse.text()]);

  if (!healthResponse.ok) {
    throw new Error(
      `Failed to fetch production health from ${productionUrl}/cp/health: ${healthBody}`
    );
  }
  if (!readyResponse.ok) {
    throw new Error(
      `Failed to fetch production ready from ${productionUrl}/cp/ready: ${readyBody}`
    );
  }

  return {
    checkedAt: new Date().toISOString(),
    productionUrl,
    health: JSON.parse(healthBody),
    ready: JSON.parse(readyBody),
  };
}

function loadReleaseEvidenceFromCwd() {
  const releaseEvidencePath = resolve(process.cwd(), 'release-evidence.json');
  if (!existsSync(releaseEvidencePath)) {
    throw new Error(
      'release-evidence.json not found in the current directory. Run scripts/write-release-evidence.mjs first.'
    );
  }

  return readJsonFile(releaseEvidencePath);
}

function selectArtifactRunId({ preferredRunId, deployRunId, highRisk, result }) {
  if (preferredRunId) {
    return preferredRunId;
  }

  return shouldRequireCanaryArtifact({ highRisk, result }) ? (deployRunId ?? null) : null;
}

function resolveArtifactEvidence({
  repo,
  runId,
  artifactName,
  fallbackArtifactNames = [],
  outputDir,
}) {
  if (!runId) {
    return {
      listed: false,
      artifactDir: null,
      downloadError: false,
    };
  }

  const listedArtifacts = listRunArtifacts({ repo, runId });
  const artifactNames = [artifactName, ...fallbackArtifactNames];
  for (const candidateArtifactName of artifactNames) {
    const listedArtifact = selectNewestArtifact(listedArtifacts, candidateArtifactName);
    if (!listedArtifact) {
      continue;
    }

    const download = tryDownloadRunArtifact({
      repo,
      artifact: listedArtifact,
      outputDir,
    });
    return {
      listed: true,
      artifactDir: download.success ? outputDir : null,
      downloadError: !download.success,
      downloadErrorMessage: download.error,
      artifactName: candidateArtifactName,
      artifactId: listedArtifact.id,
    };
  }

  return {
    listed: false,
    artifactDir: null,
    downloadError: false,
  };
}

function resolveReleaseBundleEvidence({ repo, runId, releaseEvidence, outputDir }) {
  const identity = requireReleaseBundleIdentity(releaseEvidence);
  if (!identity) {
    return null;
  }
  const normalizedRunId = valueOrNull(runId ?? releaseEvidence?.release?.rcRunId);
  if (!normalizedRunId) {
    throw new Error('exact Release Bundle proof is required: RC run ID is missing');
  }

  const artifactName = `release-bundle-${identity.classroomPathSha}`;
  const listedArtifacts = listRunArtifacts({ repo, runId: normalizedRunId });
  const listedArtifact = selectNewestArtifact(listedArtifacts, artifactName);
  if (!listedArtifact) {
    throw new Error(
      `exact Release Bundle proof is required: artifact ${artifactName} is missing from RC run ${normalizedRunId}`
    );
  }

  const artifactDir = resolve(outputDir, 'release-bundle');
  mkdirSync(artifactDir, { recursive: true });
  const download = tryDownloadRunArtifact({
    repo,
    artifact: listedArtifact,
    outputDir: artifactDir,
  });
  if (!download.success) {
    throw new Error(
      `exact Release Bundle proof is required: failed to download ${artifactName} from RC run ${normalizedRunId}: ${download.error}`
    );
  }

  return verifyReleaseBundleEvidence({
    releaseEvidence,
    bundleDir: artifactDir,
    runId: normalizedRunId,
  });
}

export async function runReleaseEvidenceBundle({
  repo,
  deployRun,
  tag,
  outputDir,
  productionUrl,
  windowsCanaryRun,
  linuxCanaryRun,
  releaseBundleRunId,
}) {
  const releaseEvidence = loadReleaseEvidenceFromCwd();
  if (tag && releaseEvidence?.release && typeof releaseEvidence.release === 'object') {
    releaseEvidence.release.tagName = tag;
  }

  ensureOutputDir(outputDir);

  const releaseBundle = resolveReleaseBundleEvidence({
    repo,
    runId: releaseBundleRunId,
    releaseEvidence,
    outputDir,
  });

  const windowsFirefoxHighRisk = isTrueFlag(
    releaseEvidence?.stagingVerification?.windowsFirefoxHighRisk
  );
  const preproductionWindowsArtifactDir = resolve(
    outputDir,
    'tmp-preproduction-windows-bootstrap-canary'
  );
  const productionWindowsArtifactDir = resolve(
    outputDir,
    'tmp-windows-production-bootstrap-canary'
  );
  const linuxArtifactDir = resolve(outputDir, 'tmp-linux-production-bootstrap-canary');
  const preproductionArtifactRequest = {
    repo,
    artifactName: PREPRODUCTION_WINDOWS_BOOTSTRAP_CANARY_ARTIFACT,
    // The production-named artifact is a legacy preproduction alias only when
    // no explicit live production canary exists. Once both jobs are present,
    // accepting it here would allow live evidence to satisfy the staging gate.
    fallbackArtifactNames: valueOrNull(releaseEvidence?.jobs?.windowsProductionBootstrapCanary)
      ? []
      : [WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_ARTIFACT],
    outputDir: preproductionWindowsArtifactDir,
  };
  // The deploy's staging canary uploads into the deploy run. A separate
  // staging-verification run can still carry the initial stub instance
  // (artifact-written) even when the deploy canary produced the full
  // evidence. Prefer the deploy run and only fall back to the separate canary
  // run when the deploy run has no artifact for this name.
  let preproductionWindowsEvidence = resolveArtifactEvidence({
    ...preproductionArtifactRequest,
    runId: selectArtifactRunId({
      preferredRunId: null,
      deployRunId: deployRun,
      highRisk: windowsFirefoxHighRisk,
      result: releaseEvidence?.jobs?.preproductionWindowsBootstrapCanary,
    }),
  });
  if (
    !preproductionWindowsEvidence.listed &&
    valueOrNull(windowsCanaryRun) &&
    String(windowsCanaryRun) !== String(deployRun)
  ) {
    preproductionWindowsEvidence = resolveArtifactEvidence({
      ...preproductionArtifactRequest,
      runId: windowsCanaryRun,
    });
  }
  const windowsProductionEvidence = resolveArtifactEvidence({
    repo,
    runId: selectArtifactRunId({
      preferredRunId: null,
      deployRunId: deployRun,
      highRisk: windowsFirefoxHighRisk,
      result: releaseEvidence?.jobs?.windowsProductionBootstrapCanary,
    }),
    artifactName: WINDOWS_PRODUCTION_BOOTSTRAP_CANARY_ARTIFACT,
    outputDir: productionWindowsArtifactDir,
  });
  const linuxEvidence = resolveArtifactEvidence({
    repo,
    runId: selectArtifactRunId({
      preferredRunId: linuxCanaryRun,
      deployRunId: deployRun,
      highRisk: windowsFirefoxHighRisk,
      result: releaseEvidence?.jobs?.linuxProductionBootstrapCanary,
    }),
    artifactName: LINUX_PRODUCTION_BOOTSTRAP_CANARY_ARTIFACT,
    outputDir: linuxArtifactDir,
  });

  const productionHealth = await collectProductionHealth(productionUrl);
  const bundle = buildReleaseEvidenceBundle({
    releaseEvidence,
    productionHealth,
    outputDir,
    preproductionWindowsBootstrapCanary: preproductionWindowsEvidence,
    windowsProductionBootstrapCanary: windowsProductionEvidence,
    linuxProductionBootstrapCanary: linuxEvidence,
    releaseBundle: /** @type {any} */ (releaseBundle),
  });

  assertReleaseEvidenceBundleCompleteness(bundle);
  return bundle;
}
