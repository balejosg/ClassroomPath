#!/usr/bin/env node
/**
 * Applies the ClassroomPath Synthetic Monitoring checks from the repository
 * probes file through Grafana's datasource proxy and the Synthetic Monitoring
 * API. It only creates, updates or deletes checks whose job starts with
 * `classroompath-`.
 *
 * The token and server come only from a KEY=VALUE file passed with --env-file.
 * Nothing is written unless --apply is passed. It never prints the token and
 * never manages probes, datasources or foreign checks.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { createClient, parseEnvFile } from './lib/grafana-api.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_PROBES_FILE = resolve(PROJECT_ROOT, 'docker/observability/probes.yaml');
const ENVIRONMENT_LABEL = 'deployment_environment_name';
const MANAGED_JOB_PREFIX = 'classroompath-';
const MONTHLY_EXECUTION_LIMIT = 80_000;
const DAYS_PER_MONTH = 30;
const DURATION_MS = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
const ALERT_SENSITIVITIES = new Set(['none', 'low', 'medium', 'high']);

function usage() {
  return [
    'Usage: node scripts/apply-grafana-probes.mjs --env-file <path> --target <env>=<origin> [options]',
    '',
    'Options:',
    '  --env-file <path>       File with GRAFANA_SERVER and GRAFANA_TOKEN (required)',
    '  --target <env>=<origin> HTTPS origin for an environment (repeatable, required)',
    '  --apply                 Write the changes (default is a dry run)',
    '  --probes-file <path>    Probes YAML (default: repository probes.yaml)',
  ].join('\n');
}

function parseArgs(argv) {
  /** @type {{ apply: boolean, envFile: string, probesFile: string, targets: string[], help?: boolean }} */
  const options = {
    apply: false,
    envFile: '',
    probesFile: DEFAULT_PROBES_FILE,
    targets: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--apply') {
      options.apply = true;
    } else if (arg === '--env-file' || arg === '--probes-file' || arg === '--target') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      if (arg === '--env-file') options.envFile = value;
      if (arg === '--probes-file') options.probesFile = value;
      if (arg === '--target') options.targets.push(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function parseDurationMs(value, subject) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/u.exec(String(value).trim());
  if (!match) throw new Error(`${subject} has an invalid duration: ${String(value)}`);
  return Math.round(Number(match[1]) * DURATION_MS[match[2]]);
}

