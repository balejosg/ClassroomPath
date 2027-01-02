import type { GuideArticle } from './types';

export const pilotoFiltradoWebEscolarUnAulaGuide: GuideArticle = {
  slug: 'piloto-filtrado-web-escolar-un-aula',
  title: 'Evaluar un filtro web escolar en 1 aula | ClassroomPath',
  description:
    'Checklist práctica para TIC y dirección: cómo probar un filtro web escolar en 1 aula real con hasta 30 equipos antes de decidir para todo el centro.',
  h1: 'Cómo evaluar un filtro web escolar con 1 aula real antes de decidir para todo el centro',
  categoryLabel: 'Evaluación y piloto',
  readingMinutes: 4,
  publishedAt: '2027-01-02',
  modifiedAt: '2027-01-02',
  directAnswer:
    'Antes de implantar un filtro web en todo un colegio o instituto, conviene probarlo en una sola aula real (hasta 30 equipos Windows o Linux) durante dos a cuatro semanas, con un responsable técnico y otro de dirección, midiendo incidencias y tiempos de desbloqueo con criterios claros de salida.',
  intro: [
    'Una demostración comercial de treinta minutos casi nunca revela lo que de verdad importa en un centro: si las aplicaciones de clase abren en cuentas de alumno, si el profesorado sabe aprobar una web en mitad de una sesión o cuánta carga real cae sobre el equipo TIC.',
    'Por eso conviene hacer una evaluación acotada en una sola aula real antes de comprometer a todo el centro. Con el plan Aula gratis de ClassroomPath esa prueba no exige presupuesto ni prisas: incluye 1 aula (hasta 30 equipos Windows o Linux) para siempre, sin puesta en marcha ni permanencia.',
  ],
  sections: [
    {
      heading: 'Paso 1: acota el alcance y nombra dos responsables',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'El error habitual es instalar en demasiados equipos antes de aclarar quién decide qué. Antes de empezar, fijad cinco puntos:',
          ],
        },
        {
          type: 'list',
          items: [
            {
              strong: ['Modelo de operación:'],
              content: [
                ' decidid si estáis probando un servicio gestionado (ClassroomPath) o valorando autoalojar ',
                {
                  label: 'OpenPath',
                  href: 'https://github.com/balejosg/openpath',
                  external: true,
                },
                '.',
              ],
            },
            {
              strong: ['Un aula representativa:'],
              content: [
                ' un aula de informática, un carro de portátiles o un laboratorio de hasta 30 equipos Windows o Linux (Debian/Ubuntu).',
              ],
            },
            {
              strong: ['Un responsable técnico (TIC):'],
              content: [
                ' instala el agente, valida las cuentas de alumno y diagnostica incidencias.',
              ],
            },
            {
              strong: ['Un responsable de decisión (dirección o jefatura):'],
              content: [' acuerda la política con el profesorado y revisa el balance al cierre.'],
            },
            {
              strong: ['Una ventana definida:'],
              content: [
                ' entre dos y cuatro semanas lectivas bastan para obtener evidencia real sin estancar la decisión.',
              ],
            },
          ],
        },
      ],
    },
    {
      heading: 'Paso 2: checklist conjunta para equipo TIC y dirección',
      blocks: [
        {
          type: 'paragraph',
          content: ['Una lista común evita decidir por impresiones sueltas:'],
        },
        {
          type: 'table',
          headers: ['Área', 'Qué comprobar en la prueba', 'Responsable'],
          rows: [
            [
              'Compatibilidad',
              'Confirmar ordenadores Windows o Linux (Debian/Ubuntu) y cuentas de alumno sin permisos de administrador',
              'Equipo TIC',
            ],
            [
              'Software docente',
              'En Windows, verificar que las apps de clase están en rutas administradas (Program Files) y abren con cuenta de alumno',
              'Equipo TIC',
            ],
            [
              'Ensayo en 1 equipo',
              'Instalar primero en un solo PC con la guía de instalación y probar web permitida, bloqueada y solicitud',
              'Equipo TIC',
            ],
            [
              'Confianza y límites',
              'Revisar arquitectura de filtrado local, seguridad de sesión y límites declarados (sin grabar pantallas, sin AD/SAML ni Chromebooks)',
              'TIC + Dirección',
            ],
            [
              'Lista inicial y horarios',
              'Cargar las plataformas habituales del grupo y asignar el grupo al aula o a su horario',
              'Profesorado + TIC',
            ],
            [
              'Aprobaciones en clase',
              'Comprobar quién aprueba solicitudes en clase y si el docente resuelve peticiones sin abrir partes al equipo TIC',
              'Profesorado + Dirección',
            ],
          ],
        },
        {
          type: 'paragraph',
          content: [
            'En Windows 11, anotad un punto técnico al probar el primer ordenador: Smart App Control puede bloquear ejecutables sin firma. El instalador no lo cambia en silencio; decide vuestro equipo TIC antes de pasar al resto del aula.',
          ],
        },
      ],
    },
    {
      heading: 'Paso 3: qué medir durante la prueba',
      blocks: [
        {
          type: 'list',
          items: [
            {
              strong: ['Cambios de lista necesarios'],
              content: [' tras el ajuste de la primera semana.'],
            },
            {
              strong: ['Incidencias por recursos bloqueados'],
              content: [' durante clases reales.'],
            },
            {
              strong: ['Tiempo de resolución'],
              content: [
                ' desde que el alumno solicita un desbloqueo en Firefox hasta que la web carga.',
              ],
            },
            {
              strong: ['Agilidad del flujo de aprobación'],
              content: [' para el profesorado y carga real sobre el responsable TIC.'],
            },
            {
              strong: ['Claridad del modelo'],
              content: [' al explicarlo a profesorado no técnico, dirección y familias.'],
            },
          ],
        },
      ],
    },
    {
      heading: 'Paso 4: criterios claros para decidir al cierre',
      blocks: [
        {
          type: 'paragraph',
          content: [
            'Antes de ampliar a más aulas, equipo TIC y dirección deberíais responder con datos a cuatro preguntas:',
          ],
        },
        {
          type: 'list',
          items: [
            {
              content: [
                '¿La plataforma (Windows, Linux o ambas) y Firefox gestionado funcionaron según lo esperado en cuentas reales de alumno?',
              ],
            },
            {
              content: ['¿Cuáles fueron los puntos reales de fricción durante las semanas de uso?'],
            },
            {
              content: [
                '¿Qué reglas internas (quién crea grupos, quién aprueba accesos y cómo se da de alta un equipo) deben quedar definidas antes de crecer?',
              ],
            },
            {
              content: [
                '¿Conviene ampliar al resto del centro, mantener solo esta aula o descartar la herramienta?',
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Si decidís ampliar con ClassroomPath, no hace falta reinstalar lo ya configurado: se solicita el plan de centro desde Configuración o /pricing (190 €/año hasta 3 aulas, 350 € hasta 10 o 590 € hasta 25, + IVA, con confirmación manual en 24–48 h laborables y factura anual sin tarjeta). Si preferís quedaros solo con esa aula, sigue siendo gratis. Y si decidís parar, cada equipo se desinstala desde el panel.',
          ],
        },
        {
          type: 'paragraph',
          content: [
            'Para preparar mejor al equipo antes de empezar, repasad ',
            {
              label: 'lista blanca frente a lista negra',
              href: '/guias/lista-blanca-vs-lista-negra-aula',
            },
            ' y ',
            {
              label: 'control de Internet en aulas Windows y Linux',
              href: '/guias/controlar-internet-aulas-windows-linux',
            },
            '.',
          ],
        },
      ],
    },
  ],
  faqs: [
    {
      q: '¿Cuánto tarda en activarse el aula gratis?',
      a: 'Tras crear la cuenta y solicitarla, la activación se revisa manualmente en 24–48 horas laborables y llega confirmación por correo.',
    },
    {
      q: '¿Conviene instalar los 30 equipos el primer día?',
      a: 'No. Conviene probar primero en un único ordenador con cuenta real de alumno, validar software y webs de clase y continuar con el resto cuando todo funcione bien.',
    },
    {
      q: '¿Qué ocurre si al acabar la prueba decidimos no ampliar?',
      a: 'No hay tarjeta ni permanencia: podéis seguir usando el aula gratis indefinidamente o desinstalar los equipos desde el panel.',
    },
    {
      q: '¿Qué ayuda incluye el aula gratis durante la prueba?',
      a: 'Incluye la guía de instalación paso a paso en español. El soporte por correo para incidencias del servicio y del agente se incluye en los planes de pago por centro.',
    },
  ],
  relatedSlugs: ['lista-blanca-vs-lista-negra-aula', 'controlar-internet-aulas-windows-linux'],
  cta: {
    text: [
      'Consulta la guía de instalación o pide tu aula gratis para siempre (hasta 30 equipos) sin compromiso.',
    ],
    primaryLabel: 'Pedir mi aula gratis',
    primaryHref: '/register',
    secondaryLabel: 'Guía de instalación',
    secondaryHref: '/guia-instalacion.html',
  },
};
