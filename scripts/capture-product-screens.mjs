#!/usr/bin/env node
/**
 * Captures real ClassroomPath product screens with a fictional school, in Spanish and English.
 *
 * Serves the built SPA (`react-spa/dist`) and the OpenPath blocked page from a local server on
 * 127.0.0.1. Every API call is answered by this script; no request leaves the loopback interface.
 * The resulting WebP files live in `react-spa/public/brand/screens/{es,en}/`.
 *
 * Invoked by: `npm run brand:screens` after building `@classroompath/react-spa`.
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { chromium } from 'playwright';

const projectRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const spaDistDir = resolve(projectRoot, 'react-spa/dist');
const brandScreensDir = resolve(projectRoot, 'react-spa/public/brand/screens');
const logoMarkPath = resolve(projectRoot, 'react-spa/public/brand/classroompath-logo-mark.svg');
const extensionDir = resolve(projectRoot, 'upstream/openpath/firefox-extension');
const blockedPageEntry = resolve(extensionDir, 'src/blocked-page.ts');

const MAX_SCREEN_BYTES = 100 * 1024;
const NOW = new Date('2026-10-07T10:20:00+02:00');

const LOCALES = {
  es: {
    browserLocale: 'es-ES',
    approve: 'Aprobar',
    reject: 'Rechazar',
    allowed: 'Permitido',
    todayTitle: 'Horario de hoy',
    blockedDomain: 'juegos-gratis.example',
    data: {
      organizationName: 'IES Ejemplo',
      groups: {
        mat: 'Matemáticas 3.º ESO',
        his: 'Historia 4.º ESO',
        exa: 'Examen',
      },
      classrooms: {
        inf1: 'Informática 1',
        bib: 'Biblioteca',
        carro: 'Carro de portátiles',
      },
      reasons: {
        phet: 'Para el simulador de fracciones',
        ine: 'Datos para la tabla del ejercicio 4',
        desmos: 'Para dibujar la gráfica',
      },
      comments: {
        geogebra: 'Gráficas de funciones',
        educa: 'Aula virtual del centro',
      },
    },
  },
  en: {
    browserLocale: 'en-US',
    approve: 'Approve',
    reject: 'Reject',
    allowed: 'Allowed',
    todayTitle: "Today's schedule",
    blockedDomain: 'free-games.example',
    data: {
      organizationName: 'Example High School',
      groups: {
        mat: 'Maths Year 9',
        his: 'History Year 10',
        exa: 'Exam',
      },
      classrooms: {
        inf1: 'Computer Room 1',
        bib: 'Library',
        carro: 'Laptop cart',
      },
      reasons: {
        phet: 'For the fractions simulator',
        ine: 'Data for the table in exercise 4',
        desmos: 'To draw the graph',
      },
      comments: {
        geogebra: 'Function graphs',
        educa: 'School virtual classroom',
      },
    },
  },
};

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const FAILURES = [];

function recordFailure(message) {
  FAILURES.push(message);
}

function iso(minutes) {
  return new Date(NOW.getTime() + minutes * 60000).toISOString();
}

function buildTeacher() {
  return {
    id: 't1',
    email: 'laura.vidal@centro.example',
    name: 'Laura Vidal',
    roles: [{ role: 'teacher', groupIds: ['g-mat', 'g-his', 'g-exa'] }],
  };
}

function buildReads(localeData) {
  const teacher = buildTeacher();
  const group = (id, displayName, whitelistCount, extra = {}) => ({
    id,
    name: displayName,
    displayName,
    enabled: true,
    status: 'Active',
    whitelistCount,
    blockedSubdomainCount: 1,
    blockedPathCount: 1,
    visibility: 'private',
    ownerUserId: 't1',
    ...extra,
  });
  const groups = [
    group('g-mat', localeData.groups.mat, 14),
    group('g-his', localeData.groups.his, 11),
    group('g-exa', localeData.groups.exa, 2),
  ];
  const machines = (room, count, offline = 0) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${room}-m${index + 1}`,
      hostname: `PC-${String(index + 1).padStart(2, '0')}`,
      lastSeen: iso(index < count - offline ? -1 : -900),
      status: index < count - offline ? 'online' : 'offline',
      health:
        index < count - offline
          ? {
              status: 'HEALTHY',
              reasonCodes: [],
              firewallActive: true,
              dnsResolving: true,
              reportedAt: iso(-1),
            }
          : null,
    }));
  const room = (id, name, count, offline, groupRef, source, extra = {}) => ({
    id,
    name,
    displayName: name,
    defaultGroupId: groupRef.id,
    defaultGroupDisplayName: groupRef.displayName,
    activeGroup: source === 'manual' ? groupRef.id : null,
    activeGroupId: source === 'manual' ? groupRef.id : null,
    currentGroupId: groupRef.id,
    currentGroupDisplayName: groupRef.displayName,
    currentGroupSource: source,
    status: 'operational',
    machineCount: count,
    onlineMachineCount: count - offline,
    computerCount: count,
    machines: machines(id, count, offline),
    ...extra,
  });
  const classrooms = [
    room('inf1', localeData.classrooms.inf1, 24, 1, groups[0], 'schedule', {
      currentClass: { teacherName: teacher.name, endsAt: iso(35) },
    }),
    room('bib', localeData.classrooms.bib, 10, 2, groups[1], 'default'),
    room('carro', localeData.classrooms.carro, 15, 0, groups[1], 'default'),
  ];
  const schedule = (id, dayOfWeek, startTime, endTime, classroomId, groupRef) => ({
    id,
    classroomId,
    groupId: groupRef.id,
    groupDisplayName: groupRef.displayName,
    teacherId: 't1',
    teacherName: teacher.name,
    createdAt: iso(-90000),
    isMine: true,
    canEdit: true,
    dayOfWeek,
    startTime,
    endTime,
    recurrence: 'weekly',
  });
  const weeklySchedules = [
    schedule('w1', 1, '09:00', '10:00', 'inf1', groups[0]),
    schedule('w2', 2, '11:30', '12:30', 'carro', groups[1]),
    schedule('w3', 3, '10:00', '11:00', 'inf1', groups[0]),
    schedule('w4', 3, '12:30', '13:30', 'carro', groups[1]),
    schedule('w5', 4, '09:00', '10:00', 'inf1', groups[0]),
    schedule('w6', 5, '11:30', '12:30', 'bib', groups[1]),
  ];
  const rule = (index, type, value, comment = null) => ({
    id: `r${index}`,
    groupId: 'g-mat',
    type,
    value,
    enabled: true,
    comment,
    createdAt: iso(-index * 1500),
    expiresAt: null,
    untilClassEnds: false,
  });
  const rules = [
    rule(1, 'whitelist', 'geogebra.org', localeData.comments.geogebra),
    rule(2, 'whitelist', 'wikipedia.org'),
    rule(3, 'whitelist', 'desmos.com'),
    rule(4, 'whitelist', 'educa.example', localeData.comments.educa),
    rule(5, 'whitelist', 'khanacademy.org'),
    rule(6, 'whitelist', 'wolframalpha.com'),
  ];
  const request = (index, status, domain, reason, host, minutes) => ({
    id: `q${index}`,
    domain,
    reason,
    requesterEmail: null,
    groupId: 'g-mat',
    source: 'firefox-extension',
    machineHostname: host,
    originHost: 'educa.example',
    blockCause: { kind: 'not_allowed' },
    access:
      status === 'approved'
        ? { state: 'allowed', rules: [domain], expiresAt: null, untilClassEnds: false }
        : { state: 'none', rules: [], expiresAt: null, untilClassEnds: false },
    classDurationAvailable: true,
    status,
    createdAt: iso(minutes),
    updatedAt: iso(minutes),
    resolvedAt: status === 'pending' ? null : iso(minutes + 1),
    resolvedBy: status === 'pending' ? null : teacher.name,
  });
  const requests = [
    request(1, 'pending', 'phet.colorado.edu', localeData.reasons.phet, 'PC-07', -2),
    request(2, 'pending', 'ine.es', localeData.reasons.ine, 'PC-15', -6),
    request(3, 'approved', 'desmos.com', localeData.reasons.desmos, 'PC-03', -25),
  ];
  const onboardingStatus = {
    hasMembership: true,
    isWaiting: false,
    organization: { id: 'o1', name: localeData.organizationName, role: 'teacher' },
    pendingInvitation: null,
    platformAdmin: false,
    billing: {
      hasActiveEntitlement: true,
      source: 'stripe',
      status: 'active',
      productKind: 'annual',
      classroomLimit: 30,
      currentPeriodEnd: iso(400000),
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      expiresAt: null,
    },
    policy: { allowSelfServiceOrgs: true, allowOrgDirectory: false, billingMode: 'stripe' },
  };

  const byInput = (list) => (input) =>
    list.filter(
      (item) =>
        (input.status === undefined || item.status === input.status) &&
        (input.type === undefined || item.type === input.type) &&
        (input.enabled === undefined || item.enabled === input.enabled)
    );

  return {
    teacher,
    reads: {
      'onboarding.status': () => onboardingStatus,
      'auth.me': () => ({ user: teacher }),
      'auth.refresh': () => ({ user: teacher }),
      'classrooms.list': () => classrooms,
      'classrooms.getVmInternet': (input) => ({
        classroomId: typeof input.classroomId === 'string' ? input.classroomId : 'inf1',
        blockedByDefault: false,
        allowedUntil: null,
        effective: 'allowed',
        classActive: true,
        classEndAvailable: true,
        machines: {
          total: 24,
          blocked: 0,
          allowed: 24,
          withoutVirtualBox: 0,
          pending: [],
          failed: [],
          unconfirmed: 0,
        },
      }),
      'classrooms.listExemptions': () => ({ exemptions: [] }),
      'classrooms.listFavorites': () => ({ classroomIds: ['inf1'] }),
      'classrooms.listApprovedApps': () => [],
      'classrooms.listAppRequests': () => [],
      'schedules.listMine': () => ({ schedules: weeklySchedules, oneOffSchedules: [] }),
      'schedules.getByClassroom': () => ({
        schedules: weeklySchedules.filter((entry) => entry.classroomId === 'inf1'),
        oneOffSchedules: [],
      }),
      'groups.list': () => groups,
      'groups.libraryList': () => [],
      'groups.deletionStatus': () => ({ canDelete: true, usages: [] }),
      'groups.listRules': byInput(rules),
      'groups.listRulesPaginated': (input) => ({
        rules: byInput(rules)(input),
        total: rules.length,
      }),
      'groups.listRulesGrouped': () => ({
        groups: rules.map((item) => ({ root: item.value, rules: [item], status: 'allowed' })),
        totalGroups: rules.length,
        totalRules: rules.length,
      }),
      'requests.list': byInput(requests),
      'requests.stats': () => ({ total: 3, pending: 2, approved: 1, rejected: 0 }),
      'requests.listGroups': () =>
        groups.map((groupItem) => ({
          id: groupItem.id,
          name: groupItem.displayName,
          path: groupItem.id,
          ownerUserId: 't1',
          ownerName: teacher.name,
        })),
      'push.getStatus': () => ({ pushEnabled: false, subscriptions: [] }),
      'pendingUsers.list': () => [],
      'templates.list': () => [],
    },
  };
}

async function compileBlockedPage() {
  try {
    const result = await build({
      entryPoints: [blockedPageEntry],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      write: false,
      logLevel: 'silent',
    });
    const output = result.outputFiles?.[0]?.text;
    if (!output) {
      throw new Error('esbuild did not produce output');
    }
    return output;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    recordFailure(`Could not compile blocked-page.ts in memory: ${message}`);
    return '';
  }
}

function contentTypeFor(filePath) {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

async function serveFile(res, baseDir, relativePath) {
  const filePath = resolve(baseDir, `.${relativePath}`);
  if (filePath !== baseDir && !filePath.startsWith(baseDir + sep)) {
    res.writeHead(403).end();
    return;
  }

  try {
    const fileInfo = await stat(filePath);
    if (!fileInfo.isFile()) {
      res.writeHead(404).end();
      return;
    }
    const data = await readFile(filePath);
    res.writeHead(200, { 'content-type': contentTypeFor(filePath) }).end(data);
  } catch {
    res.writeHead(404).end();
  }
}

async function startLocalServer(blockedPageBundle) {
  const server = createServer(async (request, response) => {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }

    if (pathname === '/dist/blocked-page.js') {
      response
        .writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' })
        .end(blockedPageBundle);
      return;
    }

    if (
      pathname.startsWith('/blocked/') ||
      pathname.startsWith('/icons/') ||
      pathname.startsWith('/_locales/')
    ) {
      await serveFile(response, extensionDir, pathname);
      return;
    }

    const candidate = resolve(spaDistDir, `.${pathname}`);
    if (candidate !== spaDistDir && !candidate.startsWith(spaDistDir + sep)) {
      response.writeHead(403).end();
      return;
    }

    if (existsSync(candidate)) {
      try {
        const fileInfo = await stat(candidate);
        if (fileInfo.isFile()) {
          await serveFile(response, spaDistDir, pathname);
          return;
        }
      } catch {
        // Fall through to the SPA shell check below.
      }
    }

    if (extname(pathname) === '') {
      await serveFile(response, spaDistDir, '/index.html');
      return;
    }

    response.writeHead(404).end();
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => resolveListen(undefined));
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Could not determine the local server port');
  }
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function createRequestRouter(origin, reads) {
  return async function routeLocal(route) {
    const request = route.request();
    const url = new URL(request.url());

    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      await route.continue();
      return;
    }

    if (url.origin === origin) {
      if (url.pathname.includes('/trpc/')) {
        const prefix = url.pathname.includes('/cp/trpc/') ? '/cp/trpc/' : '/trpc/';
        const names = url.pathname.split(prefix)[1].split(',');
        const batch = url.searchParams.get('batch') === '1';
        let input = {};
        try {
          input = JSON.parse(url.searchParams.get('input') ?? '{}');
        } catch {
          input = {};
        }
        const body = names.map((name, index) => {
          const reader = reads[name];
          if (!reader) {
            recordFailure(`No mock data for procedure: ${name}`);
            return { result: { data: null } };
          }
          try {
            return {
              result: { data: reader((batch ? input[String(index)] : input) ?? {}) },
            };
          } catch (error) {
            recordFailure(`Mock data failed for procedure ${name}: ${String(error)}`);
            return { result: { data: null } };
          }
        });
        await route.fulfill({ json: batch ? body : body[0] });
        return;
      }

      if (url.pathname.startsWith('/api/config')) {
        await route.fulfill({ json: {} });
        return;
      }

      await route.continue();
      return;
    }

    if (url.hostname === 'accounts.google.com') {
      await route.abort();
      return;
    }

    recordFailure(`Blocked external request: ${request.method()} ${url.origin}${url.pathname}`);
    await route.abort();
  };
}

async function openPanelPage(browser, origin, locale, routeLocal, path, viewport, data) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 2,
    locale: LOCALES[locale].browserLocale,
    timezoneId: 'Europe/Madrid',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await page.route('**/*', routeLocal);
  await page.addInitScript(
    ({ user, activeLocale }) => {
      localStorage.setItem('openpath_access_token', 'cookie-session');
      localStorage.setItem('openpath_user', JSON.stringify(user));
      localStorage.setItem('openpath.locale', activeLocale);
    },
    { user: data.teacher, activeLocale: locale }
  );
  await page.goto(`${origin}${path}`, { waitUntil: 'load' });
  await page.addStyleTag({
    content: '*:not(.font-mono):not(code){font-family:Inter,system-ui,sans-serif !important}',
  });
  return { context, page };
}

