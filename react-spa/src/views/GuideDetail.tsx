import React from 'react';

import { SharedFooter } from '../components/SharedFooter';
import { getGuideBySlug, getGuideShortTitle } from '../data/guides';
import type {
  GuideBlock,
  GuideInlineContent,
  GuideListItem,
  GuideSection,
} from '../data/guides/types';
import { GuidesHeader } from './guides/GuidesHeader';

interface ClassroomPathGuideDetailPageProps {
  slug: string;
  onNavigateToLogin: () => void;
}

function renderInline(
  content: GuideInlineContent,
  keyPrefix: string,
  tone: 'light' | 'dark' = 'light'
): React.ReactNode {
  const linkClassName =
    tone === 'dark'
      ? 'font-medium text-sky-300 underline decoration-sky-400 underline-offset-2 hover:text-sky-200'
      : 'font-medium text-sky-700 underline decoration-sky-300 underline-offset-2 hover:text-sky-600';

  return content.map((segment, index) => {
    if (typeof segment === 'string') {
      return <React.Fragment key={`${keyPrefix}-${index}`}>{segment}</React.Fragment>;
    }

    const linkProps = segment.external ? { target: '_blank', rel: 'noopener noreferrer' } : {};

    return (
      <a key={`${keyPrefix}-${index}`} href={segment.href} {...linkProps} className={linkClassName}>
        {segment.label}
      </a>
    );
  });
}

function renderListItem(item: GuideListItem, index: number) {
  return (
    <li key={index} className="leading-7 text-slate-700">
      {item.strong ? (
        <strong className="font-semibold text-slate-900">
          {renderInline(item.strong, `li-strong-${index}`)}
        </strong>
      ) : null}
      {renderInline(item.content, `li-content-${index}`)}
    </li>
  );
}

