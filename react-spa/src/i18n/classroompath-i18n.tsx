/**
 * ClassroomPath i18n layer -- CP-specific translation keys layered on top of OpenPath public i18n.
 *
 * The CP-only catalogs live in ./classroompath-i18n-catalog (OpenPath shared keys are provided by
 * OpenPathI18nProvider from src/openpath/public-i18n). Sections are marked with
 * "--- Section: <name> ---" comments inside each catalog object for navigation. Exports:
 * ClassroomPathI18nProvider (wraps OpenPathI18nProvider), useClassroomPathT, useClassroomPathI18n,
 * translateClassroomPathText, classroomPathI18nCatalogs and resolveClassroomPathLocale.
 */
import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';

import {
  OpenPathI18nProvider,
  resolveProductLocale,
  type ProductI18nParams,
  type ProductLocale,
} from '../openpath/public-i18n';

import {
  classroomPathI18nCatalogs,
  translateClassroomPathText,
  type ClassroomPathI18nKey,
} from './classroompath-i18n-catalog';

export { classroomPathI18nCatalogs, translateClassroomPathText };

export type ClassroomPathT = (key: ClassroomPathI18nKey, params?: ProductI18nParams) => string;

interface ClassroomPathI18nContextValue {
  locale: ProductLocale;
  t: ClassroomPathT;
}

const ClassroomPathI18nContext = createContext<ClassroomPathI18nContextValue | null>(null);

const LOCALE_STORAGE_KEY = 'openpath.locale';
const LOCALE_CHANGE_EVENT = 'openpath:locale-change';

function getStoredLocaleOverride(): ProductLocale | null {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'en' || raw === 'es') {
      return raw;
    }
  } catch {
    // ignore storage errors
  }

  return null;
}

function getHydrationLocale(): string | null {
  if (typeof document === 'undefined') return null;

  return (
    document.documentElement.dataset.classroompathLocale ??
    document.getElementById('root')?.dataset.classroompathLocale ??
    null
  );
}

export function resolveClassroomPathLocale(
  locale?: string | readonly string[] | null
): ProductLocale {
  return resolveProductLocale(locale ?? getStoredLocaleOverride() ?? getHydrationLocale());
}

export function ClassroomPathI18nProvider({
  children,
  locale,
}: {
  children: React.ReactNode;
  locale?: string | readonly string[] | null;
}) {
  const [storedOverride, setStoredOverride] = useState<ProductLocale | null>(() =>
    getStoredLocaleOverride()
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleLocaleChange = () => {
      setStoredOverride(getStoredLocaleOverride());
    };

    window.addEventListener(LOCALE_CHANGE_EVENT, handleLocaleChange);
    window.addEventListener('storage', handleLocaleChange);
    return () => {
      window.removeEventListener(LOCALE_CHANGE_EVENT, handleLocaleChange);
      window.removeEventListener('storage', handleLocaleChange);
    };
  }, []);

  const resolvedLocale =
    locale !== undefined && locale !== null
      ? resolveProductLocale(locale)
      : resolveProductLocale(storedOverride ?? getHydrationLocale());
  const value = useMemo<ClassroomPathI18nContextValue>(
    () => ({
      locale: resolvedLocale,
      t: (key, params) => translateClassroomPathText(resolvedLocale, key, params),
    }),
    [resolvedLocale]
  );

  return (
    <OpenPathI18nProvider locale={resolvedLocale}>
      <ClassroomPathI18nContext.Provider value={value}>
        {children}
      </ClassroomPathI18nContext.Provider>
    </OpenPathI18nProvider>
  );
}

export function useClassroomPathI18n(): ClassroomPathI18nContextValue {
  const value = useContext(ClassroomPathI18nContext);
  if (value) return value;

  const locale = resolveClassroomPathLocale();
  return {
    locale,
    t: (key, params) => translateClassroomPathText(locale, key, params),
  };
}

export function useClassroomPathT(): ClassroomPathT {
  return useClassroomPathI18n().t;
}
