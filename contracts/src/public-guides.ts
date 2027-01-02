export const PUBLIC_GUIDE_SLUGS = [
  'lista-blanca-vs-lista-negra-aula',
  'controlar-internet-aulas-windows-linux',
  'evitar-evasion-filtro-web-alumnos',
  'alternativa-open-source-europea-filtro-web-escolar',
  'piloto-filtrado-web-escolar-un-aula',
] as const;

export type PublicGuideSlug = (typeof PUBLIC_GUIDE_SLUGS)[number];

const PUBLIC_GUIDE_SLUG_SET: ReadonlySet<string> = new Set(PUBLIC_GUIDE_SLUGS);

export function isPublicGuideSlug(value: string): value is PublicGuideSlug {
  return PUBLIC_GUIDE_SLUG_SET.has(value);
}

export const PUBLIC_SITEMAP_PATHS: readonly string[] = [
  '/',
  '/pricing',
  '/guias',
  ...PUBLIC_GUIDE_SLUGS.map((slug) => `/guias/${slug}`),
  '/guia-instalacion.html',
] as const;