function loadConfig({ probesFile }) {
  const document = parseYaml(readFileSync(probesFile, 'utf8'));
  if (!document || typeof document !== 'object') {
    throw new Error('Probes file is not a YAML object');
  }
  const environments = document.environments;
  if (
    !Array.isArray(environments) ||
    environments.length === 0 ||
    environments.some((entry) => typeof entry !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(entry)) ||
    new Set(environments).size !== environments.length
  ) {
    throw new Error('Probes file must list at least one valid environment in environments');
  }
  const defaults = document.defaults;
  if (!defaults || typeof defaults !== 'object') {
    throw new Error('Probes file must define defaults');
  }
  if (typeof defaults.followRedirects !== 'boolean') {
    throw new Error('defaults.followRedirects must be a boolean');
  }
  if (typeof defaults.basicMetricsOnly !== 'boolean') {
    throw new Error('defaults.basicMetricsOnly must be a boolean');
  }
  if (!ALERT_SENSITIVITIES.has(String(defaults.alertSensitivity))) {
    throw new Error('defaults.alertSensitivity must be none, low, medium or high');
  }
  const timeoutMs = parseDurationMs(defaults.timeout, 'defaults.timeout');
  if (timeoutMs < 1000 || timeoutMs > 60_000) {
    throw new Error('defaults.timeout must be between 1s and 60s');
  }
  if (!Array.isArray(document.checks) || document.checks.length === 0) {
    throw new Error('Probes file must define at least one check');
  }
  const seenJobs = new Set();
  const checks = document.checks.map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('Every check must be an object');
    const job = String(raw.job ?? '');
    if (!job) throw new Error('Every check needs a job');
    if (!job.startsWith(MANAGED_JOB_PREFIX)) {
      throw new Error(`Check "${job}" must use a job starting with "${MANAGED_JOB_PREFIX}"`);
    }
    if (seenJobs.has(job)) throw new Error(`Check "${job}" is defined more than once`);
    seenJobs.add(job);
    const path = String(raw.path ?? '');
    if (!path.startsWith('/') || path.startsWith('//') || /\s/u.test(path)) {
      throw new Error(`Check "${job}" needs an absolute path without spaces`);
    }
    if (
      !Array.isArray(raw.probes) ||
      raw.probes.length === 0 ||
      raw.probes.some((entry) => typeof entry !== 'string' || !entry.trim())
    ) {
      throw new Error(`Check "${job}" needs at least one probe city`);
    }
    if (new Set(raw.probes).size !== raw.probes.length) {
      throw new Error(`Check "${job}" lists a probe city more than once`);
    }
    if (!raw.frequency || typeof raw.frequency !== 'object') {
      throw new Error(`Check "${job}" needs a frequency per environment`);
    }
    const frequencies = {};
    for (const [environment, value] of Object.entries(raw.frequency)) {
      if (!/^[A-Za-z0-9_-]+$/u.test(environment)) {
        throw new Error(`Check "${job}" has an invalid frequency environment "${environment}"`);
      }
      const frequencyMs = parseDurationMs(value, `Check "${job}" frequency ${environment}`);
      if (frequencyMs < 1000 || frequencyMs > 3_600_000) {
        throw new Error(`Check "${job}" frequency ${environment} must be between 1s and 1h`);
      }
      frequencies[environment] = frequencyMs;
    }
    for (const environment of environments) {
      if (!(environment in frequencies)) {
        throw new Error(`Check "${job}" has no frequency for environment "${environment}"`);
      }
    }
    const expect = raw.expect;
    if (!expect || typeof expect !== 'object') {
      throw new Error(`Check "${job}" needs expect settings`);
    }
    const status = Number(expect.status);
    if (!Number.isInteger(status) || status < 100 || status > 599) {
      throw new Error(`Check "${job}" has an invalid expected status`);
    }
    if (typeof expect.requireHttps !== 'boolean') {
      throw new Error(`Check "${job}" needs expect.requireHttps as a boolean`);
    }
    const bodyContains =
      expect.bodyContains === undefined ? null : String(expect.bodyContains ?? '');
    if (expect.bodyContains !== undefined && !bodyContains) {
      throw new Error(`Check "${job}" has an empty expect.bodyContains`);
    }
    let headerContains = null;
    if (expect.headerContains !== undefined) {
      if (!expect.headerContains || typeof expect.headerContains !== 'object') {
        throw new Error(`Check "${job}" has an invalid expect.headerContains`);
      }
      const name = String(expect.headerContains.name ?? '').trim();
      const value = String(expect.headerContains.value ?? '').trim();
      if (!name || !value) {
        throw new Error(`Check "${job}" expect.headerContains needs a name and value`);
      }
      headerContains = { name, value };
    }
    return {
      job,
      path,
      probes: raw.probes.map((entry) => String(entry)),
      frequencies,
      expect: {
        status,
        requireHttps: expect.requireHttps,
        bodyContains,
        headerContains,
      },
    };
  });
  return {
    environments,
    defaults: {
      timeoutMs,
      followRedirects: defaults.followRedirects,
      basicMetricsOnly: defaults.basicMetricsOnly,
      alertSensitivity: String(defaults.alertSensitivity),
    },
    checks,
  };
}

function validateTargetOrigin(rawValue, environment) {
  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    throw new Error(`Target for "${environment}" is not a valid URL`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`Target for "${environment}" must use https`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`Target for "${environment}" must not include credentials`);
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(`Target for "${environment}" must be an origin without a path`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`Target for "${environment}" must be an origin without a query or fragment`);
  }
  if (!parsed.hostname) throw new Error(`Target for "${environment}" needs a hostname`);
  return parsed.origin;
}

