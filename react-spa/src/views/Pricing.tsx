import React from 'react';
import { PAID_PLANS_OPEN } from '@classroompath/contracts';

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
  return (
    <div className="min-h-screen scroll-smooth bg-slate-50 text-slate-900">
      <PricingPageHeader onNavigateToLogin={onNavigateToLogin} />

      <main>
        <PricingHero paidPlansOpen={paidPlansOpen} />
        <PricingTiersSection paidPlansOpen={paidPlansOpen} />
        <PricingIncludedSection paidPlansOpen={paidPlansOpen} />
        <PricingNotIncludedSection paidPlansOpen={paidPlansOpen} />
        <PricingFaqSection paidPlansOpen={paidPlansOpen} />
        <PricingContactSection
          onNavigateToLogin={onNavigateToLogin}
          paidPlansOpen={paidPlansOpen}
        />
      </main>
      <SharedFooter />
    </div>
  );
}
