export const CLASSROOMPATH_BRAND_ASSETS = {
  favicon: '/brand/classroompath-favicon-512.png',
  logoHorizontal: '/brand/classroompath-logo-horizontal.svg',
  logoMark: '/brand/classroompath-logo-mark.svg',
  windowsIcon: '/brand/classroompath.ico',
  ogCover: '/brand/classroompath-og-cover.png',
} as const;

export type ClassroomPathProductScreenKey =
  | 'teacherPanel'
  | 'request'
  | 'allowedSites'
  | 'classrooms'
  | 'blockedPage'
  | 'blockedPageNarrow';

export interface ClassroomPathProductScreen {
  src: string;
  width: number;
  height: number;
}

export const CLASSROOMPATH_PRODUCT_SCREENS: Record<
  'es' | 'en',
  Record<ClassroomPathProductScreenKey, ClassroomPathProductScreen>
> = {
  es: {
    teacherPanel: {
      src: '/brand/screens/es/teacher-panel.webp',
      width: 1200,
      height: 860,
    },
    request: {
      src: '/brand/screens/es/request.webp',
      width: 824,
      height: 532,
    },
    allowedSites: {
      src: '/brand/screens/es/allowed-sites.webp',
      width: 620,
      height: 424,
    },
    classrooms: {
      src: '/brand/screens/es/classrooms.webp',
      width: 944,
      height: 552,
    },
    blockedPage: {
      src: '/brand/screens/es/blocked-page.webp',
      width: 2200,
      height: 1520,
    },
    blockedPageNarrow: {
      src: '/brand/screens/es/blocked-page-narrow.webp',
      width: 860,
      height: 1594,
    },
  },
  en: {
    teacherPanel: {
      src: '/brand/screens/en/teacher-panel.webp',
      width: 1200,
      height: 860,
    },
    request: {
      src: '/brand/screens/en/request.webp',
      width: 824,
      height: 532,
    },
    allowedSites: {
      src: '/brand/screens/en/allowed-sites.webp',
      width: 620,
      height: 424,
    },
    classrooms: {
      src: '/brand/screens/en/classrooms.webp',
      width: 944,
      height: 552,
    },
    blockedPage: {
      src: '/brand/screens/en/blocked-page.webp',
      width: 2200,
      height: 1520,
    },
    blockedPageNarrow: {
      src: '/brand/screens/en/blocked-page-narrow.webp',
      width: 860,
      height: 1536,
    },
  },
};

/** Shown when the server does not configure BRAND_NAME / BRAND_LOGO_URL. */
export const CLASSROOMPATH_BRANDING = {
  name: 'ClassroomPath',
  logoUrl: CLASSROOMPATH_BRAND_ASSETS.logoMark,
} as const;