async function waitForText(page, text) {
  try {
    await page
      .getByText(text, { exact: false })
      .first()
      .waitFor({ state: 'visible', timeout: 10000 });
  } catch {
    recordFailure(`Expected text did not appear: ${text}`);
  }
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
}

async function findTextClip(page, texts, options = {}) {
  const pad = options.pad ?? 0;
  const maxHeight = options.maxHeight ?? 2000;
  const clip = await page.evaluate(
    ({ wantedTexts, margin, maxHeightPx }) => {
      const hasText = (element) =>
        wantedTexts.every(
          (text) =>
            element.textContent?.includes(text) ||
            [...element.querySelectorAll('[aria-label],[title]')].some((node) =>
              `${node.getAttribute('aria-label') ?? ''} ${node.getAttribute('title') ?? ''}`.includes(
                text
              )
            )
        );
      let best = null;
      for (const element of document.querySelectorAll('main *')) {
        const box = element.getBoundingClientRect();
        if (
          box.width > 200 &&
          box.height > 40 &&
          hasText(element) &&
          (!best || box.width * box.height < best.area)
        ) {
          best = { area: box.width * box.height, box };
        }
      }
      if (!best) {
        return null;
      }
      const box = best.box;
      return {
        x: box.x - margin,
        y: box.y + window.scrollY - margin,
        width: box.width + 2 * margin,
        height: Math.min(box.height + 2 * margin, maxHeightPx),
      };
    },
    { wantedTexts: texts, margin: pad, maxHeightPx: maxHeight }
  );
  if (!clip) {
    recordFailure(`Crop not found for texts: ${texts.join(', ')}`);
  }
  return clip;
}