function resolveTargets(rawTargets, environments) {
  /** @type {Map<string, string>} */
  const targets = new Map();
  for (const raw of rawTargets) {
    const separator = raw.indexOf('=');
    if (separator <= 0 || separator === raw.length - 1) {
      throw new Error(`Invalid --target "${raw}": expected environment=https://origin`);
    }
    const environment = raw.slice(0, separator);
    const value = raw.slice(separator + 1);
    if (targets.has(environment)) {
      throw new Error(`Duplicate --target for environment "${environment}"`);
    }
    if (!environments.includes(environment)) {
      throw new Error(`Target "${environment}" is not listed in environments`);
    }
    targets.set(environment, validateTargetOrigin(value, environment));
  }
  for (const environment of environments) {
    if (!targets.has(environment)) {
      throw new Error(`Missing --target for environment "${environment}"`);
    }
  }
  return targets;
}

function monthlyExecutions(frequencyMs, probeCount) {
  const periodMs = DAYS_PER_MONTH * 24 * 60 * 60 * 1000;
  return Math.ceil(periodMs / frequencyMs) * probeCount;
}

function buildHttpSettings(defaults, expect) {
  const http = {
    method: 'GET',
    noFollowRedirects: !defaults.followRedirects,
    failIfNotSSL: expect.requireHttps,
    validStatusCodes: [expect.status],
  };
  if (expect.bodyContains) {
    http.failIfBodyNotMatchesRegexp = [expect.bodyContains];
  }
  if (expect.headerContains) {
    http.failIfHeaderNotMatchesRegexp = [
      {
        header: expect.headerContains.name,
        regexp: expect.headerContains.value,
        allowMissing: false,
      },
    ];
  }
  return http;
}

function buildDesiredChecks(config, targets, probeIdsByCity) {
  const desired = [];
  for (const check of config.checks) {
    const probeIds = check.probes.map((city) => {
      const id = probeIdsByCity.get(city);
      if (id === undefined) {
        throw new Error(`Check "${check.job}" references unknown probe city "${city}"`);
      }
      return id;
    });
    for (const environment of config.environments) {
      const target = `${targets.get(environment)}${check.path}`;
      const frequencyMs = check.frequencies[environment];
      const body = {
        job: check.job,
        target,
        frequency: frequencyMs,
        timeout: config.defaults.timeoutMs,
        enabled: true,
        alertSensitivity: config.defaults.alertSensitivity,
        basicMetricsOnly: config.defaults.basicMetricsOnly,
        probes: probeIds,
        labels: [{ name: ENVIRONMENT_LABEL, value: environment }],
        settings: { http: buildHttpSettings(config.defaults, check.expect) },
      };
      desired.push({
        environment,
        job: check.job,
        target,
        executions: monthlyExecutions(frequencyMs, probeIds.length),
        body,
      });
    }
  }
  return desired;
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      result[key] = stable(value[key]);
    }
    return result;
  }
  return value;
}

function sortNumberList(values) {
  return (Array.isArray(values) ? values : [])
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry))
    .sort((left, right) => left - right);
}

function canonicalLabels(labels) {
  return (Array.isArray(labels) ? labels : [])
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => ({ name: String(entry.name ?? ''), value: String(entry.value ?? '') }))
    .sort(
      (left, right) => left.name.localeCompare(right.name) || left.value.localeCompare(right.value)
    );
}

function canonicalHttp(http) {
  const source = http && typeof http === 'object' ? http : {};
  const headerMatches = (
    Array.isArray(source.failIfHeaderNotMatchesRegexp) ? source.failIfHeaderNotMatchesRegexp : []
  )
    .map((entry) => ({
      header: String(entry?.header ?? '').toLowerCase(),
      regexp: String(entry?.regexp ?? ''),
      allowMissing: Boolean(entry?.allowMissing ?? false),
    }))
    .sort(
      (left, right) =>
        left.header.localeCompare(right.header) || left.regexp.localeCompare(right.regexp)
    );
  const bodyMatches = (
    Array.isArray(source.failIfBodyNotMatchesRegexp) ? source.failIfBodyNotMatchesRegexp : []
  ).map((entry) => String(entry ?? ''));
  return stable({
    method: String(source.method ?? 'GET').toUpperCase(),
    noFollowRedirects: Boolean(source.noFollowRedirects),
    failIfNotSSL: Boolean(source.failIfNotSSL),
    validStatusCodes: sortNumberList(source.validStatusCodes),
    failIfBodyNotMatchesRegexp: bodyMatches,
    failIfHeaderNotMatchesRegexp: headerMatches,
  });
}

