import { PUBLIC_CONTACT_EMAIL } from '@classroompath/contracts';

import type { GuideArticle } from './types';

export const alternativaOpenSourceEuropeaFiltroWebEscolarGuide: GuideArticle = {
  slug: 'alternativa-open-source-europea-filtro-web-escolar',
  title: 'Filtro web escolar europeo y open source | ClassroomPath',
  description:
    'Comparativa honesta: qué cubre un filtro escolar europeo y auditable en Windows y Linux (ClassroomPath y OpenPath) y cuándo elegir otra solución.',
  h1: 'Alternativa europea y auditable para filtrar Internet en aulas Windows y Linux',
  categoryLabel: 'Comparativa y transparencia',
  readingMinutes: 5,
  publishedAt: '2027-01-02',
  modifiedAt: '2027-01-02',
  directAnswer:
    'ClassroomPath es un servicio gestionado en la Unión Europea basado en OpenPath, motor de código abierto (AGPL-3.0-or-later), para filtrar aulas Windows y Linux por lista blanca sin grabar pantallas. Encaja en centros que buscan transparencia y cuota anual por centro; si usas Chromebooks, tabletas o necesitas AD/SAML, conviene elegir otra opción.',
  intro: [
    'Muchos centros educativos buscan un filtro web y encuentran plataformas pensadas para el mercado estadounidense, centradas sobre todo en Chromebooks, de código cerrado, con tarifas por dispositivo y funciones de vigilancia de pantallas que el centro no desea.',
    'Si trabajas con ordenadores Windows y Linux, prefieres software auditable y quieres el servicio alojado en la Unión Europea, conviene comparar los enfoques existentes con criterios verificables.',
  ],
  sections: [
    {
      heading: 'Comparativa honesta de enfoques en el aula',
      blocks: [
        {
          type: 'table',
          headers: [
            'Enfoque',
            'Modelo de filtrado',
            'Dispositivos habituales',
            'Privacidad y supervisión',
            'Auditoría y salida',
            'Operación diaria',
          ],
          rows: [
            [
              'Suites comerciales centradas en Chromebook (p. ej. GoGuardian, Securly)',
              'Categorías, listas y control desde la nube del proveedor',
              'Orientadas sobre todo a Chromebooks y ecosistemas gestionados amplios',
              'Suelen ofrecer paneles de actividad o supervisión de pantallas según producto',
              'Código cerrado; dependencia del proveedor',
              'Gestionada por proveedor; precio habitual por licencia',
            ],
            [
              'Proxies y filtros DNS de red tradicionales',
              'Lista negra y categorías en red',
              'Cualquier equipo conectado a la LAN',
              'Depende del proveedor; suelen registrar tráfico de red',
              'Variable; política rígida por edificio',
              'Mantenimiento y excepciones en manos del equipo TIC',
            ],
            [
              'OpenPath (autoalojado)',
              'Lista blanca por aula y horario en el equipo',
              'Ordenadores Windows y Linux (Debian/Ubuntu)',
              'Filtrado local; sin telemetría a terceros ni grabación de pantallas',
              'Código abierto completo (AGPL-3.0-or-later)',
              'Tu equipo opera servidor, base de datos y actualizaciones',
            ],
            [
              'ClassroomPath (gestionado sobre OpenPath)',
              'Lista blanca por aula y horario en el equipo',
              'Ordenadores Windows y Linux (Debian/Ubuntu)',
              'Alojado en la UE; filtrado local; sin grabación de pantallas',
              'Núcleo abierto en GitHub; salida real para migrar a OpenPath',
              'Sin servidor propio; cuota anual por centro (1.ª aula gratis)',
            ],
          ],
        },
      ],
    },
    {
      heading: 'OpenPath frente a ClassroomPath: cuál conviene a tu centro',
      blocks: [
        {
          type: 'paragraph',
          content: ['Comparten el mismo núcleo técnico, pero no la misma operación:'],
        },
        {
          type: 'list',
          items: [
            {
              strong: [
                'Elige ',
                {
                  label: 'OpenPath',
                  href: 'https://github.com/balejosg/openpath',
                  external: true,
                },
              ],
              content: [
                ' si tu centro o tu equipo técnico quiere desplegar y mantener su propio servidor, PostgreSQL y actualizaciones, o modificar el código bajo licencia AGPL-3.0-or-later.',
              ],
            },
            {
              strong: ['Elige ', { label: 'ClassroomPath', href: '/' }],
              content: [
                ' si prefieres un servicio gestionado en servidores de la UE (bajo ClassroomPath Source-Available License 1.0) sin montar infraestructura propia: 1 aula gratis para siempre (hasta 30 equipos) y planes por centro desde 190 €/año (+ IVA) hasta 3 aulas, 350 € hasta 10 y 590 € hasta 25.',
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            'La diferencia clave frente a una caja negra es la salida real: si algún día quieres operar el filtro en tu propio servidor o el servicio cerrara, OpenPath sigue disponible como software libre.',
          ],
        },
      ],
    },
    {
      heading: 'Qué puedes comprobar hoy y qué no prometemos',
      blocks: [
        { type: 'subheading', text: 'Hechos comprobables hoy' },
        {
          type: 'list',
          items: [
            {
              strong: ['Núcleo auditable:'],
              content: [
                ' agentes Windows y Linux, extensión de Firefox y motor de políticas están publicados en GitHub (balejosg/openpath).',
              ],
            },
            {
              strong: ['Privacidad en el equipo:'],
              content: [
                ' los agentes y la extensión no envían telemetría a terceros ni suben el historial de navegación; solo hablan con el servicio configurado para políticas, salud del agente y solicitudes de desbloqueo iniciadas por el usuario.',
              ],
            },
            {
              strong: ['Seguridad de sesión del panel:'],
              content: [
                ' las credenciales sensibles de sesión se guardan en cookies HttpOnly (SameSite=Lax, Secure en producción), sin almacenar JWT sensibles en localStorage, con comprobación de origen (CSRF) en mutaciones autenticadas por cookie.',
              ],
            },
            {
              strong: ['Alojamiento en la UE y precios claros:'],
              content: [
                ' una factura anual por centro sin tarjeta, confirmación manual en 24–48 h laborables y primera aula gratis sin fecha de fin.',
              ],
            },
          ],
        },
        { type: 'subheading', text: 'Lo que no ofrecemos ni afirmamos hoy' },
        {
          type: 'list',
          items: [
            {
              content: [
                'No afirmamos certificaciones externas de cumplimiento que no estén publicadas en el repositorio.',
              ],
            },
            {
              content: [
                'No ofrecemos soporte telefónico ni atención 24/7 con acuerdo de nivel de servicio.',
              ],
            },
            {
              content: [
                'No ofrecemos integración con Active Directory, SAML ni directorios del centro.',
              ],
            },
            { content: ['No ofrecemos ver ni grabar pantallas del alumnado.'] },
            { content: ['No realizamos instalación presencial ni formación in situ.'] },
          ],
        },
      ],
    },
    {
      heading: 'Cuándo NO debes elegir ClassroomPath',
      blocks: [
        {
          type: 'list',
          items: [
            {
              strong: ['Filtrar Chromebooks, tabletas, iPads o móviles'],
              content: [' (solo soporta ordenadores Windows y Linux).'],
            },
            { content: ['Supervisar o grabar pantallas en directo.'] },
            { content: ['Integración obligatoria con Active Directory o SAML.'] },
            {
              content: [
                'Soporte telefónico, atención 24/7 o certificaciones externas exigidas en un pliego.',
              ],
            },
            { content: ['Instalación presencial llave en mano por un técnico externo.'] },
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Si tu parque son aulas Windows o Linux y buscas un filtro claro, auditable y asequible, el paso más sensato es ',
            {
              label: 'evaluarlo en 1 aula real antes de decidir para todo el centro',
              href: '/guias/piloto-filtrado-web-escolar-un-aula',
            },
            '.',
          ],
        },
      ],
    },
  ],
  faqs: [
    {
      q: '¿Dónde se alojan los servidores de ClassroomPath?',
      a: 'En servidores de la Unión Europea. Además, la aplicación de reglas ocurre en el propio equipo del aula, sin enviar el historial de navegación a terceros.',
    },
    {
      q: '¿Podemos migrar a nuestro propio servidor más adelante?',
      a: 'Sí. El motor OpenPath tiene licencia AGPL-3.0-or-later, por lo que el centro puede alojarlo por su cuenta cuando lo decida.',
    },
    {
      q: '¿Por qué el precio anual por centro es bajo frente a otras plataformas?',
      a: 'Porque hace una sola cosa acotada: abrir en clase solo las webs permitidas por el docente en equipos Windows y Linux, sin infraestructura de grabación de pantallas ni implantación presencial.',
    },
    {
      q: '¿Puede nuestro equipo TIC revisar el código antes de instalar nada?',
      a: 'Sí. Todo el núcleo OpenPath y su documentación de seguridad y privacidad están disponibles públicamente en GitHub.',
    },
  ],
  relatedSlugs: ['piloto-filtrado-web-escolar-un-aula', 'evitar-evasion-filtro-web-alumnos'],
  cta: {
    text: [
      'Revisa el código de OpenPath, consulta los planes por centro o escríbenos a ',
      { label: PUBLIC_CONTACT_EMAIL, href: `mailto:${PUBLIC_CONTACT_EMAIL}` },
      ' para aclarar dudas de encaje.',
    ],
    primaryLabel: 'Ver planes por centro',
    primaryHref: '/pricing',
    secondaryLabel: 'Ver OpenPath en GitHub',
    secondaryHref: 'https://github.com/balejosg/openpath',
    secondaryExternal: true,
  },
};
