/** Paid plans are requested by email and billed annually; flip this constant to close them. */
export const PAID_PLANS_OPEN: boolean = true;

export type SchoolPlanId = 'free' | 'small' | 'medium' | 'large';

export interface SchoolPlan {
  id: SchoolPlanId;
  maxClassrooms: number;
  annualPrice: number;
}

export const SCHOOL_PLANS: readonly SchoolPlan[] = [
  { id: 'free', maxClassrooms: 1, annualPrice: 0 },
  { id: 'small', maxClassrooms: 3, annualPrice: 190 },
  { id: 'medium', maxClassrooms: 10, annualPrice: 350 },
  { id: 'large', maxClassrooms: 25, annualPrice: 590 },
];

export const MAX_SELF_SERVICE_CLASSROOMS = SCHOOL_PLANS[SCHOOL_PLANS.length - 1].maxClassrooms;
export const REMOTE_SESSION_PRICE = 149;
export const CLASSROOM_DEVICE_LIMIT = 30;

export function getSchoolPlanForClassrooms(classrooms: number): SchoolPlan | null {
  if (!Number.isInteger(classrooms) || classrooms < 1) {
    return null;
  }

  return SCHOOL_PLANS.find((plan) => classrooms <= plan.maxClassrooms) ?? null;
}

export function getSchoolPlanById(id: SchoolPlanId): SchoolPlan {
  const plan = SCHOOL_PLANS.find((entry) => entry.id === id);
  if (!plan) {
    throw new Error(`Unknown school plan: ${id}`);
  }
  return plan;
}