function canonicalCheck(check) {
  const settings = check.settings && typeof check.settings === 'object' ? check.settings : {};
  return stable({
    job: String(check.job ?? ''),
    target: String(check.target ?? ''),
    frequency: Number(check.frequency),
    timeout: Number(check.timeout),
    enabled: Boolean(check.enabled),
    alertSensitivity: String(check.alertSensitivity ?? 'none'),
    basicMetricsOnly: check.basicMetricsOnly === undefined ? true : Boolean(check.basicMetricsOnly),
    probes: sortNumberList(check.probes),
    labels: canonicalLabels(check.labels),
    http: canonicalHttp(settings.http),
  });
}

function checksEqual(existing, desiredBody) {
  return JSON.stringify(canonicalCheck(existing)) === JSON.stringify(canonicalCheck(desiredBody));
}

function checkEnvironment(check) {
  const labels = Array.isArray(check.labels) ? check.labels : [];
  const entry = labels.find(
    (label) => label && label.name === ENVIRONMENT_LABEL && typeof label.value === 'string'
  );
  return entry ? entry.value : '';
}

function buildPlan(desiredChecks, existingChecks) {
  /** @type {Map<string, any>} */
  const managedByKey = new Map();
  for (const existing of existingChecks) {
    if (!existing || typeof existing !== 'object') continue;
    const job = String(existing.job ?? '');
    if (!job.startsWith(MANAGED_JOB_PREFIX)) continue;
    const environment = checkEnvironment(existing);
    const key = `${environment}\u0000${job}`;
    if (managedByKey.has(key)) {
      throw new Error(
        `Multiple Synthetic Monitoring checks found for job "${job}" [${environment}]`
      );
    }
    managedByKey.set(key, existing);
  }
  const planned = [];
  const matched = new Set();
  for (const desired of desiredChecks) {
    const key = `${desired.environment}\u0000${desired.job}`;
    const existing = managedByKey.get(key);
    if (!existing) {
      planned.push({ ...desired, action: 'create', existing: null });
      continue;
    }
    matched.add(key);
    const action = checksEqual(existing, desired.body) ? 'unchanged' : 'update';
    planned.push({ ...desired, action, existing });
  }
  const deletions = [];
  for (const [key, existing] of managedByKey) {
    if (matched.has(key)) continue;
    deletions.push({
      environment: checkEnvironment(existing),
      job: String(existing.job),
      target: String(existing.target ?? ''),
      action: 'delete',
      existing,
    });
  }
  deletions.sort((left, right) =>
    `${left.environment}\u0000${left.job}`.localeCompare(`${right.environment}\u0000${right.job}`)
  );
  return { planned, deletions };
}

function describeTarget(entry) {
  const parts = [];
  if (entry.target) parts.push(String(entry.target));
  if (entry.executions) parts.push(`${String(entry.executions)} executions/month`);
  return parts.join(', ');
}

function applyClientPath(proxyPrefix, suffix) {
  return `${proxyPrefix}${suffix}`;
}

