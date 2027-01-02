import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { BrandMark } from './BrandMark';

export function SharedFooter() {
  const t = useClassroomPathT();
  return (
    <footer className="border-t border-slate-200 bg-white">
      <div className="mx-auto max-w-7xl px-6 py-10 lg:px-8">
        <div className="flex flex-col items-center justify-between gap-6 sm:flex-row">
          <div className="flex items-center gap-3">
            <BrandMark className="h-8 w-8 shrink-0" />
            <span className="text-sm font-semibold text-slate-900">ClassroomPath</span>
            <span className="text-slate-300">·</span>
            <span className="text-sm text-slate-500">{t('public.nav.footerManaged')}</span>
            <a
              href="https://github.com/balejosg/openpath"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-medium text-sky-700 transition hover:text-sky-600 touch:inline-flex touch:min-h-8 touch:items-center"
            >
              OpenPath ↗
            </a>
          </div>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-slate-500">
            <a
              href="/pricing"
              className="transition hover:text-slate-900 touch:inline-flex touch:min-h-8 touch:items-center"
            >
              {t('public.nav.pricing')}
            </a>
            <a
              href="/guias"
              className="transition hover:text-slate-900 touch:inline-flex touch:min-h-8 touch:items-center"
            >
              {t('public.nav.guides')}
            </a>
            <a
              href="/guia-instalacion.html"
              className="transition hover:text-slate-900 touch:inline-flex touch:min-h-8 touch:items-center"
            >
              {t('public.nav.installGuide')}
            </a>
            <a
              href={`mailto:${PUBLIC_CONTACT_EMAIL}`}
              className="transition hover:text-slate-900 touch:inline-flex touch:min-h-8 touch:items-center"
            >
              {PUBLIC_CONTACT_EMAIL}
            </a>
            <span>© {new Date().getFullYear()} ClassroomPath</span>
          </div>
        </div>
      </div>
    </footer>
  );
}
