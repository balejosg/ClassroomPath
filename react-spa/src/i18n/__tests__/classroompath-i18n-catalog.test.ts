import { describe, expect, it } from 'vitest';

import * as spaI18n from '../classroompath-i18n';
import {
  classroomPathI18nCatalogs,
  classroomPathI18nEn,
  classroomPathI18nEs,
  translateClassroomPathText,
} from '../classroompath-i18n-catalog';

describe('classroompath-i18n-catalog', () => {
  it('is the single source the SPA i18n layer re-exports', () => {
    expect(spaI18n.classroomPathI18nCatalogs).toBe(classroomPathI18nCatalogs);
    expect(spaI18n.translateClassroomPathText).toBe(translateClassroomPathText);
    expect(classroomPathI18nCatalogs).toEqual({ en: classroomPathI18nEn, es: classroomPathI18nEs });
  });

  it('translates per locale and interpolates only the params it was given', () => {
    expect(translateClassroomPathText('es', 'pricing.plan.small.name')).toBe('Centro pequeño');
    expect(translateClassroomPathText('en', 'pricing.plan.small.name')).toBe('Small school');
    expect(translateClassroomPathText('es', 'pricing.plan.classroomsOther', { count: 10 })).toBe(
      'Hasta 10 aulas'
    );
    expect(
      translateClassroomPathText('en', 'groupLibrary.preview.total', { total: 12, count: 5 })
    ).toBe('Total: 12 (showing 5)');
    expect(translateClassroomPathText('en', 'groupLibrary.preview.total', { total: 12 })).toBe(
      'Total: 12 (showing {count})'
    );
  });
});
