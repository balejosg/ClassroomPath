import React, { useState } from 'react';
import { PAID_PLANS_OPEN, type SchoolPlan } from '@classroompath/contracts';

import type { ContactFormPrefill } from '../components/ContactForm';
import { SharedFooter } from '../components/SharedFooter';
import {
  PricingContactSection,
  PricingFaqSection,
  PricingHero,
  PricingIncludedSection,
  PricingNotIncludedSection,
  PricingPageHeader,
  PricingTiersSection,
} from './pricing/PricingPageSections';

interface ClassroomPathPricingPageProps {
  onNavigateToLogin: () => void;
  paidPlansOpen?: boolean;
}

export function ClassroomPathPricingPage({
  onNavigateToLogin,
  paidPlansOpen = PAID_PLANS_OPEN,
}: ClassroomPathPricingPageProps) {
  const [requestPrefill, setRequestPrefill] = useState<ContactFormPrefill | null>(null);

  const selectPaidPlan = (plan: SchoolPlan) => {
    setRequestPrefill((previous) => ({
      classrooms: String(plan.maxClassrooms),
      intent: 'quote',
      seq: (previous?.seq ?? 0) + 1,
    }));
  };

  return (
    <div className="min-h-screen scroll-smooth bg-slate-50 text-slate-900">
      <PricingPageHeader onNavigateToLogin={onNavigateToLogin} />

      <main>
        <PricingHero paidPlansOpen={paidPlansOpen} />
        <PricingTiersSection paidPlansOpen={paidPlansOpen} onSelectPaidPlan={selectPaidPlan} />
        <PricingIncludedSection paidPlansOpen={paidPlansOpen} />
        <PricingNotIncludedSection paidPlansOpen={paidPlansOpen} />
        <PricingFaqSection paidPlansOpen={paidPlansOpen} />
        <PricingContactSection
          onNavigateToLogin={onNavigateToLogin}
          paidPlansOpen={paidPlansOpen}
          prefill={requestPrefill}
        />
      </main>
      <SharedFooter />
    </div>
  );
}