function GuideBlockView({ block, index }: { block: GuideBlock; index: number }) {
  switch (block.type) {
    case 'paragraph':
      return (
        <p className="text-base leading-8 text-slate-700">
          {renderInline(block.content, `paragraph-${index}`)}
        </p>
      );
    case 'list':
      return (
        <ul className="list-disc space-y-2 pl-5 text-base text-slate-700">
          {block.items.map((item, itemIndex) => renderListItem(item, itemIndex))}
        </ul>
      );
    case 'table':
      return (
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 border border-slate-200 text-left text-sm">
            <thead className="bg-slate-100">
              <tr>
                {block.headers.map((header) => (
                  <th key={header} scope="col" className="px-4 py-3 font-semibold text-slate-900">
                    {header}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 bg-white">
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex} className="px-4 py-3 align-top leading-6 text-slate-700">
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'subheading':
      return <h3 className="text-lg font-semibold tracking-tight text-slate-900">{block.text}</h3>;
  }
}

function GuideSectionView({ section, index }: { section: GuideSection; index: number }) {
  return (
    <section className="space-y-4">
      <h2 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
        {section.heading}
      </h2>
      {section.blocks.map((block, blockIndex) => (
        <GuideBlockView key={blockIndex} block={block} index={blockIndex} />
      ))}
    </section>
  );
}

export function ClassroomPathGuideDetailPage({
  slug,
  onNavigateToLogin,
}: ClassroomPathGuideDetailPageProps) {
  const guide = getGuideBySlug(slug);

  if (!guide) {
    return (
      <div className="min-h-screen scroll-smooth bg-slate-50 text-slate-900">
        <GuidesHeader onNavigateToLogin={onNavigateToLogin} isGuidesIndex={false} />
        <main className="mx-auto max-w-3xl px-6 py-20 lg:px-8">
          <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
            Guía no encontrada
          </h1>
          <p className="mt-4 text-base leading-8 text-slate-600">
            La guía que buscas no existe o ha cambiado de dirección. Puedes volver al listado de
            guías prácticas o a la página principal.
          </p>
          <div className="mt-8 flex flex-wrap gap-4">
            <a
              href="/guias"
              className="inline-flex items-center rounded-lg bg-slate-900 px-5 py-3 text-sm font-semibold text-white transition hover:bg-slate-800"
            >
              Ver todas las guías
            </a>
            <a
              href="/"
              className="inline-flex items-center rounded-lg border border-slate-300 bg-white px-5 py-3 text-sm font-semibold text-slate-900 transition hover:bg-slate-50"
            >
              Volver al inicio
            </a>
          </div>
        </main>
        <SharedFooter />
      </div>
    );
  }

  const shortTitle = getGuideShortTitle(guide);
  const relatedGuides = guide.relatedSlugs
    .map((relatedSlug) => getGuideBySlug(relatedSlug))
    .filter((related): related is NonNullable<typeof related> => related !== null);

  return (
    <div className="min-h-screen scroll-smooth bg-slate-50 text-slate-900">
      <GuidesHeader onNavigateToLogin={onNavigateToLogin} isGuidesIndex={false} />

      <main>
        <div className="border-b border-slate-200 bg-white">
          <div className="mx-auto max-w-4xl px-6 py-10 lg:px-8">
            <nav aria-label="Migas de pan" className="text-sm text-slate-500">
              <ol className="flex flex-wrap items-center gap-2">
                <li>
                  <a href="/" className="transition hover:text-slate-900">
                    Inicio
                  </a>
                </li>
                <li aria-hidden="true">›</li>
                <li>
                  <a href="/guias" className="transition hover:text-slate-900">
                    Guías
                  </a>
                </li>
                <li aria-hidden="true">›</li>
                <li className="text-slate-700" aria-current="page">
                  {shortTitle}
                </li>
              </ol>
            </nav>

            <article className="mt-10">
              <header>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold uppercase tracking-[0.14em] text-sky-700">
                  <span>{guide.categoryLabel}</span>
                  <span className="text-slate-300">·</span>
                  <span className="text-slate-500">{guide.readingMinutes} min de lectura</span>
                  <span className="text-slate-300">·</span>
                  <span className="normal-case tracking-normal text-slate-500">
                    Verificado el <time dateTime={guide.modifiedAt}>{guide.modifiedAt}</time>
                  </span>
                </div>
                <h1 className="mt-5 text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl lg:text-5xl">
                  {guide.h1}
                </h1>
              </header>

              <aside className="mt-8 rounded-2xl border border-sky-100 bg-sky-50 px-6 py-5">
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-sky-800">
                  Respuesta directa
                </p>
                <p className="mt-3 text-base leading-8 text-slate-800">{guide.directAnswer}</p>
              </aside>

              <div className="mt-8 space-y-4">
                {guide.intro.map((paragraph, index) => (
                  <p key={index} className="text-base leading-8 text-slate-700">
                    {paragraph}
                  </p>
                ))}
              </div>

              <div className="mt-14 space-y-12">
                {guide.sections.map((section, index) => (
                  <GuideSectionView key={section.heading} section={section} index={index} />
                ))}
              </div>

              <section
                aria-labelledby="preguntas-frecuentes"
                className="mt-16 border-t border-slate-200 pt-10"
              >
                <h2
                  id="preguntas-frecuentes"
                  className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl"
                >
                  Preguntas frecuentes
                </h2>
                <div className="mt-6 space-y-6">
                  {guide.faqs.map((faq) => (
                    <div key={faq.q}>
                      <h3 className="text-lg font-semibold text-slate-900">{faq.q}</h3>
                      <p className="mt-2 text-base leading-8 text-slate-700">{faq.a}</p>
                    </div>
                  ))}
                </div>
              </section>

              {relatedGuides.length > 0 ? (
                <section className="mt-16 border-t border-slate-200 pt-10">
                  <h2 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
                    Guías relacionadas
                  </h2>
                  <div className="mt-6 grid gap-4 sm:grid-cols-2">
                    {relatedGuides.map((related) => (
                      <a
                        key={related.slug}
                        href={`/guias/${related.slug}`}
                        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-sky-200 hover:shadow-md"
                      >
                        <div className="text-xs font-semibold uppercase tracking-[0.14em] text-sky-700">
                          {related.categoryLabel}
                        </div>
                        <div className="mt-2 text-base font-semibold text-slate-900">
                          {getGuideShortTitle(related)}
                        </div>
                        <p className="mt-2 text-sm leading-6 text-slate-600">
                          {related.description}
                        </p>
                      </a>
                    ))}
                  </div>
                </section>
              ) : null}

              <section className="mt-16 rounded-2xl border border-slate-200 bg-slate-900 px-8 py-10 text-white">
                <p className="text-base leading-8 text-slate-200">
                  {renderInline(guide.cta.text, 'cta-text', 'dark')}
                </p>
                <div className="mt-6 flex flex-wrap gap-4">
                  <a
                    href={guide.cta.primaryHref}
                    className="inline-flex items-center rounded-lg bg-sky-600 px-5 py-3 text-sm font-semibold text-white transition hover:bg-sky-500 touch:min-h-11"
                  >
                    {guide.cta.primaryLabel}
                  </a>
                  <a
                    href={guide.cta.secondaryHref}
                    {...(guide.cta.secondaryExternal
                      ? { target: '_blank', rel: 'noopener noreferrer' }
                      : {})}
                    className="inline-flex items-center rounded-lg border border-white/20 bg-white/5 px-5 py-3 text-sm font-semibold text-white transition hover:bg-white/10 touch:min-h-11"
                  >
                    {guide.cta.secondaryLabel}
                  </a>
                </div>
              </section>
            </article>
          </div>
        </div>
      </main>

      <SharedFooter />
    </div>
  );
}
