export const CLASSROOMPATH_BRAND_ASSETS = {
  authHero: '/brand/classroompath-auth-hero.png',
  favicon: '/brand/classroompath-favicon-512.png',
  logoHorizontal: '/brand/classroompath-logo-horizontal.svg',
  logoMark: '/brand/classroompath-logo-mark.svg',
  ogCover: '/brand/classroompath-og-cover.png',
  onboardingGovernance: '/brand/classroompath-onboarding-governance.png',
  waitingRoom: '/brand/classroompath-waiting-room.png',
} as const;

/** Shown when the server does not configure BRAND_NAME / BRAND_LOGO_URL. */
export const CLASSROOMPATH_BRANDING = {
  name: 'ClassroomPath',
  logoUrl: CLASSROOMPATH_BRAND_ASSETS.logoMark,
} as const;
