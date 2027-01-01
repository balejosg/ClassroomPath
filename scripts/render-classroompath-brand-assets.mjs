/**
 * Renders ClassroomPath brand assets: logo SVGs and favicon from source SVGs, plus the social
 * share cover from the Spanish product screenshots, using Playwright Chromium.
 *
 * Invoked by: developer CLI when brand assets change. The share cover requires the captures from
 * `npm run brand:screens`.
 * Usage: node scripts/render-classroompath-brand-assets.mjs
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brandDir = resolve(projectRoot, 'react-spa/public/brand');
const screensDir = resolve(brandDir, 'screens/es');

const slate = '#0f172a';
const slateMuted = '#334155';
const blue = '#2563eb';
const blueSoft = '#dbeafe';
const teal = '#0f9488';
const tealSoft = '#ccfbf1';
const offWhite = '#f8fafc';
const green = '#22c55e';

function logoMarkSvg(width = 128, height = 128) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 128 128" fill="none">
  <rect x="12" y="14" width="104" height="100" rx="26" fill="${offWhite}"/>
  <rect x="23" y="27" width="34" height="26" rx="8" fill="${blueSoft}"/>
  <rect x="65" y="27" width="40" height="26" rx="8" fill="#e0f2fe"/>
  <rect x="23" y="62" width="40" height="38" rx="10" fill="${tealSoft}"/>
  <rect x="71" y="62" width="34" height="38" rx="10" fill="#e2e8f0"/>
  <path d="M31 91C45 77 55 70 70 68C85 66 94 55 102 38" stroke="${teal}" stroke-width="10" stroke-linecap="round"/>
  <path d="M31 91C45 77 55 70 70 68C85 66 94 55 102 38" stroke="${offWhite}" stroke-width="4" stroke-linecap="round" opacity=".75"/>
  <circle cx="31" cy="91" r="9" fill="${blue}"/>
  <circle cx="102" cy="38" r="9" fill="${green}"/>
  <path d="M42 45H49M79 45H92M37 82H50M84 82H94" stroke="${slateMuted}" stroke-width="4" stroke-linecap="round" opacity=".5"/>
</svg>`;
}

function horizontalLogoSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="128" viewBox="0 0 560 128" fill="none">
  ${logoMarkSvg(128, 128).replace('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128" fill="none">', '<g>').replace('</svg>', '</g>')}
  <text x="152" y="75" fill="${slate}" font-family="Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif" font-size="46" font-weight="760" letter-spacing="0">ClassroomPath</text>
  <path d="M154 94H414" stroke="${teal}" stroke-width="6" stroke-linecap="round"/>
</svg>`;
}

function faviconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 128 128" fill="none">
  <rect x="8" y="8" width="112" height="112" rx="30" fill="${slate}"/>
  <rect x="23" y="27" width="34" height="26" rx="8" fill="#e0f2fe"/>
  <rect x="65" y="27" width="40" height="26" rx="8" fill="${blueSoft}"/>
  <rect x="23" y="62" width="40" height="38" rx="10" fill="${tealSoft}"/>
  <rect x="71" y="62" width="34" height="38" rx="10" fill="#f1f5f9"/>
  <path d="M31 91C45 77 55 70 70 68C85 66 94 55 102 38" stroke="${teal}" stroke-width="11" stroke-linecap="round"/>
  <path d="M31 91C45 77 55 70 70 68C85 66 94 55 102 38" stroke="${offWhite}" stroke-width="4" stroke-linecap="round" opacity=".78"/>
  <circle cx="31" cy="91" r="9" fill="${blue}"/>
  <circle cx="102" cy="38" r="9" fill="${green}"/>
</svg>`;
}

async function renderPng(page, fileName, svg, width, height, { transparent = false } = {}) {
  await page.setViewportSize({ width, height });
  await page.setContent(
    `<!doctype html><html><head><style>html,body,#asset{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent}svg{display:block;width:${width}px;height:${height}px}</style></head><body><div id="asset">${svg}</div></body></html>`,
    { waitUntil: 'load' }
  );
  await page.screenshot({
    path: resolve(brandDir, fileName),
    fullPage: false,
    omitBackground: transparent,
  });
}

async function toDataUrl(filePath, mimeType) {
  const data = await readFile(filePath);
  return `data:${mimeType};base64,${data.toString('base64')}`;
}

const windowBar =
  '<div style="display:flex;gap:6px;align-items:center;padding:10px 14px;background:#e2e8f0"><i style="width:10px;height:10px;border-radius:9px;background:#94a3b8"></i><i style="width:10px;height:10px;border-radius:9px;background:#cbd5e1"></i><i style="width:10px;height:10px;border-radius:9px;background:#cbd5e1"></i></div>';

function buildShareScene(teacherPanelUrl, requestUrl) {
  return `<div style="position:relative;padding-bottom:56px">
    <div style="border-radius:16px;overflow:hidden;box-shadow:0 30px 60px -15px rgba(2,6,23,.7);background:#f8fafc;width:92%">${windowBar}
      <img src="${teacherPanelUrl}" alt="" style="display:block;width:100%;height:400px;object-fit:cover;object-position:top center">
    </div>
    <img src="${requestUrl}" alt="" style="position:absolute;right:0;bottom:0;width:58%;border-radius:12px;box-shadow:0 24px 50px -12px rgba(2,6,23,.65);max-width:none">
  </div>`;
}

async function main() {
  await mkdir(brandDir, { recursive: true });

  await writeFile(resolve(brandDir, 'classroompath-logo-mark.svg'), logoMarkSvg(), 'utf8');
  await writeFile(
    resolve(brandDir, 'classroompath-logo-horizontal.svg'),
    horizontalLogoSvg(),
    'utf8'
  );

  const [logoUrl, teacherPanelUrl, requestUrl] = await Promise.all([
    toDataUrl(resolve(brandDir, 'classroompath-logo-mark.svg'), 'image/svg+xml'),
    toDataUrl(resolve(screensDir, 'teacher-panel.webp'), 'image/webp'),
    toDataUrl(resolve(screensDir, 'request.webp'), 'image/webp'),
  ]);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 512, height: 512 } });

    await renderPng(page, 'classroompath-favicon-512.png', faviconSvg(), 512, 512, {
      transparent: true,
    });

    await page.setViewportSize({ width: 1200, height: 630 });
    await page.setContent(`<!doctype html><html><body style="margin:0;width:1200px;height:630px;overflow:hidden;background:#0f172a;color:#fff;font-family:Inter,sans-serif;display:flex;align-items:center">
      <div style="width:540px;padding-left:72px;box-sizing:border-box">
        <div style="display:flex;align-items:center;gap:16px;font-size:34px;font-weight:600"><img src="${logoUrl}" alt="" style="width:68px;height:68px">ClassroomPath</div>
        <div style="font-size:50px;line-height:1.12;font-weight:600;letter-spacing:-.02em;margin-top:40px">Decide qué Internet entra en cada aula</div>
      </div>
      <div style="width:590px;margin-left:36px">${buildShareScene(teacherPanelUrl, requestUrl)}</div>
    </body></html>`);
    await page.waitForFunction(() =>
      [...document.images].every((image) => image.complete && image.naturalWidth > 0)
    );
    await page.waitForTimeout(150);
    await page.screenshot({ path: resolve(brandDir, 'classroompath-og-cover.png') });
  } finally {
    await browser.close();
  }
}

await main();
