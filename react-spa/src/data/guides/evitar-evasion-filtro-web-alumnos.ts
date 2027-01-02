import type { GuideArticle } from './types';

export const evitarEvasionFiltroWebAlumnosGuide: GuideArticle = {
  slug: 'evitar-evasion-filtro-web-alumnos',
  title: 'Evitar la evasión del filtro web en clase | ClassroomPath',
  description:
    'DNS alternativo, proxies, navegadores portátiles y extensiones: cómo se saltan el filtro web en clase y qué capas hacen falta para cerrarlo.',
  h1: 'Cómo se saltan el filtro web en clase (DNS alternativo, proxies, extensiones y perfiles) y qué hace falta para cerrarlo de verdad',
  categoryLabel: 'Seguridad en el aula',
  readingMinutes: 5,
  publishedAt: '2027-01-02',
  modifiedAt: '2027-01-02',
  directAnswer:
    'Los filtros escolares de una sola capa duran poco porque el alumnado puede cambiar el DNS o usar DNS cifrado, abrir proxies o navegadores portátiles, o desactivar extensiones. Cerrarlo exige defensa en profundidad en el equipo: cuentas sin administrador, DNS y cortafuegos locales, políticas gestionadas de navegador y control de programas no autorizados.',
  intro: [
    'Cualquier coordinador TIC de secundaria o Formación Profesional lo ha vivido: un filtro que parece sólido en una demostración aguanta dos tardes en un aula real. No hace falta que la clase sea experta en redes; basta que un estudiante encuentre un atajo y lo pase al resto.',
    'Conocer las vías habituales de evasión permite distinguir entre un bloqueo superficial y una arquitectura pensada para resistir el uso diario.',
  ],
  sections: [
    {
      heading: 'Por qué un filtro de una sola capa no aguanta',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Cuando todo depende de un único punto —como el DNS del router o una extensión de navegador— basta rodear ese punto para recuperar navegación libre. En la mayoría de aulas se repiten las mismas cuatro categorías de salto.',
          ],
        },
      ],
    },
    {
      heading: 'Las cuatro vías habituales y qué capa cierra cada una',
      blocks: [
        {
          type: 'table',
          headers: [
            'Vía de evasión',
            'Por qué falla un filtro simple',
            'Qué hace falta para cerrarla',
          ],
          rows: [
            [
              'DNS alternativo o DNS cifrado (DoH)',
              'Si solo se filtra en el DNS de red, cambiar servidor DNS o activar DoH en el navegador lo evita',
              'Resolver DNS local en el equipo + cortafuegos que corta consultas DNS salientes + política que fija DoH',
            ],
            [
              'Proxies web, VPN y navegadores portátiles',
              'Las listas negras no alcanzan cada proxy nuevo; un navegador portátil en Descargas ignora el navegador principal',
              'Lista blanca por defecto + control de aplicaciones en cuentas estándar que bloquea navegadores no gestionados y ejecutables del usuario',
            ],
            [
              'Desactivar extensiones o cambiar perfiles',
              'Una extensión instalada por el usuario se apaga o desaparece en otro perfil o navegador',
              'Bloqueo de dominios en el sistema operativo (DNS + cortafuegos) y navegador configurado por política gestionada',
            ],
            [
              'Privilegios de administrador o máquinas virtuales',
              'Un administrador puede detener servicios; una VM en modo puente sale a la LAN como otro equipo',
              'Cuentas de alumno sin administrador, software docente en rutas gestionadas y restricción de modo puente o control de red en aulas con VMs',
            ],
          ],
        },
        {
          type: 'subheading',
          text: '1. Cambio de DNS y DNS sobre HTTPS (DoH)',
        },
        {
          type: 'paragraph',
          content: [
            'Filtrar únicamente en el router del edificio tiene dos puntos débiles: los navegadores modernos incluyen DNS sobre HTTPS (DoH), que cifra las consultas hacia servidores externos, y otros programas pueden preguntar directamente a otro servidor DNS. Para cerrarlo, la resolución DNS debe residir en el propio equipo (dnsmasq en Linux o el servicio DNS local en Windows), respaldada por reglas de cortafuegos local que bloqueen salidas DNS no autorizadas y políticas gestionadas del navegador que fijen el proxy y desactiven el DNS cifrado libre.',
          ],
        },
        {
          type: 'subheading',
          text: '2. Proxies web, VPN y navegadores portátiles',
        },
        {
          type: 'paragraph',
          content: [
            'Ante proxies y espejos nuevos, una lista blanca por defecto evita la carrera diaria: un dominio no aprobado simplemente no resuelve. Aun así, si el estudiante puede descargar un navegador portátil o una herramienta de túnel en Descargas o Escritorio y ejecutarla, esquiva el navegador gestionado. En Windows, OpenPath combina el filtrado de red con un límite de navegador gestionado mediante control de aplicaciones para cuentas estándar de alumno (AppLocker / canal de control de aplicaciones): permite el software instalado por el equipo TIC en Program Files y deniega navegadores no aprobados y la ejecución desde carpetas del usuario o medios extraíbles.',
          ],
        },
        {
          type: 'subheading',
          text: '3. Extensiones desactivadas, perfiles nuevos y ajustes del navegador',
        },
        {
          type: 'paragraph',
          content: [
            'Usar una extensión de navegador como única barrera es frágil: abrir otro navegador o un perfil sin extensión deja el equipo sin control. En OpenPath y ClassroomPath, la extensión de Firefox no sostiene el bloqueo principal de dominios, que vive debajo, en el DNS y el cortafuegos del sistema operativo. La extensión gestionada aporta lo que el DNS por sí solo no distingue: página de bloqueo con botón de solicitud, reglas de ruta y subdominio, control de localhost y file://, y neutralización local de juegos embebidos en páginas permitidas (como minijuegos de Google Search o Doodles).',
          ],
        },
        {
          type: 'subheading',
          text: '4. Cuentas de administrador y máquinas virtuales',
        },
        {
          type: 'paragraph',
          content: [
            'Ningún agente puede protegerse de un alumno con cuenta de administrador local: separar cuentas estándar de alumno y cuentas de administración es imprescindible. En ciclos de informática donde se usan máquinas virtuales (VirtualBox o VMware), conviene recordar que una VM ejecuta su propio sistema operativo: en modo NAT sale a través del equipo anfitrión, pero en modo puente actúa como un ordenador aparte en la red física. En esas aulas hace falta restringir el modo puente (OpenPath dispone de controles en Windows para deshabilitar adaptadores puente) y coordinar el control con la red local.',
          ],
        },
      ],
    },
    {
      heading: 'No existe el «instalar y olvidar»',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Ningún filtro sustituye las cuentas sin privilegios, el inventario previo del software docente ni el criterio del centro. La ventaja de trabajar sobre un motor abierto como ',
            {
              label: 'OpenPath',
              href: 'https://github.com/balejosg/openpath',
              external: true,
            },
            ' —base de ClassroomPath— es que el equipo TIC puede auditar las capas reales y la documentación de endurecimiento sin fiarse de promesas cerradas. Puedes comparar este enfoque en la guía sobre ',
            {
              label: 'alternativas europeas y auditables',
              href: '/guias/alternativa-open-source-europea-filtro-web-escolar',
            },
            '.',
          ],
        },
      ],
    },
  ],
  faqs: [
    {
      q: '¿Por qué no basta un DNS filtrado en el router?',
      a: 'Porque los navegadores actuales permiten usar DNS cifrado (DoH) y una regla única en el router no distingue qué necesita cada aula según su horario.',
    },
    {
      q: '¿El alumnado puede desinstalar el agente o abrir un navegador portátil en Windows?',
      a: 'Con cuentas de alumno sin permisos de administrador, no puede desinstalar servicios del sistema ni lanzar navegadores portátiles bloqueados desde Descargas o Escritorio.',
    },
    {
      q: '¿Afecta esto al software educativo instalado en el aula?',
      a: 'El software instalado por el equipo TIC en rutas gestionadas como Program Files sigue funcionando. Conviene inventariarlo y probarlo primero en un equipo con cuenta real de alumno.',
    },
    {
      q: '¿Sirve para controlar móviles personales con datos del alumnado?',
      a: 'No. ClassroomPath actúa únicamente sobre ordenadores Windows y Linux del centro.',
    },
  ],
  relatedSlugs: [
    'alternativa-open-source-europea-filtro-web-escolar',
    'controlar-internet-aulas-windows-linux',
  ],
  cta: {
    text: [
      'Inspecciona el motor en GitHub o prueba esta arquitectura en 1 aula gratis (hasta 30 equipos).',
    ],
    primaryLabel: 'Pedir mi aula gratis',
    primaryHref: '/register',
    secondaryLabel: 'Ver OpenPath en GitHub',
    secondaryHref: 'https://github.com/balejosg/openpath',
    secondaryExternal: true,
  },
};
