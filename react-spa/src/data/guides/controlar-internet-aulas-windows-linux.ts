import type { GuideArticle } from './types';

export const controlarInternetAulasWindowsLinuxGuide: GuideArticle = {
  slug: 'controlar-internet-aulas-windows-linux',
  title: 'Filtrar Internet en aulas Windows y Linux | ClassroomPath',
  description:
    'Cómo filtrar Internet en aulas Windows y Linux desde el propio equipo, sin comprar un firewall costoso ni grabar las pantallas del alumnado.',
  h1: 'Cómo controlar Internet en aulas Windows y Linux sin comprar un firewall caro ni grabar pantallas',
  categoryLabel: 'Aulas Windows y Linux',
  readingMinutes: 5,
  publishedAt: '2027-01-02',
  modifiedAt: '2027-01-02',
  directAnswer:
    'Para controlar Internet en aulas con ordenadores Windows y Linux (Debian/Ubuntu) no hace falta comprar un firewall de red ni vigilar pantallas. Un agente en cada equipo aplica listas blancas por aula y horario mediante DNS y cortafuegos locales junto a Firefox gestionado, sin cambios en la red del centro ni grabación de actividad.',
  intro: [
    'Muchos colegios e institutos tienen el mismo parque informático: aulas con ordenadores Windows, equipos con Linux (Debian/Ubuntu) o una combinación de ambos, y necesitan ordenar Internet en clase sin disparar el presupuesto ni añadir complejidad a la red.',
    'Al buscar soluciones suelen aparecer dos extremos poco prácticos para la realidad del centro.',
  ],
  sections: [
    {
      heading: 'Dos extremos que encarecen o complican el aula',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'El primero es el hardware perimetral dedicado (firewalls comerciales o proxies transparentes con cuotas elevadas). Obligan a tocar la red del centro, mantener reglas complejas y, aun así, suelen aplicar una política demasiado rígida para adaptarse a cada asignatura y horario.',
          ],
        },
        {
          type: 'paragraph',
          content: [
            'El segundo son las herramientas de supervisión de pantallas, que muestran o graban lo que hace cada estudiante. Convierten al profesorado en vigilante, consumen recursos en equipos modestos y abren conflictos innecesarios sobre privacidad.',
          ],
        },
      ],
    },
    {
      heading: 'El camino intermedio: filtrado local en cada equipo',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Una vía más directa para ordenadores del centro es aplicar las reglas en el propio sistema operativo de cada equipo y coordinarlas desde un panel web por aulas y horarios.',
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Con la arquitectura de OpenPath y ClassroomPath no hace falta montar ningún servidor en el centro ni tocar routers, switches o DHCP. Cada ordenador ejecuta un agente ligero que recibe la lista de su aula y la hace cumplir localmente:',
          ],
        },
        {
          type: 'table',
          headers: ['Capa en el equipo', 'Aulas Windows', 'Aulas Linux (Debian/Ubuntu)'],
          rows: [
            [
              'DNS local',
              'Servicio local (openpathd o Acrylic DNS Proxy)',
              'dnsmasq gestionado por el agente',
            ],
            ['Cortafuegos local', 'Reglas de Windows Firewall', 'Reglas de cortafuegos (iptables)'],
            [
              'Control de navegadores',
              'Límite de navegador gestionado en cuentas estándar',
              'Políticas gestionadas de navegador',
            ],
            [
              'Navegador con solicitudes',
              'Firefox gestionado con extensión y aviso claro',
              'Firefox gestionado con extensión y aviso claro',
            ],
            [
              'Actualización de reglas',
              'Cambios en segundos vía SSE y tareas programadas',
              'Cambios en segundos vía SSE y systemd',
            ],
            [
              'Instalación por el centro',
              'Instalador .exe reutilizable + PIN temporal del aula',
              'Comando de instalación y actualizaciones vía APT',
            ],
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Al aplicarse en el propio ordenador, la misma política funciona tanto en aulas cableadas como en carros de portátiles por Wi-Fi.',
          ],
        },
      ],
    },
    {
      heading: 'Requisitos reales antes de instalar',
      blocks: [
        {
          type: 'list',
          items: [
            {
              strong: ['Solo ordenadores Windows y Linux (Debian/Ubuntu).'],
              content: [' No cubre móviles, tabletas ni Chromebooks.'],
            },
            {
              strong: [
                'Permisos de administrador para instalar y cuentas estándar para el alumnado.',
              ],
              content: [
                ' La instalación requiere cuenta administradora en cada equipo, y el alumnado debe iniciar sesión sin permisos de administrador.',
              ],
            },
            {
              strong: ['Flujo escolar centrado en Firefox.'],
              content: [
                ' La página de bloqueo, las reglas por ruta o subdominio y las solicitudes de desbloqueo funcionan sobre Firefox gestionado. En Windows, otros navegadores no gestionados pueden quedar bloqueados y se impide ejecutar programas desde carpetas del alumno como Descargas o Escritorio.',
              ],
            },
            {
              strong: ['Windows 11 y prueba previa en un equipo.'],
              content: [
                ' En Windows 11, Smart App Control puede bloquear ejecutables sin firma (el instalador nunca cambia ese ajuste sin preguntar y deja la decisión al equipo TIC). Antes de instalar todo el aula, conviene validar primero un solo equipo con cuenta de alumno y comprobar que el software docente instalado en Program Files abre bien.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Control del aula sin grabar pantallas',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'No hace falta espiar al alumnado si las páginas que distraen ni siquiera llegan a abrirse. En OpenPath y ClassroomPath:',
          ],
        },
        {
          type: 'list',
          items: [
            { content: ['No se ven ni se graban pantallas.'] },
            {
              content: [
                'El filtrado ocurre en el equipo: el historial de navegación no sale del ordenador ni se envía telemetría a terceros. El servidor solo distribuye políticas y recibe el estado del agente y las solicitudes de desbloqueo iniciadas por el usuario.',
              ],
            },
            {
              content: [
                'El servicio gestionado está alojado en la Unión Europea sobre un motor de código abierto auditable.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Coste previsible por centro',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'En lugar de cobrar licencias sueltas por dispositivo o gastos de puesta en marcha, ClassroomPath aplica una cuota anual por centro (+ IVA, sin permanencia):',
          ],
        },
        {
          type: 'list',
          items: [
            {
              strong: ['Aula gratis:'],
              content: [
                ' 0 € para siempre, 1 aula (hasta 30 equipos), con guía de instalación paso a paso.',
              ],
            },
            {
              strong: ['Centro pequeño:'],
              content: [' 190 € al año (+ IVA), hasta 3 aulas.'],
            },
            {
              strong: ['Centro mediano:'],
              content: [' 350 € al año (+ IVA), hasta 10 aulas.'],
            },
            {
              strong: ['Centro grande:'],
              content: [' 590 € al año (+ IVA), hasta 25 aulas (más de 25 aulas, a presupuesto).'],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Todos los planes ofrecen el mismo filtrado y panel; los planes de pago amplían el número de aulas, añaden soporte por correo para incidencias del servicio y del agente, se confirman en 24–48 h laborables y se abonan con una única factura anual, sin tarjeta. Puedes completar esta lectura con ',
            {
              label: 'cómo cerrar las vías habituales de evasión',
              href: '/guias/evitar-evasion-filtro-web-alumnos',
            },
            ' y la ',
            { label: 'guía de instalación', href: '/guia-instalacion.html' },
            '.',
          ],
        },
      ],
    },
  ],
  faqs: [
    {
      q: '¿Hace falta instalar un servidor propio o cambiar la red del centro?',
      a: 'No. ClassroomPath se aloja en servidores de la Unión Europea y solo requiere instalar el agente en los ordenadores del aula.',
    },
    {
      q: '¿Se pueden combinar aulas Windows y aulas Linux en el mismo panel?',
      a: 'Sí. Ambos sistemas comparten el mismo panel de grupos, aulas, horarios y solicitudes de desbloqueo.',
    },
    {
      q: '¿Qué cuenta como un aula?',
      a: 'Hasta 30 equipos. Si un laboratorio supera los 30 ordenadores, se contabiliza como más de un aula.',
    },
    {
      q: '¿Incluye instalación presencial en el centro?',
      a: 'No. Para mantener un coste asumible, lo instala el propio centro siguiendo la guía paso a paso en español, empezando por un equipo de prueba.',
    },
  ],
  relatedSlugs: ['evitar-evasion-filtro-web-alumnos', 'lista-blanca-vs-lista-negra-aula'],
  cta: {
    text: [
      'Revisa la guía paso a paso o solicita 1 aula gratis para siempre (hasta 30 equipos) sin tarjeta ni permanencia.',
    ],
    primaryLabel: 'Pedir mi aula gratis',
    primaryHref: '/register',
    secondaryLabel: 'Guía de instalación',
    secondaryHref: '/guia-instalacion.html',
  },
};
