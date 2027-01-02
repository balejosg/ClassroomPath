import { BrandMark } from '../../components/BrandMark';
import { useClassroomPathT } from '../../i18n/classroompath-i18n';

export function GuidesHeader({
  onNavigateToLogin,
  isGuidesIndex = false,
}: {
  onNavigateToLogin: () => void;
  isGuidesIndex?: boolean;
}) {
  const t = useClassroomPathT();

  return (
    <header className="sticky top-0 z-30 border-b border-white/10 bg-slate-900">
      <div className="mx-auto max-w-7xl px-4 py-5 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-4">
          <a href="/" className="flex min-w-0 items-center gap-3">
            <BrandMark className="h-10 w-10 shrink-0" eager />
            <div className="min-w-0">
              <div className="truncate text-base font-semibold tracking-tight text-white">
                ClassroomPath
              </div>
              <div className="truncate text-xs text-slate-400">{t('public.nav.tagline')}</div>
            </div>
          </a>

          <div className="flex shrink-0 items-center gap-2 sm:gap-5">
            <a
              href="/"
              className="hidden text-sm font-medium text-slate-300 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.home')}
            </a>
            <a
              href="/pricing"
              className="hidden text-sm font-medium text-slate-300 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.pricing')}
            </a>
            <a
              href="/guias"
              {...(isGuidesIndex ? { 'aria-current': 'page' as const } : {})}
              className={`hidden text-sm font-medium transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center ${
                isGuidesIndex ? 'text-white' : 'text-slate-300'
              }`}
            >
              {t('public.nav.guides')}
            </a>
            <a
              href="/login"
              onClick={(event) => {
                event.preventDefault();
                onNavigateToLogin();
              }}
              className="hidden text-sm font-medium text-slate-400 transition hover:text-white sm:inline touch:min-h-8 touch:sm:inline-flex touch:sm:items-center"
            >
              {t('public.nav.access')}
            </a>
            <a
              href="/register"
              className="inline-flex shrink-0 items-center whitespace-nowrap rounded-lg bg-sky-600 px-3 py-2 text-xs font-semibold text-white shadow-lg shadow-sky-900/50 transition hover:bg-sky-500 sm:px-4 sm:text-sm touch:min-h-11"
            >
              {t('public.nav.requestActivation')}
            </a>
          </div>
        </div>
      </div>
    </header>
  );
}
