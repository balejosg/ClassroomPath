import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CLASSROOMPATH_BRAND_ASSETS, CLASSROOMPATH_PRODUCT_SCREENS } from '../brand-assets';

const publicDir = resolve(__dirname, '../../public');

function publicFile(publicPath: string): string {
  return resolve(publicDir, publicPath.replace(/^\//, ''));
}

function readPngSize(publicPath: string): { width: number; height: number } {
  const buffer = readFileSync(publicFile(publicPath));
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');

  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function readWebpSize(publicPath: string): { width: number; height: number } {
  const buffer = readFileSync(publicFile(publicPath));
  expect(buffer.subarray(0, 4).toString('ascii')).toBe('RIFF');
  expect(buffer.subarray(8, 12).toString('ascii')).toBe('WEBP');

  const chunk = buffer.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
    };
  }
  if (chunk === 'VP8 ') {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === 'VP8L') {
    const packed = buffer.readUInt32LE(21);
    return {
      width: (packed & 0x3fff) + 1,
      height: ((packed >> 14) & 0x3fff) + 1,
    };
  }
  throw new Error(`Unsupported WebP chunk: ${chunk}`);
}

describe('ClassroomPath brand assets', () => {
  it('keeps the planned public assets available under /brand', () => {
    for (const assetPath of Object.values(CLASSROOMPATH_BRAND_ASSETS)) {
      expect(statSync(publicFile(assetPath)).size).toBeGreaterThan(800);
    }

    expect(readFileSync(publicFile(CLASSROOMPATH_BRAND_ASSETS.logoMark), 'utf8')).toContain('<svg');
    expect(readFileSync(publicFile(CLASSROOMPATH_BRAND_ASSETS.logoHorizontal), 'utf8')).toContain(
      'ClassroomPath'
    );
  });

  it('renders generated PNG assets at their planned dimensions', () => {
    expect(readPngSize(CLASSROOMPATH_BRAND_ASSETS.favicon)).toEqual({
      width: 512,
      height: 512,
    });
    expect(readPngSize(CLASSROOMPATH_BRAND_ASSETS.ogCover)).toEqual({
      width: 1200,
      height: 630,
    });
  });

  it('no longer ships the three removed illustrations', () => {
    expect(Object.keys(CLASSROOMPATH_BRAND_ASSETS)).not.toContain('authHero');
    expect(Object.keys(CLASSROOMPATH_BRAND_ASSETS)).not.toContain('onboardingGovernance');
    expect(Object.keys(CLASSROOMPATH_BRAND_ASSETS)).not.toContain('waitingRoom');

    for (const removedFile of [
      'classroompath-auth-hero.png',
      'classroompath-onboarding-governance.png',
      'classroompath-waiting-room.png',
    ]) {
      expect(existsSync(resolve(publicDir, 'brand', removedFile))).toBe(false);
    }
  });

  it('ships every product screen in Spanish and English as WebP under 100 KB', () => {
    for (const locale of ['es', 'en'] as const) {
      for (const [screenName, screen] of Object.entries(CLASSROOMPATH_PRODUCT_SCREENS[locale])) {
        expect(screen.src).toMatch(new RegExp(`^/brand/screens/${locale}/[a-z-]+\\.webp$`));
        expect(statSync(publicFile(screen.src)).size).toBeLessThanOrEqual(100 * 1024);
        expect(readWebpSize(screen.src), `${locale}/${screenName}`).toEqual({
          width: screen.width,
          height: screen.height,
        });
      }
    }
  });

  it('wires favicon, app icon, and social cover metadata to the brand assets', () => {
    const indexHtml = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
    const manifest = JSON.parse(
      readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8')
    ) as {
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(indexHtml).toContain(`href="${CLASSROOMPATH_BRAND_ASSETS.logoMark}"`);
    expect(indexHtml).toContain(`href="${CLASSROOMPATH_BRAND_ASSETS.favicon}"`);
    expect(indexHtml).toContain(`content="${CLASSROOMPATH_BRAND_ASSETS.ogCover}"`);
    expect(manifest.icons).toContainEqual({
      src: CLASSROOMPATH_BRAND_ASSETS.favicon,
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any maskable',
    });
  });
});