async function findFirstRowsClip(page, statusLabel) {
  const clip = await page.evaluate((label) => {
    const rows = [...document.querySelectorAll('table tbody tr')].slice(0, 4);
    if (rows.length < 4) {
      return null;
    }
    const firstBox = rows[0].getBoundingClientRect();
    const lastBox = rows[3].getBoundingClientRect();
    const statusPill = [...rows[0].querySelectorAll('span')].find(
      (span) => span.textContent?.trim() === label
    );
    const statusBox = (statusPill ?? rows[0].children[2])?.getBoundingClientRect();
    if (!statusBox) {
      return null;
    }
    const left = firstBox.x;
    const width = Math.max(310, Math.ceil(statusBox.x + statusBox.width + 10 - left));
    return {
      x: left,
      y: firstBox.y + window.scrollY,
      width,
      height: Math.round(lastBox.y + lastBox.height - firstBox.y),
    };
  }, statusLabel);
  if (!clip) {
    recordFailure('Crop not found for the first four allowed sites rows');
  }
  return clip;
}

let converterPage = null;

async function convertPngToWebp(pngBuffer) {
  if (!converterPage) {
    throw new Error('WebP converter page is not ready');
  }
  return converterPage.evaluate(async (pngBase64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${pngBase64}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not create a 2D canvas context');
    }
    context.drawImage(image, 0, 0);
    const webpUrl = canvas.toDataURL('image/webp', 0.9);
    if (!webpUrl.startsWith('data:image/webp')) {
      throw new Error('Chromium did not encode the screenshot as WebP');
    }
    return webpUrl.slice(webpUrl.indexOf(',') + 1);
  }, pngBuffer.toString('base64'));
}