async function run(options) {
  if (options.help) {
    console.log(usage());
    return 0;
  }
  if (!options.envFile) throw new Error('--env-file is required');
  const { server, token } = parseEnvFile(options.envFile);
  const config = loadConfig({ probesFile: options.probesFile });
  const targets = resolveTargets(options.targets, config.environments);
  const executionTotal = config.checks.reduce(
    (sum, check) =>
      sum +
      config.environments.reduce(
        (envSum, environment) =>
          envSum + monthlyExecutions(check.frequencies[environment], check.probes.length),
        0
      ),
    0
  );
  if (executionTotal > MONTHLY_EXECUTION_LIMIT) {
    throw new Error(
      `Monthly executions ${String(executionTotal)} exceed the limit of ${String(MONTHLY_EXECUTION_LIMIT)}`
    );
  }
  const client = createClient({ server, token });
  const { data: datasources } = await client.request('GET', '/api/datasources');
  if (!Array.isArray(datasources)) throw new Error('Unexpected /api/datasources response');
  const synthetic = datasources.find(
    (entry) => entry && entry.type === 'synthetic-monitoring-datasource'
  );
  if (!synthetic || !synthetic.uid) {
    throw new Error('Synthetic Monitoring datasource was not found in /api/datasources');
  }
  const proxyPrefix = `/api/datasources/proxy/uid/${encodeURIComponent(String(synthetic.uid))}/sm`;
  const { data: probeList } = await client.request(
    'GET',
    applyClientPath(proxyPrefix, '/probe/list')
  );
  if (!Array.isArray(probeList)) {
    throw new Error('Unexpected Synthetic Monitoring probe list response');
  }
  /** @type {Map<string, number>} */
  const probeIdsByCity = new Map();
  for (const probe of probeList) {
    if (!probe || typeof probe !== 'object') continue;
    const name = String(probe.name ?? '');
    const id = Number(probe.id);
    if (name && Number.isFinite(id)) probeIdsByCity.set(name, id);
  }
  const desiredChecks = buildDesiredChecks(config, targets, probeIdsByCity);
  const { data: existingChecks } = await client.request(
    'GET',
    applyClientPath(proxyPrefix, '/check/list')
  );
  if (!Array.isArray(existingChecks)) {
    throw new Error('Unexpected Synthetic Monitoring check list response');
  }
  const { planned, deletions } = buildPlan(desiredChecks, existingChecks);
  const changeCount =
    planned.filter((entry) => entry.action !== 'unchanged').length + deletions.length;

  const lines = [];
  for (const entry of planned) {
    const details = describeTarget(entry);
    if (entry.action === 'unchanged') {
      lines.push(`Check "${entry.job}" [${entry.environment}] (${details}): unchanged`);
    } else if (options.apply) {
      lines.push(`Check "${entry.job}" [${entry.environment}] (${details}): ${entry.action}d`);
    } else {
      lines.push(`Check "${entry.job}" [${entry.environment}] (${details}): would ${entry.action}`);
    }
  }
  for (const entry of deletions) {
    const details = describeTarget(entry);
    if (options.apply) {
      lines.push(
        `Check "${entry.job}" [${entry.environment}] (${details}): deleted (id ${String(entry.existing.id)})`
      );
    } else {
      lines.push(
        `Check "${entry.job}" [${entry.environment}] (${details}): would delete (id ${String(entry.existing.id)})`
      );
    }
  }

  console.log(
    `Monthly executions: ${String(executionTotal)} (limit ${String(MONTHLY_EXECUTION_LIMIT)})`
  );
  if (changeCount === 0) {
    console.log('No changes.');
    for (const line of lines) console.log(`  ${line}`);
    return 0;
  }
  if (!options.apply) {
    console.log('Dry run: no changes written.');
    for (const line of lines) console.log(`  ${line}`);
    return 0;
  }

  for (const entry of planned) {
    if (entry.action === 'unchanged') continue;
    const label = `Check "${entry.job}" [${entry.environment}] (${entry.action})`;
    try {
      if (entry.action === 'create') {
        await client.request('POST', applyClientPath(proxyPrefix, '/check/add'), entry.body);
      } else {
        const updateBody = {
          ...entry.body,
          id: entry.existing.id,
          tenantId: entry.existing.tenantId,
        };
        await client.request('POST', applyClientPath(proxyPrefix, '/check/update'), updateBody);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Grafana rejected ${label}: ${message}`);
    }
  }
  for (const entry of deletions) {
    const label = `Check "${entry.job}" [${entry.environment}] (delete)`;
    try {
      await client.request(
        'DELETE',
        applyClientPath(proxyPrefix, `/check/delete/${String(entry.existing.id)}`)
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Grafana rejected ${label}: ${message}`);
    }
  }
  console.log(`Applied ${String(changeCount)} change(s).`);
  for (const line of lines) console.log(`  ${line}`);
  return 0;
}

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
let tokenForRedaction = '';
try {
  const envForRedaction = options.envFile ? parseEnvFile(options.envFile) : null;
  tokenForRedaction = envForRedaction?.token ?? '';
} catch {
  tokenForRedaction = '';
}
run(options)
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    let message = error instanceof Error ? error.message : String(error);
    if (tokenForRedaction) message = message.replaceAll(tokenForRedaction, '[REDACTED]');
    console.error(`Error: ${message}`);
    process.exitCode = 1;
  });
