import { PUBLIC_GUIDE_SLUGS, type PublicGuideSlug } from '@classroompath/contracts';

import { alternativaOpenSourceEuropeaFiltroWebEscolarGuide } from './alternativa-open-source-europea-filtro-web-escolar';
import { controlarInternetAulasWindowsLinuxGuide } from './controlar-internet-aulas-windows-linux';
import { evitarEvasionFiltroWebAlumnosGuide } from './evitar-evasion-filtro-web-alumnos';
import { listaBlancaVsListaNegraAulaGuide } from './lista-blanca-vs-lista-negra-aula';
import { pilotoFiltradoWebEscolarUnAulaGuide } from './piloto-filtrado-web-escolar-un-aula';
import type { GuideArticle } from './types';

export const GUIDES_BY_SLUG: Record<PublicGuideSlug, GuideArticle> = {
  'lista-blanca-vs-lista-negra-aula': listaBlancaVsListaNegraAulaGuide,
  'controlar-internet-aulas-windows-linux': controlarInternetAulasWindowsLinuxGuide,
  'evitar-evasion-filtro-web-alumnos': evitarEvasionFiltroWebAlumnosGuide,
  'alternativa-open-source-europea-filtro-web-escolar':
    alternativaOpenSourceEuropeaFiltroWebEscolarGuide,
  'piloto-filtrado-web-escolar-un-aula': pilotoFiltradoWebEscolarUnAulaGuide,
};

export const GUIDES: readonly GuideArticle[] = PUBLIC_GUIDE_SLUGS.map(
  (slug) => GUIDES_BY_SLUG[slug]
);

export function getGuideBySlug(slug: string): GuideArticle | null {
  return Object.prototype.hasOwnProperty.call(GUIDES_BY_SLUG, slug)
    ? GUIDES_BY_SLUG[slug as PublicGuideSlug]
    : null;
}

export function getGuideShortTitle(guide: Pick<GuideArticle, 'title'>): string {
  return guide.title.replace(/\s*\|\s*ClassroomPath$/, '');
}

export type { GuideArticle } from './types';