async function saveScreenshotAsWebp(page, screenshotOptions, outputPath) {
  const pngBuffer = await page.screenshot({ type: 'png', ...screenshotOptions });
  const base64 = await convertPngToWebp(pngBuffer);
  const webpBuffer = Buffer.from(base64, 'base64');
  await writeFile(outputPath, webpBuffer);
  return webpBuffer.length;
}

async function captureSpaScreens(browser, origin, locale, routeLocal, localeConfig) {
  const screensDir = join(brandScreensDir, locale);
  await mkdir(screensDir, { recursive: true });
  const { data } = localeConfig;

  const teacher = await openPanelPage(
    browser,
    origin,
    locale,
    routeLocal,
    '/',
    { width: 600, height: 900 },
    { teacher: buildTeacher() }
  );
  try {
    await waitForText(teacher.page, LOCALES[locale].todayTitle);
    const size = await saveScreenshotAsWebp(
      teacher.page,
      { clip: { x: 0, y: 0, width: 600, height: 430 } },
      join(screensDir, 'teacher-panel.webp')
    );
    console.log(`wrote ${locale}/teacher-panel.webp (${size} bytes)`);
  } finally {
    await teacher.context.close();
  }

  const requests = await openPanelPage(
    browser,
    origin,
    locale,
    routeLocal,
    '/domain-requests',
    { width: 460, height: 1500 },
    { teacher: buildTeacher() }
  );
  try {
    await waitForText(requests.page, 'phet.colorado.edu');
    const clip = await findTextClip(requests.page, [
      'phet.colorado.edu',
      'PC-07',
      localeConfig.approve,
      localeConfig.reject,
    ]);
    if (clip) {
      const size = await saveScreenshotAsWebp(
        requests.page,
        { clip, fullPage: true },
        join(screensDir, 'request.webp')
      );
      console.log(`wrote ${locale}/request.webp (${size} bytes)`);
    }
  } finally {
    await requests.context.close();
  }

  const policies = await openPanelPage(
    browser,
    origin,
    locale,
    routeLocal,
    '/policies/g-mat',
    { width: 1040, height: 1500 },
    { teacher: buildTeacher() }
  );
  try {
    await waitForText(policies.page, 'geogebra.org');
    await policies.page.getByText('wolframalpha.com').first().waitFor({ state: 'visible' });
    const clip = await findFirstRowsClip(policies.page, localeConfig.allowed);
    if (clip) {
      const size = await saveScreenshotAsWebp(
        policies.page,
        { clip, fullPage: true },
        join(screensDir, 'allowed-sites.webp')
      );
      console.log(`wrote ${locale}/allowed-sites.webp (${size} bytes)`);
    }
  } finally {
    await policies.context.close();
  }

  const classrooms = await openPanelPage(
    browser,
    origin,
    locale,
    routeLocal,
    '/classrooms',
    { width: 520, height: 1500 },
    { teacher: buildTeacher() }
  );
  try {
    await waitForText(classrooms.page, data.classrooms.inf1);
    const clip = await findTextClip(classrooms.page, [
      data.classrooms.inf1,
      data.classrooms.bib,
      data.classrooms.carro,
    ]);
    if (clip) {
      const size = await saveScreenshotAsWebp(
        classrooms.page,
        { clip, fullPage: true },
        join(screensDir, 'classrooms.webp')
      );
      console.log(`wrote ${locale}/classrooms.webp (${size} bytes)`);
    }
  } finally {
    await classrooms.context.close();
  }
}

