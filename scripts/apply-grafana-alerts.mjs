#!/usr/bin/env node
/**
 * Applies the ClassroomPath Grafana alert rules, notification template and folder
 * from the repository files through Grafana's provisioning HTTP API.
 *
 * The token and server come only from a KEY=VALUE file passed with --env-file.
 * Nothing is written unless --apply is passed. It never writes contact points,
 * notification policies or datasources.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const DEFAULT_RULES_FILE = resolve(PROJECT_ROOT, 'docker/observability/alerts/rules.yaml');
const DEFAULT_TEMPLATE_FILE = resolve(PROJECT_ROOT, 'docker/observability/alerts/telegram.tmpl');
const FOLDER = 'classroompath-avisos';
const TEMPLATE_NAME = 'classroompath.telegram';
const MUTE_TIMING_NAME = 'classroompath-diurno';
const RECEIVER = 'telegram-avisos';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function usage() {
  return [
    'Usage: node scripts/apply-grafana-alerts.mjs --env-file <path> [options]',
    '',
    'Options:',
    '  --env-file <path>       File with GRAFANA_SERVER and GRAFANA_TOKEN (required)',
    '  --apply                 Write the changes (default is a dry run)',
    '  --rules-file <path>     Alert rules YAML (default: repository rules.yaml)',
    '  --template-file <path>  Telegram template (default: repository telegram.tmpl)',
    '  --time-scale <factor>   Local tests only: scale every duration by factor',
  ].join('\n');
}

function parseArgs(argv) {
  /** @type {{ apply: boolean, envFile: string, rulesFile: string, templateFile: string, timeScale: number | null, help?: boolean }} */
  const options = {
    apply: false,
    envFile: '',
    rulesFile: DEFAULT_RULES_FILE,
    templateFile: DEFAULT_TEMPLATE_FILE,
    timeScale: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--apply') {
      options.apply = true;
    } else if (arg === '--env-file' || arg === '--rules-file' || arg === '--template-file') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value`);
      index += 1;
      if (arg === '--env-file') options.envFile = value;
      if (arg === '--rules-file') options.rulesFile = value;
      if (arg === '--template-file') options.templateFile = value;
    } else if (arg === '--time-scale') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--time-scale needs a value');
      index += 1;
      options.timeScale = Number(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function parseEnvFile(filePath) {
  const values = {};
  for (const rawLine of readFileSync(filePath, 'utf8').split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const withoutExport = line.replace(/^export\s+/u, '');
    const separator = withoutExport.indexOf('=');
    if (separator <= 0) continue;
    const key = withoutExport.slice(0, separator).trim();
    let value = withoutExport.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  const server = String(values.GRAFANA_SERVER ?? '')
    .trim()
    .replace(/\/+$/u, '');
  const token = String(values.GRAFANA_TOKEN ?? '').trim();
  if (!server) throw new Error('GRAFANA_SERVER is missing from the env file');
  if (!token) throw new Error('GRAFANA_TOKEN is missing from the env file');
  let parsed;
  try {
    parsed = new URL(server);
  } catch {
    throw new Error('GRAFANA_SERVER is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GRAFANA_SERVER must be an http or https URL');
  }
  if (parsed.protocol === 'http:' && !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error('GRAFANA_SERVER must use https unless it is a local server');
  }
  return { server, token, hostname: parsed.hostname };
}

function escapeRegex(value) {
  return String(value).replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
}

function replacePlaceholdersInString(value, environments) {
  const environmentPattern = environments.map(escapeRegex).join('|');
  let rendered = value;
  if (rendered.includes('__SINGLE_ENVIRONMENT__')) {
    const copies = environments.map((environment) =>
      rendered.replaceAll('__SINGLE_ENVIRONMENT__', escapeRegex(environment))
    );
    rendered = copies.length === 1 ? copies[0] : copies.map((copy) => `(${copy})`).join(' or ');
  }
  return rendered.replaceAll('__ENVIRONMENTS__', environmentPattern);
}

function mapStrings(value, callback) {
  if (typeof value === 'string') return callback(value);
  if (Array.isArray(value)) return value.map((entry) => mapStrings(entry, callback));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, mapStrings(entry, callback)])
    );
  }
  return value;
}

const DURATION_UNITS = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };

function parseDurationSeconds(value) {
  if (typeof value === 'number') return value;
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/u.exec(String(value).trim());
  if (!match) throw new Error(`Invalid duration: ${String(value)}`);
  return Number(match[1]) * DURATION_UNITS[match[2]];
}

function scaleDurationSeconds(seconds, factor, minimum = 0) {
  if (seconds === 0) return 0;
  const scaled = Math.max(1, Math.ceil(seconds / factor));
  return Math.max(minimum, scaled);
}

function scaleDurationString(value, factor, minimum = 0) {
  const seconds = parseDurationSeconds(value);
  if (seconds === 0) return '0s';
  return `${scaleDurationSeconds(seconds, factor, minimum)}s`;
}

function scaleQueryDurations(expression, factor) {
  return expression.replace(/\[(\d+(?:\.\d+)?)(ms|s|m|h|d)\]/gu, (_match, amount, unit) => {
    const seconds = Number(amount) * DURATION_UNITS[unit];
    const scaled = Math.max(1, Math.ceil(seconds / factor));
    return `[${scaled}s]`;
  });
}

function applyTimeScale(groups, factor) {
  return groups.map((group) => {
    const scaledInterval = scaleDurationSeconds(parseDurationSeconds(group.interval), factor, 10);
    return {
      ...group,
      interval: `${scaledInterval}s`,
      rules: (group.rules ?? []).map((rule) => {
        const scaledRule = {
          ...rule,
          data: (rule.data ?? []).map((query) => {
            const from = Number(query.relativeTimeRange?.from ?? 0);
            const to = Number(query.relativeTimeRange?.to ?? 0);
            const scaledModel =
              query.model && typeof query.model === 'object'
                ? {
                    ...query.model,
                    ...(typeof query.model.expr === 'string'
                      ? { expr: scaleQueryDurations(query.model.expr, factor) }
                      : {}),
                  }
                : query.model;
            return {
              ...query,
              ...(query.relativeTimeRange
                ? {
                    relativeTimeRange: {
                      from: from > 0 ? scaleDurationSeconds(from, factor) : 0,
                      to: to > 0 ? scaleDurationSeconds(to, factor) : 0,
                    },
                  }
                : {}),
              model: scaledModel,
            };
          }),
        };
        if (typeof rule.for === 'string' || typeof rule.for === 'number') {
          scaledRule.for = scaleDurationString(rule.for, factor);
        }
        if (typeof scaledRule.keep_firing_for === 'string') {
          scaledRule.keep_firing_for = scaleDurationString(scaledRule.keep_firing_for, factor);
        }
        if (rule.notification_settings) {
          const settings = { ...rule.notification_settings };
          for (const key of ['group_wait', 'group_interval', 'repeat_interval']) {
            if (typeof settings[key] === 'string') {
              settings[key] = scaleDurationString(settings[key], factor);
            }
          }
          scaledRule.notification_settings = settings;
        }
        return scaledRule;
      }),
    };
  });
}

function loadDesired({ rulesFile, templateFile, timeScale }) {
  const rulesDocument = parseYaml(readFileSync(rulesFile, 'utf8'));
  if (!rulesDocument || typeof rulesDocument !== 'object') {
    throw new Error('Rules file is not a YAML object');
  }
  if (rulesDocument.apiVersion !== 1) throw new Error('Rules file must have apiVersion: 1');
  const environments = rulesDocument.environments;
  if (
    !Array.isArray(environments) ||
    environments.length === 0 ||
    environments.some((entry) => typeof entry !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(entry))
  ) {
    throw new Error('Rules file must list at least one valid environment in environments');
  }
  if (!Array.isArray(rulesDocument.groups) || rulesDocument.groups.length === 0) {
    throw new Error('Rules file must define at least one group');
  }
  let groups = mapStrings(rulesDocument.groups, (value) =>
    replacePlaceholdersInString(value, environments)
  );
  if (timeScale !== null && timeScale !== undefined) {
    if (!Number.isFinite(timeScale) || timeScale < 1) {
      throw new Error('--time-scale must be a number greater than or equal to 1');
    }
    groups = applyTimeScale(groups, timeScale);
  }
  const template = readFileSync(templateFile, 'utf8').trim();
  if (!template.includes(`define "${TEMPLATE_NAME}"`)) {
    throw new Error(`Template file must define the "${TEMPLATE_NAME}" template`);
  }
  const muteTimes = Array.isArray(rulesDocument.muteTimes)
    ? rulesDocument.muteTimes.map((entry) => {
        if (!entry || typeof entry !== 'object' || entry.name !== MUTE_TIMING_NAME) {
          throw new Error(`Rules file may only define the "${MUTE_TIMING_NAME}" mute timing`);
        }
        if (!Array.isArray(entry.time_intervals) || entry.time_intervals.length === 0) {
          throw new Error(`Mute timing "${MUTE_TIMING_NAME}" needs time_intervals`);
        }
        return { name: MUTE_TIMING_NAME, time_intervals: entry.time_intervals };
      })
    : [];
  if (muteTimes.length !== 1) {
    throw new Error(`Rules file must define exactly one "${MUTE_TIMING_NAME}" mute timing`);
  }
  for (const group of groups) {
    if (group.folder && group.folder !== FOLDER) {
      throw new Error(`Rules file may only target the "${FOLDER}" folder`);
    }
    if (!Array.isArray(group.rules) || group.rules.length === 0) {
      throw new Error(`Rule group "${String(group.name)}" has no rules`);
    }
  }
  return { groups, template, muteTimes };
}

function buildGroupPayload(group, folderUid, folderTitle) {
  const groupName = String(group.name || folderTitle);
  const rules = group.rules.map((rule) => {
    const payload = {
      orgID: Number(rule.orgID ?? rule.orgId ?? group.orgId ?? 1),
      folderUID: folderUid,
      ruleGroup: groupName,
      uid: String(rule.uid),
      title: String(rule.title),
      condition: String(rule.condition),
      data: (rule.data ?? []).map((query) => ({
        refId: String(query.refId),
        queryType: String(query.queryType ?? ''),
        relativeTimeRange: {
          from: Number(query.relativeTimeRange?.from ?? 0),
          to: Number(query.relativeTimeRange?.to ?? 0),
        },
        datasourceUid: String(query.datasourceUid),
        model: query.model ?? {},
      })),
      noDataState: rule.noDataState,
      execErrState: rule.execErrState,
      for: String(rule.for ?? '0s'),
      annotations: rule.annotations ?? {},
      labels: rule.labels ?? {},
      isPaused: Boolean(rule.isPaused ?? false),
    };
    if (rule.keep_firing_for !== undefined) payload.keep_firing_for = rule.keep_firing_for;
    if (rule.notification_settings !== undefined) {
      payload.notification_settings = rule.notification_settings;
    }
    return payload;
  });
  return {
    title: groupName,
    folderUid,
    interval: parseDurationSeconds(group.interval),
    rules,
  };
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      result[key] = stable(value[key]);
    }
    return result;
  }
  return value;
}

function stripModelDefaults(model) {
  if (!model || typeof model !== 'object') return model ?? {};
  const copy = structuredClone(model);
  delete copy.intervalMs;
  delete copy.maxDataPoints;
  return copy;
}

function durationSeconds(value) {
  if (value === undefined || value === null || value === '') return 0;
  return parseDurationSeconds(value);
}

function canonicalRule(rule) {
  const settings = rule.notification_settings
    ? stable({
        receiver: rule.notification_settings.receiver,
        group_by: rule.notification_settings.group_by ?? [],
        group_wait: durationSeconds(rule.notification_settings.group_wait),
        group_interval: durationSeconds(rule.notification_settings.group_interval),
        repeat_interval: durationSeconds(rule.notification_settings.repeat_interval),
        mute_time_intervals: rule.notification_settings.mute_time_intervals,
        active_time_intervals: rule.notification_settings.active_time_intervals,
      })
    : null;
  return stable({
    uid: rule.uid,
    title: rule.title,
    condition: rule.condition,
    noDataState: rule.noDataState,
    execErrState: rule.execErrState,
    for: durationSeconds(rule.for),
    keep_firing_for: durationSeconds(rule.keep_firing_for),
    annotations: rule.annotations ?? {},
    labels: rule.labels ?? {},
    isPaused: Boolean(rule.isPaused ?? false),
    notification_settings: settings,
    data: (rule.data ?? []).map((query) => ({
      refId: query.refId,
      datasourceUid: query.datasourceUid,
      relativeTimeRange: {
        from: Number(query.relativeTimeRange?.from ?? 0),
        to: Number(query.relativeTimeRange?.to ?? 0),
      },
      model: stripModelDefaults(query.model),
    })),
  });
}

function canonicalGroup(group) {
  return stable({
    title: group.title,
    interval: Number(group.interval),
    rules: (group.rules ?? [])
      .map(canonicalRule)
      .sort((left, right) => String(left.uid).localeCompare(String(right.uid))),
  });
}

function canonicalMuteTime(muteTime) {
  return stable({
    name: muteTime.name,
    time_intervals: muteTime.time_intervals ?? [],
  });
}

function groupsEqual(left, right) {
  return JSON.stringify(canonicalGroup(left)) === JSON.stringify(canonicalGroup(right));
}

function createClient({ server, token }) {
  async function request(method, path, body) {
    let response;
    try {
      response = await fetch(`${server}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${method} ${path} failed: ${message.replaceAll(token, '[REDACTED]')}`);
    }
    const text = await response.text();
    let data = null;
    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      const detail =
        data && typeof data === 'object' && 'message' in data ? String(data.message) : text.trim();
      const safeDetail = detail.replaceAll(token, '[REDACTED]').slice(0, 1000);
      /** @type {any} */
      const error = new Error(
        `${method} ${path} returned HTTP ${String(response.status)}: ${safeDetail}`
      );
      error.status = response.status;
      throw error;
    }
    return { status: response.status, data };
  }
  return { request };
}

async function listFolders(client) {
  const folders = [];
  for (let page = 1; page <= 20; page += 1) {
    const { data } = await client.request('GET', `/api/folders?limit=1000&page=${String(page)}`);
    if (!Array.isArray(data)) throw new Error('Unexpected /api/folders response');
    folders.push(...data);
    if (data.length < 1000) break;
  }
  return folders;
}

async function getRuleGroup(client, folderUid, groupName) {
  const path = `/api/v1/provisioning/folder/${encodeURIComponent(folderUid)}/rule-groups/${encodeURIComponent(groupName)}`;
  try {
    const { data } = await client.request('GET', path);
    return data;
  } catch (error) {
    if (error && error.status === 404) return null;
    throw error;
  }
}

function ruleNames(rules) {
  return (rules ?? [])
    .map((rule) => `"${String(rule.title ?? rule.uid)}" (${String(rule.uid ?? 'no uid')})`)
    .join(', ');
}

async function run(options) {
  if (options.help) {
    console.log(usage());
    return 0;
  }
  if (!options.envFile) throw new Error('--env-file is required');
  const { server, token, hostname } = parseEnvFile(options.envFile);
  if (options.timeScale !== null && options.timeScale !== undefined) {
    if (!LOCAL_HOSTS.has(hostname)) {
      throw new Error('--time-scale is only allowed against a local Grafana server');
    }
  }
  const desired = loadDesired({
    rulesFile: options.rulesFile,
    templateFile: options.templateFile,
    timeScale: options.timeScale,
  });
  const client = createClient({ server, token });
  const changes = [];

  const { data: contactPoints } = await client.request(
    'GET',
    '/api/v1/provisioning/contact-points'
  );
  if (
    !Array.isArray(contactPoints) ||
    !contactPoints.some((point) => point && point.name === RECEIVER)
  ) {
    throw new Error(`Contact point "${RECEIVER}" does not exist; refusing to continue`);
  }

  const { data: templates } = await client.request('GET', '/api/v1/provisioning/templates');
  const existingTemplate = Array.isArray(templates)
    ? templates.find((entry) => entry && entry.name === TEMPLATE_NAME)
    : null;
  const templateAction = !existingTemplate
    ? 'create'
    : String(existingTemplate.template ?? '').trim() === desired.template
      ? 'unchanged'
      : 'update';
  if (templateAction !== 'unchanged') changes.push({ kind: 'template', action: templateAction });

  const { data: remoteMuteTimes } = await client.request(
    'GET',
    '/api/v1/provisioning/mute-timings'
  );
  const plannedMuteTimes = desired.muteTimes.map((muteTime) => {
    const existing = Array.isArray(remoteMuteTimes)
      ? remoteMuteTimes.find((entry) => entry && entry.name === muteTime.name)
      : null;
    const action = !existing
      ? 'create'
      : JSON.stringify(canonicalMuteTime(existing)) === JSON.stringify(canonicalMuteTime(muteTime))
        ? 'unchanged'
        : 'update';
    if (action !== 'unchanged') {
      changes.push({ kind: 'muteTime', action, name: muteTime.name });
    }
    return { muteTime, action };
  });

  const folders = await listFolders(client);
  const matchingFolders = folders.filter((folder) => folder && folder.title === FOLDER);
  const existingFolder =
    matchingFolders.find((folder) => folder.uid === FOLDER) ?? matchingFolders[0] ?? null;
  const folderAction = existingFolder ? 'unchanged' : 'create';
  if (folderAction !== 'unchanged') changes.push({ kind: 'folder', action: folderAction });
  const folderUid = existingFolder ? String(existingFolder.uid) : FOLDER;

  const plannedGroups = [];
  for (const group of desired.groups) {
    const groupName = String(group.name || FOLDER);
    const payload = buildGroupPayload(group, folderUid, FOLDER);
    const existingGroup =
      existingFolder || folderAction === 'unchanged'
        ? await getRuleGroup(client, folderUid, groupName)
        : null;
    const action = !existingGroup
      ? 'create'
      : groupsEqual(existingGroup, payload)
        ? 'unchanged'
        : 'update';
    plannedGroups.push({ groupName, payload, existingGroup, action });
    if (action !== 'unchanged') {
      changes.push({ kind: 'ruleGroup', action, groupName, rules: group.rules });
    }
  }

  const lines = [];
  if (templateAction === 'unchanged') {
    lines.push(`Template "${TEMPLATE_NAME}": unchanged`);
  } else if (options.apply) {
    lines.push(`Template "${TEMPLATE_NAME}": ${templateAction}d`);
  } else {
    lines.push(`Template "${TEMPLATE_NAME}": would ${templateAction}`);
  }
  if (folderAction === 'unchanged') {
    lines.push(`Folder "${FOLDER}": unchanged`);
  } else if (options.apply) {
    lines.push(`Folder "${FOLDER}": created`);
  } else {
    lines.push(`Folder "${FOLDER}": would create`);
  }
  for (const planned of plannedMuteTimes) {
    if (planned.action === 'unchanged') {
      lines.push(`Time interval "${planned.muteTime.name}": unchanged`);
    } else if (options.apply) {
      lines.push(`Time interval "${planned.muteTime.name}": ${planned.action}d`);
    } else {
      lines.push(`Time interval "${planned.muteTime.name}": would ${planned.action}`);
    }
  }
  for (const planned of plannedGroups) {
    if (planned.action === 'unchanged') {
      lines.push(`Rule group "${planned.groupName}": unchanged`);
    } else if (options.apply) {
      lines.push(
        `Rule group "${planned.groupName}": ${planned.action}d (${String(planned.payload.rules.length)} rules)`
      );
    } else {
      lines.push(
        `Rule group "${planned.groupName}": would ${planned.action} (${String(planned.payload.rules.length)} rules)`
      );
    }
  }

  if (changes.length === 0) {
    console.log('No changes.');
    for (const line of lines) console.log(`  ${line}`);
    return 0;
  }

  if (!options.apply) {
    console.log('Dry run: no changes written.');
    for (const line of lines) console.log(`  ${line}`);
    return 0;
  }

  let resolvedFolderUid = folderUid;
  if (folderAction === 'create') {
    const { data: createdFolder } = await client.request('POST', '/api/folders', {
      uid: FOLDER,
      title: FOLDER,
    });
    if (createdFolder && createdFolder.uid) resolvedFolderUid = String(createdFolder.uid);
  }

  if (templateAction !== 'unchanged') {
    try {
      await client.request('PUT', `/api/v1/provisioning/templates/${TEMPLATE_NAME}`, {
        template: desired.template,
      });
    } catch (error) {
      throw new Error(`Grafana rejected template "${TEMPLATE_NAME}": ${error.message}`);
    }
  }

  for (const planned of plannedMuteTimes) {
    if (planned.action === 'unchanged') continue;
    try {
      if (planned.action === 'create') {
        await client.request('POST', '/api/v1/provisioning/mute-timings', planned.muteTime);
      } else {
        await client.request(
          'PUT',
          `/api/v1/provisioning/mute-timings/${encodeURIComponent(planned.muteTime.name)}`,
          planned.muteTime
        );
      }
    } catch (error) {
      throw new Error(
        `Grafana rejected time interval "${planned.muteTime.name}": ${error.message}`
      );
    }
  }

  for (const planned of plannedGroups) {
    if (planned.action === 'unchanged') continue;
    const payload =
      resolvedFolderUid === folderUid
        ? planned.payload
        : {
            ...planned.payload,
            folderUid: resolvedFolderUid,
            rules: planned.payload.rules.map((rule) => ({
              ...rule,
              folderUID: resolvedFolderUid,
            })),
          };
    const path = `/api/v1/provisioning/folder/${encodeURIComponent(resolvedFolderUid)}/rule-groups/${encodeURIComponent(planned.groupName)}`;
    try {
      await client.request('PUT', path, payload);
    } catch (error) {
      const rule = payload.rules.length === 1 ? payload.rules[0] : null;
      const subject = rule
        ? `rule "${String(rule.title)}" (${String(rule.uid)})`
        : `rules ${ruleNames(payload.rules)}`;
      throw new Error(
        `Grafana rejected group "${planned.groupName}" (${subject}): ${error.message}`
      );
    }
  }

  console.log(`Applied ${String(changes.length)} change(s).`);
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
