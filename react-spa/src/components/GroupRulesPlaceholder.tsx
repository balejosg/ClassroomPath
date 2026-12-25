import React from 'react';

import type { RulesGroupState } from '../app/use-rules-group';
import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { Button } from '../openpath/public-ui';

/** Shown on `/policies/:groupId` while the group is looked up or when it cannot be opened. */
export function GroupRulesPlaceholder({
  state,
  onBack,
}: {
  state: RulesGroupState;
  onBack: () => void;
}) {
  const t = useClassroomPathT();

  if (state.kind === 'missing' || state.kind === 'error') {
    return (
      <div role="alert" className="rounded-lg border border-slate-200 bg-white p-8 text-center">
        <h2 className="text-lg font-semibold text-slate-900">
          {state.kind === 'missing' ? t('app.rules.notFoundTitle') : t('app.rules.loadFailed')}
        </h2>
        {state.kind === 'missing' ? (
          <p className="mx-auto mt-2 max-w-md text-sm text-slate-600">
            {t('app.rules.notFoundBody')}
          </p>
        ) : null}
        <div className="mt-5 flex justify-center gap-3">
          {state.kind === 'error' ? (
            <Button onClick={state.retry}>{t('app.common.retry')}</Button>
          ) : null}
          <Button variant="outline" onClick={onBack}>
            {t('app.rules.backToGroups')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <p role="status" className="p-8 text-center text-sm text-slate-500">
      {t('app.common.loading')}
    </p>
  );
}
