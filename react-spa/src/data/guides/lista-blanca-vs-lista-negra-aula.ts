import type { GuideArticle } from './types';

export const listaBlancaVsListaNegraAulaGuide: GuideArticle = {
  slug: 'lista-blanca-vs-lista-negra-aula',
  title: 'Lista blanca vs lista negra en el aula | ClassroomPath',
  description:
    'Por qué bloquear webs con listas negras siempre llega tarde en el aula y cómo funciona la lista blanca por clase sin frenar al profesorado.',
  h1: 'Lista blanca frente a lista negra en el aula de informática: por qué bloquear webs siempre llega tarde',
  categoryLabel: 'Modelo de filtrado',
  readingMinutes: 4,
  publishedAt: '2027-01-02',
  modifiedAt: '2027-01-02',
  directAnswer:
    'Un filtro de lista negra intenta bloquear cada web indeseada, pero cada semana aparecen nuevos juegos, espejos y proxies que lo dejan atrás. La lista blanca invierte el criterio: todo queda cerrado por defecto y en cada aula solo se abren las webs aprobadas para esa clase, con aprobación al instante cuando falta un recurso.',
  intro: [
    'Cuando un centro decide ordenar Internet en sus aulas de informática, carros de portátiles o laboratorios, suele empezar por el camino habitual: instalar un filtro que bloquee redes sociales, juegos y contenido inapropiado. Ese modelo es la lista negra (o filtrado por categorías).',
    'Durante las primeras semanas parece funcionar. Al poco tiempo, el profesorado vuelve a encontrar alumnado jugando en dominios recién creados, entrando por espejos o buscando atajos. El fallo no está en la configuración: está en el enfoque.',
  ],
  sections: [
    {
      heading: 'Por qué la lista negra siempre llega tarde en clase',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Una lista negra pretende conocer de antemano todo lo que no debería abrirse en Internet. En un aula real eso fracasa por cuatro motivos:',
          ],
        },
        {
          type: 'list',
          items: [
            {
              strong: ['Internet cambia más rápido que cualquier catálogo.'],
              content: [
                ' Un dominio nuevo, un subdominio gratuito o un juego alojado en una plataforma genérica tarda tiempo en clasificarse. En cuanto un alumno lo descubre, el enlace corre por toda la clase en minutos.',
              ],
            },
            {
              strong: ['Recursos útiles y distracciones conviven.'],
              content: [
                ' Muchas páginas educativas o buscadores incorporan juegos integrados o accesos laterales que una categoría genérica no distingue bien.',
              ],
            },
            {
              strong: ['Una sola política para todo el centro no encaja con cada materia.'],
              content: [
                ' Un aula de Formación Profesional, un laboratorio y un grupo de secundaria no necesitan las mismas webs. Si la lista negra se endurece para todos, frena clases; si se relaja, abre distracciones.',
              ],
            },
            {
              strong: ['La carga recae siempre en el equipo TIC.'],
              content: [
                ' Cada web nueva obliga a añadir un bloqueo y cada falso positivo genera un parte. El centro entra en una persecución constante.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Cómo cambia el aula con una lista blanca por clase',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'La lista blanca (lista de permitidos) funciona al revés: el equipo parte cerrado y solo se abren los dominios o URLs autorizados para esa aula y ese horario.',
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Si mañana aparece una web de juegos nueva, no hace falta encontrarla ni bloquearla. Como no está en la lista del aula, simplemente no abre. No hay juego del gato y el ratón.',
          ],
        },
        {
          type: 'list',
          items: [
            {
              content: [
                'Cada aula o grupo trabaja con las webs que corresponden a su materia y etapa.',
              ],
            },
            {
              content: ['Las reglas pueden cambiar automáticamente según el horario de clase.'],
            },
            {
              content: [
                'El profesorado deja de vigilar pantallas y trabaja con una norma transparente que todo el grupo entiende.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Comparativa práctica: lista negra frente a lista blanca',
      blocks: [
        {
          type: 'table',
          headers: [
            'Criterio en el centro',
            'Lista negra (bloquear lo malo)',
            'Lista blanca por aula (permitir lo necesario)',
          ],
          rows: [
            [
              'Web de juegos o proxy nuevo',
              'Entra hasta que alguien lo detecta',
              'Bloqueado desde el primer segundo',
            ],
            [
              'Adaptación por asignatura y horario',
              'Suele ser global para todo el edificio',
              'Reglas distintas por aula, grupo y horario',
            ],
            [
              'Carga para el equipo TIC',
              'Alta: bloqueos y excepciones constantes',
              'Baja: TIC instala y el docente gestiona sus webs',
            ],
            [
              'Qué ve el alumnado',
              'Prueba y error buscando qué sitio cuela',
              'Aviso claro y botón para pedir una web útil',
            ],
            [
              'Dependencia de listas de terceros',
              'Total: clasificaciones opacas',
              'Ninguna: el criterio lo define el centro',
            ],
            [
              'Explicación ante dirección y familias',
              'Reactiva, siempre a remolque',
              'Explícita y coherente con el proyecto educativo',
            ],
          ],
        },
      ],
    },
    {
      heading: 'El freno real de las listas blancas y cómo resolverlo sin tickets',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Quien ha intentado mantener una lista blanca a mano en un router conoce sus dos obstáculos. El primero es técnico: una web educativa casi nunca carga desde un único dominio, sino que necesita hojas de estilo, fuentes o scripts de dominios auxiliares. Si se bloquean, la página se rompe. El segundo es operativo: si el docente improvisa un recurso a mitad de clase, esperar a que el equipo TIC tramite un parte arruina la sesión.',
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Para que una lista blanca funcione sin atascar la clase hacen falta dos mecanismos:',
          ],
        },
        {
          type: 'list',
          items: [
            {
              strong: ['Dependencias técnicas resueltas en el propio equipo:'],
              content: [
                ' cuando una web aprobada pide recursos auxiliares necesarios para cargarse, el agente del equipo los gestiona localmente sin obligar al docente a descubrir decenas de dominios técnicos ni subir el historial de navegación a la nube.',
              ],
            },
            {
              strong: ['Solicitudes de desbloqueo resueltas por el docente al momento:'],
              content: [
                ' si un alumno intenta abrir una web no permitida, Firefox muestra un aviso claro con un botón para pedirla indicando el motivo. La solicitud llega al panel del profesor, que la rechaza o la aprueba —permanente, hasta que acabe la clase, durante 1 o 2 horas, o solo hoy— y el cambio aplica en segundos.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Cuándo compensa dar el paso a una lista blanca',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Este enfoque encaja especialmente bien en aulas de informática, carros de portátiles, laboratorios y FP con ordenadores Windows o Linux, donde el profesorado conoce las plataformas de trabajo. Puedes ver también ',
            {
              label: 'cómo filtrar aulas Windows y Linux sin hardware adicional',
              href: '/guias/controlar-internet-aulas-windows-linux',
            },
            ' y ',
            {
              label: 'cómo probar el cambio en 1 aula real antes de decidir',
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
      q: '¿Hay que introducir cientos de webs el primer día?',
      a: 'No. Cada grupo escolar suele trabajar con unas pocas plataformas y recursos concretos. Se empieza con esa lista corta y se amplía desde el panel cuando surge una necesidad real.',
    },
    {
      q: '¿El equipo TIC tiene que aprobar cada web que pide una clase?',
      a: 'No. En ClassroomPath, el equipo TIC instala el agente en los equipos y cada docente puede gestionar sus grupos y aprobar solicitudes de desbloqueo sin abrir tickets.',
    },
    {
      q: '¿Qué pasa si una web permitida tiene una sección concreta que no interesa?',
      a: 'Se pueden combinar webs permitidas con bloqueos explícitos y reglas de bloqueo de ruta en el navegador gestionado para acotar el acceso sin cerrar todo el sitio.',
    },
    {
      q: '¿Usar lista blanca implica grabar o vigilar las pantallas del alumnado?',
      a: 'No. Limitar qué dominios se abren evita la distracción antes de que ocurra, sin ver ni grabar pantallas.',
    },
  ],
  relatedSlugs: ['controlar-internet-aulas-windows-linux', 'piloto-filtrado-web-escolar-un-aula'],
  cta: {
    text: [
      'Prueba el enfoque de lista blanca con 1 aula gratis para siempre (hasta 30 equipos Windows o Linux), sin puesta en marcha ni permanencia.',
    ],
    primaryLabel: 'Pedir mi aula gratis',
    primaryHref: '/register',
    secondaryLabel: 'Ver planes por centro',
    secondaryHref: '/pricing',
  },
};
