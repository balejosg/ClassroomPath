/**
 * Per-classroom prices still used by the online payment catalog. Online
 * payment is switched off; these values move to the per-school plans when it
 * is rebuilt.
 */
export type LegacyStripePricingTier = {
  minClassrooms: number;
  maxClassrooms: number | null;
  pricePerClassroomPerYear: number;
  rangeLabel: string;
  tagline: string;
};

export type LegacyStripeOnboardingTier = {
  minClassrooms: number;
  maxClassrooms: number | null;
  oneTimeFee: number | null;
  rangeLabel: string;
};

export const LEGACY_STRIPE_ANNUAL_TIERS: readonly LegacyStripePricingTier[] = [
  {
    minClassrooms: 1,
    maxClassrooms: 10,
    pricePerClassroomPerYear: 55,
    rangeLabel: '1-10 aulas',
    tagline: 'Para primeros despliegues o un espacio docente con equipos del centro.',
  },
  {
    minClassrooms: 11,
    maxClassrooms: 25,
    pricePerClassroomPerYear: 45,
    rangeLabel: '11-25 aulas',
    tagline: 'El tramo más común para centros que ya quieren una política de aula estable.',
  },
  {
    minClassrooms: 26,
    maxClassrooms: 50,
    pricePerClassroomPerYear: 37,
    rangeLabel: '26-50 aulas',
    tagline: 'Pensado para centros con varias líneas, laboratorios o crecimiento por fases.',
  },
  {
    minClassrooms: 51,
    maxClassrooms: 100,
    pricePerClassroomPerYear: 32,
    rangeLabel: '51-100 aulas',
    tagline: 'Para estructuras con coordinación TIC central y varias sedes o etapas.',
  },
  {
    minClassrooms: 101,
    maxClassrooms: null,
    pricePerClassroomPerYear: 27,
    rangeLabel: '101+ aulas',
    tagline: 'Precio optimizado para redes de centros y despliegues multisede.',
  },
];

export const LEGACY_STRIPE_ONBOARDING_TIERS: readonly LegacyStripeOnboardingTier[] = [
  {
    minClassrooms: 1,
    maxClassrooms: 25,
    oneTimeFee: 490,
    rangeLabel: 'Hasta 25 aulas',
  },
  {
    minClassrooms: 26,
    maxClassrooms: 100,
    oneTimeFee: 890,
    rangeLabel: '26-100 aulas',
  },
  {
    minClassrooms: 101,
    maxClassrooms: null,
    oneTimeFee: null,
    rangeLabel: '101+ aulas',
  },
];

export const LEGACY_STRIPE_PILOT = {
  classrooms: 5,
  durationDays: 90,
  totalPrice: 290,
} as const;