async function screenshotBlockedPage(page, locale, name, options) {
  const size = await saveScreenshotAsWebp(page, options, join(brandScreensDir, locale, name));
  console.log(`wrote ${locale}/${name} (${size} bytes)`);
}

async function captureBlockedScreens(browser, origin, locale, routeLocal, messages, logoMarkSvg) {
  await mkdir(join(brandScreensDir, locale), { recursive: true });
  const config = LOCALES[locale];

  const context = await browser.newContext({
    viewport: { width: 1100, height: 760 },
    deviceScaleFactor: 2,
    locale: config.browserLocale,
    timezoneId: 'Europe/Madrid',
    serviceWorkers: 'block',
  });
  const page = await context.newPage();
  await page.route('**/*', routeLocal);
  await page.addInitScript(
    ({ localeMessages, uiLanguage }) => {
      const runtime = {
        sendMessage: async () => ({ success: false }),
        getManifest: () => ({ version: '2' }),
        sendNativeMessage: async () => ({}),
        getURL: (path) => `/${path}`,
      };
      const i18n = {
        getMessage: (key, substitutions) => {
          let text = localeMessages[key]?.message ?? '';
          [].concat(substitutions ?? []).forEach((value, index) => {
            text = text.replaceAll(`$${index + 1}`, value);
          });
          return text;
        },
        getUILanguage: () => uiLanguage,
      };
      globalThis.browser = globalThis.chrome = {
        runtime,
        i18n,
        storage: {
          local: {
            get: async () => ({}),
            set: async () => {},
          },
        },
      };
    },
    { localeMessages: messages, uiLanguage: locale }
  );

  const query = new URLSearchParams({
    domain: config.blockedDomain,
    blockedUrl: `https://${config.blockedDomain}/`,
    error: 'NS_ERROR_UNKNOWN_HOST',
    origin: 'educa.example',
  });
  try {
    await page.goto(`${origin}/blocked/blocked.html?${query.toString()}`, { waitUntil: 'load' });
    await page.waitForTimeout(800);
    await page.evaluate(
      ({ svg }) => {
        const name = document.getElementById('brand-name');
        const logo = document.getElementById('brand-logo');
        if (name) {
          name.textContent = 'ClassroomPath';
        }
        if (logo instanceof HTMLImageElement) {
          logo.src = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
        }
      },
      { svg: logoMarkSvg }
    );
    await page.addStyleTag({ content: '*{font-family:Inter,sans-serif !important}' });
    await page.waitForTimeout(300);

    await screenshotBlockedPage(page, locale, 'blocked-page.webp', {});
    await page.setViewportSize({ width: 430, height: 700 });
    await page.waitForTimeout(200);
    await screenshotBlockedPage(page, locale, 'blocked-page-narrow.webp', { fullPage: true });
  } finally {
    await context.close();
  }
}

