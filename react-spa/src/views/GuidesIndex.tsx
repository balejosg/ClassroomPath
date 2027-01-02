import { SharedFooter } from '../components/SharedFooter';
import { GUIDES, getGuideShortTitle } from '../data/guides';
import { useClassroomPathT } from '../i18n/classroompath-i18n';
import { GuidesHeader } from './guides/GuidesHeader';

interface ClassroomPathGuidesIndexPageProps {
  onNavigateToLogin: () => void;
}

export function ClassroomPathGuidesIndexPage({
  onNavigateToLogin,
}: ClassroomPathGuidesIndexPageProps) {
  const t = useClassroomPathT();

  return (
    <div className="min-h-screen scroll-smooth bg-slate-50 text-slate-900">
      <GuidesHeader onNavigateToLogin={onNavigateToLogin} isGuidesIndex />

      <main>
        <section className="relative overflow-hidden border-b border-white/10 bg-slate-900">
          <div
            className="absolute inset-0 opacity-90"
            style={{
              background:
                'radial-gradient(circle at top left, rgba(56, 189, 248, 0.16), transparent 34%), radial-gradient(circle at bottom right, rgba(14, 116, 144, 0.22), transparent 30%)',
            }}
          />
          <div className="relative mx-auto max-w-5xl px-6 pb-16 pt-14 lg:px-8 lg:pb-20 lg:pt-20">
            <div className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-4 py-1 text-xs font-semibold uppercase tracking-[0.24em] text-sky-300">
              {t('public.nav.guides')}
            </div>
            <h1 className="mt-6 max-w-4xl text-4xl font-semibold tracking-tight text-white sm:text-5xl">
              Guías prácticas de filtrado web escolar
            </h1>
            <p className="mt-6 max-w-3xl text-lg leading-8 text-slate-200">
              Guías en español sobre aulas Windows y Linux, listas blancas, prevención de evasión y
              cómo evaluar el filtrado en 1 aula real antes de decidir para todo el centro.
            </p>
          </div>
        </section>

        <section className="border-b border-slate-200 bg-slate-50">
          <div className="mx-auto max-w-7xl px-6 py-16 lg:px-8 lg:py-20">
            <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
              {GUIDES.map((guide) => (
                <article
                  key={guide.slug}
                  className="flex flex-col rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
                >
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold uppercase tracking-[0.14em] text-sky-700">
                    <span>{guide.categoryLabel}</span>
                    <span className="text-slate-300">·</span>
                    <span className="text-slate-500">{guide.readingMinutes} min de lectura</span>
                  </div>
                  <h2 className="mt-4 text-xl font-semibold tracking-tight text-slate-900">
                    <a href={`/guias/${guide.slug}`} className="hover:text-sky-700">
                      {getGuideShortTitle(guide)}
                    </a>
                  </h2>
                  <p className="mt-3 flex-1 text-sm leading-7 text-slate-600">
                    {guide.description}
                  </p>
                  <a
                    href={`/guias/${guide.slug}`}
                    className="mt-6 inline-flex items-center text-sm font-semibold text-sky-700 transition hover:text-sky-600 touch:min-h-8 touch:items-center"
                  >
                    Leer guía →
                  </a>
                </article>
              ))}
            </div>

            <div className="mt-10 rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
              <h2 className="text-xl font-semibold tracking-tight text-slate-900">
                ¿Necesitas el paso a paso técnico?
              </h2>
              <p className="mt-3 max-w-3xl text-sm leading-7 text-slate-600">
                Consulta la guía de instalación para preparar el primer equipo del aula y revisa los
                planes por centro para ampliar cuando lo necesites.
              </p>
              <div className="mt-5 flex flex-wrap gap-4">
                <a
                  href="/guia-instalacion.html"
                  className="inline-flex items-center rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 touch:min-h-11"
                >
                  {t('public.nav.installGuide')}
                </a>
                <a
                  href="/pricing"
                  className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-900 transition hover:bg-slate-50 touch:min-h-11"
                >
                  {t('public.nav.pricing')}
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SharedFooter />
    </div>
  );
}
