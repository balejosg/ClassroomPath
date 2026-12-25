import React from 'react';
import { GraduationCap, School } from 'lucide-react';

import { useClassroomPathT } from '../../i18n/classroompath-i18n';

export type OnboardingPath = 'teacher' | 'school';

const OPTIONS = [
  {
    path: 'teacher',
    icon: GraduationCap,
    titleKey: 'onboarding.choice.teacher.title',
    bodyKey: 'onboarding.choice.teacher.body',
  },
  {
    path: 'school',
    icon: School,
    titleKey: 'onboarding.choice.school.title',
    bodyKey: 'onboarding.choice.school.body',
  },
] as const;

export function OnboardingRoleChoice({ onChoose }: { onChoose: (path: OnboardingPath) => void }) {
  const t = useClassroomPathT();

  return (
    <section aria-labelledby="onboarding-choice-title">
      <h2
        id="onboarding-choice-title"
        className="mb-4 text-center text-xl font-semibold text-gray-900"
      >
        {t('onboarding.choice.title')}
      </h2>
      <div className="grid gap-4 md:grid-cols-2">
        {OPTIONS.map(({ path, icon: Icon, titleKey, bodyKey }) => (
          <button
            key={path}
            type="button"
            data-testid={`onboarding-choose-${path}`}
            onClick={() => onChoose(path)}
            className="flex items-start gap-4 rounded-lg border-2 border-slate-200 bg-white p-6 text-left shadow-sm transition-colors hover:border-blue-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <span className="rounded-lg bg-blue-100 p-3 text-blue-600">
              <Icon size={28} aria-hidden="true" />
            </span>
            <span>
              <span className="block text-lg font-semibold text-gray-900">{t(titleKey)}</span>
              <span className="mt-1 block text-sm text-gray-600">{t(bodyKey)}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