async function main() {
  if (!existsSync(join(spaDistDir, 'index.html'))) {
    console.error(
      'Missing react-spa/dist. Build the app with: npm run build --workspace=@classroompath/react-spa'
    );
    process.exitCode = 1;
    return;
  }

  const blockedPageBundle = await compileBlockedPage();
  const { server, origin } = await startLocalServer(blockedPageBundle);
  const browser = await chromium.launch();
  const converterContext = await browser.newContext({ viewport: { width: 10, height: 10 } });
  converterPage = await converterContext.newPage();

  try {
    const logoMarkSvg = await readFile(logoMarkPath, 'utf8');
    for (const locale of Object.keys(LOCALES)) {
      const localeConfig = LOCALES[locale];
      const { teacher, reads } = buildReads(localeConfig.data);
      const routeLocal = createRequestRouter(origin, reads);
      await captureSpaScreens(browser, origin, locale, routeLocal, {
        ...localeConfig,
        teacher,
      });

      const messages = JSON.parse(
        await readFile(resolve(extensionDir, `_locales/${locale}/messages.json`), 'utf8')
      );
      await captureBlockedScreens(browser, origin, locale, routeLocal, messages, logoMarkSvg);
    }
  } finally {
    await converterContext.close();
    await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }

  const files = [];
  for (const locale of Object.keys(LOCALES)) {
    for (const name of [
      'teacher-panel.webp',
      'request.webp',
      'allowed-sites.webp',
      'classrooms.webp',
      'blocked-page.webp',
      'blocked-page-narrow.webp',
    ]) {
      files.push(join(brandScreensDir, locale, name));
    }
  }
  for (const filePath of files) {
    try {
      const info = await stat(filePath);
      if (info.size > MAX_SCREEN_BYTES) {
        recordFailure(
          `Screen exceeds 100 KB: ${filePath} (${info.size} bytes, max ${MAX_SCREEN_BYTES})`
        );
      }
    } catch {
      recordFailure(`Missing screen: ${filePath}`);
    }
  }

  if (FAILURES.length > 0) {
    for (const failure of FAILURES) {
      console.error(`Error: ${failure}`);
    }
    process.exitCode = 1;
  }
}

await main();
