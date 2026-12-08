import { SERVICES } from "@/lib/services";
import { INCLUDED_HOURS } from "@/lib/pricing";

/**
 * Contenido editorial de las cuatro páginas de servicio.
 *
 * Separado de `services.js` (que define el comportamiento del flujo) porque
 * esto es texto de marketing y SEO: se retoca a menudo y no debe arrastrar
 * cambios en la lógica de precios.
 *
 * Los textos siguen la web que preparó Renato (dic-2026), incluidas las
 * aclaraciones de sus preguntas frecuentes ("la aceptación depende de los
 * conductores disponibles", "el montaje no está incluido"). Lo que sigue
 * viviendo solo dentro del asistente es el detalle que condiciona el precio
 * (plantas, límite de objetos, recálculos).
 *
 * Precios: SIEMPRE de las tarifas vivas (`t`) y con IVA incluido. Por eso todo
 * texto que lleva una cifra es una función `(t) => …`. Nunca escribir "+ IVA".
 *
 * `prices` recibe las tarifas vivas y devuelve las filas de la tabla de precios.
 * `faq(t)` devuelve las preguntas: el mismo texto alimenta la lista visible y
 * el JSON-LD `FAQPage`. Si una respuesta lleva enlace, `link.text` tiene que
 * aparecer tal cual dentro de `a`.
 */

/** Importe en formato español: 49 → "49 €", 7.99 → "7,99 €". */
export function eur(value) {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? `${n} €` : `${n.toFixed(2).replace(".", ",")} €`;
}

/** Resuelve un campo que puede ser texto fijo o función de las tarifas. */
export function resolve(field, t) {
  return typeof field === "function" ? field(t) : field;
}

export const SERVICE_CONTENT = {
  porte: {
    metaTitle: (t) => `Portes en Albacete desde ${eur(t.porte_base)} y transporte de muebles`,
    metaDescription: (t) =>
      `Transporta un sofá, una lavadora o un colchón entre dos direcciones de Albacete. Porte desde ${eur(t.porte_base)} a pie de calle, con subida a pisos opcional.`,
    keywords: ["portes Albacete", "porte muebles Albacete", "furgoneta con conductor Albacete"],
    h1: (t) => `Portes en Albacete desde ${eur(t.porte_base)}`,
    lead: "Ese sofá no cabe en tu coche. La lavadora tiene que llegar al otro local. Contrata una furgoneta con conductor para mover muebles, electrodomésticos y objetos sueltos entre dos direcciones de Albacete.",
    highlights: ["Precio cerrado antes de contratar", "Subida a pisos opcional", "Seguimiento en tiempo real"],
    headerNote: "Recogida y entrega a pie de calle en el servicio básico.",
    uses: {
      eyebrow: "Una furgoneta para lo que no cabe",
      title: "Transporte de muebles y electrodomésticos en Albacete",
      text: "Un servicio para mover lo que necesitas sin organizar una mudanza completa ni conducir una furgoneta.",
      items: [
        {
          icon: "chair",
          title: "Muebles y sofás",
          text: "Un sofá de segunda mano, una mesa, una estantería o un armario desmontado entre dos domicilios.",
        },
        {
          icon: "kitchen",
          title: "Electrodomésticos",
          text: "Traslada una lavadora, un frigorífico o un lavavajillas indicando las dimensiones de la carga.",
        },
        {
          icon: "bed",
          title: "Colchones y cajas",
          text: "Mueve un colchón, una cama desmontada o cajas voluminosas que no puedes llevar en un turismo.",
        },
        {
          icon: "apartment",
          title: "Portes para empresas",
          text: "Transporta mobiliario y objetos entre oficinas, locales y establecimientos de Albacete.",
        },
      ],
    },
    pricing: {
      eyebrow: "El precio, claro desde el principio",
      title: "¿Cuánto cuesta transportar un sofá en Albacete?",
      text: (t) => [
        `El porte de un sofá entre dos direcciones de Albacete parte de ${eur(t.porte_base)} con recogida y entrega a pie de calle. Si necesitas que subamos el sofá al piso, indica la planta y si hay ascensor al reservar. Verás el precio con los extras que elijas antes de confirmar.`,
      ],
      groups: [
        {
          title: "¿Qué incluye el porte?",
          items: [
            "Furgoneta con conductor para el transporte.",
            "Recogida y entrega entre dos direcciones de Albacete capital.",
            "Recogida y entrega a pie de calle en el servicio básico.",
            "Seguimiento del conductor durante el servicio.",
          ],
        },
      ],
      note: {
        title: "¿Necesitas subir la carga al piso?",
        text: "Puedes añadir la subida a pisos al reservar. Consulta su precio y condiciones antes de confirmar.",
      },
    },
    prices: (t) => [
      { label: "Porte en Albacete capital", value: `${t.porte_base}€`, hint: "Precio cerrado, a pie de calle" },
    ],
    steps: {
      eyebrow: "De tu móvil a la furgoneta",
      title: "Cómo contratar tu porte en Albacete",
      items: [
        {
          title: "Indica las dos direcciones",
          text: "Cuéntanos dónde recogemos y dónde entregamos dentro de Albacete capital.",
        },
        {
          title: "Detalla qué necesitas mover",
          text: "Revisa la carga, las dimensiones y si necesitas añadir subida a pisos.",
        },
        {
          title: "Revisa el precio y confirma",
          text: "Comprueba el importe final y las condiciones. La aceptación depende de los conductores disponibles.",
        },
        {
          title: "Sigue tu servicio",
          text: "Cuando un conductor acepta, consulta el seguimiento y utiliza el chat para coordinar el transporte.",
        },
      ],
    },
    tips: {
      eyebrow: "Portes rápidos, mejor preparados",
      title: "Deja listo tu traslado",
      text: "Una descripción clara ayuda a organizar el transporte. Antes de reservar, mide los objetos grandes y comprueba los accesos de recogida y entrega.",
      items: [
        "Indica cuántos objetos vas a transportar y su tamaño.",
        "Protege la carga y prepara los muebles desmontados cuando sea necesario.",
        "Ten los objetos a pie de calle si contratas el servicio básico.",
        "Añade la subida a pisos si la necesitas, antes de confirmar.",
      ],
    },
    faqTitle: "Preguntas frecuentes sobre portes en Albacete",
    faq: (t) => [
      {
        q: "¿Cuánto cuesta un porte en Albacete?",
        a: `El servicio parte de ${eur(t.porte_base)}. Indica las direcciones, la carga y los extras que necesitas para consultar el precio final antes de confirmar. La subida a pisos es opcional y no está incluida en el servicio básico a pie de calle.`,
      },
      {
        q: "¿Puedo contratar portes rápidos para hoy?",
        a: "Puedes solicitar el porte online. La aceptación y el horario dependen de la disponibilidad de conductores; comprueba las opciones durante la reserva. No hay un tiempo de aceptación garantizado.",
      },
      {
        q: "¿La recogida y la entrega incluyen subir al piso?",
        a: "El servicio básico incluye recogida y entrega a pie de calle. Si necesitas subir la carga a un piso, añade esa opción al reservar y revisa las condiciones y el precio antes de confirmar.",
      },
      {
        q: "¿Qué puedo transportar?",
        a: "Muebles y electrodomésticos sueltos, colchones, cajas y otros objetos voluminosos entre particulares o empresas. Indica qué vas a mover y sus dimensiones para comprobar que el transporte se adapta a tu carga.",
      },
      {
        q: "¿Cómo puedo conseguir un porte económico?",
        a: "Si solo necesitas mover objetos sueltos, elige el porte y añade únicamente los servicios que necesites. Tener la carga preparada a pie de calle permite elegir el servicio básico. Consulta siempre el precio final antes de contratar.",
      },
      {
        q: "¿Puedo hacer un traslado entre dos empresas?",
        a: "Sí. Puedes solicitar traslados en Albacete entre domicilios, oficinas, locales y otros establecimientos. Indica las direcciones de recogida y entrega y detalla la carga.",
      },
      {
        q: "¿Qué diferencia hay entre un porte y una mini mudanza?",
        a: `El porte está pensado para objetos sueltos. Si vas a trasladar los muebles y las cajas de una habitación o un piso pequeño, consulta el servicio de mini mudanzas, desde ${eur(t.mudanza_base)} con dos horas incluidas.`,
        link: { text: "mini mudanzas", href: "/mini-mudanzas-albacete" },
      },
    ],
    closing: {
      title: "¿Qué necesitas mover en Albacete?",
      text: "Consulta el precio de tu porte y continúa con la reserva online.",
      cta: (t) => `Reservar mi porte desde ${eur(t.porte_base)}`,
      cross: {
        before: "¿Trasladas una habitación o un piso pequeño? Consulta nuestras ",
        text: "mini mudanzas",
        href: "/mini-mudanzas-albacete",
        after: ".",
      },
    },
    blog: {
      title: "Guías para organizar tu porte",
      posts: [
        {
          slug: "transportar-un-sofa-en-albacete",
          title: "¿Cuánto cuesta transportar un sofá en Albacete?",
          text: "Qué tener en cuenta al preparar el transporte de un sofá.",
        },
        {
          slug: "alquiler-furgonetas-con-conductor-albacete",
          title: "Furgoneta con conductor para portes y mudanzas",
          text: "Conoce cómo organizar el traslado de muebles y enseres.",
        },
        {
          slug: "tus-compras-de-wallapop-en-minutos",
          title: "Cómo transportar tus compras de Wallapop en Albacete",
          text: "Opciones para trasladar una compra de segunda mano.",
        },
      ],
    },
  },

  mini_mudanza: {
    metaTitle: (t) => `Pequeñas mudanzas en Albacete desde ${eur(t.mudanza_base)}`,
    metaDescription: (t) =>
      `Mudanzas de habitación, piso pequeño o trastero en Albacete. Furgoneta con conductor desde ${eur(t.mudanza_base)}, con dos horas incluidas y ayuda opcional para la carga.`,
    keywords: ["mini mudanza Albacete", "mudanza barata Albacete", "furgoneta grande Albacete"],
    h1: (t) => `Pequeñas mudanzas en Albacete desde ${eur(t.mudanza_base)}`,
    lead: "Cambia de habitación o de piso con una furgoneta grande y conductor durante dos horas. Traslada tus muebles, tu colchón y tus cajas por Albacete, y añade ayuda para cargar y descargar si la necesitas.",
    highlights: [
      `${INCLUDED_HOURS} horas incluidas`,
      "Precio cerrado antes de contratar",
      "Ayuda y subida a pisos opcionales",
    ],
    headerNote: "Servicio pensado para pequeñas mudanzas. Detalla el volumen y los accesos al reservar.",
    uses: {
      eyebrow: "Lleva contigo lo que importa",
      title: "¿Qué puedes trasladar en una mini mudanza?",
      text: "Organiza el traslado de tus cosas según lo que necesitas mover. Indica los muebles y las cajas para comprobar que la carga se adapta al servicio.",
      items: [
        {
          icon: "bed",
          title: "Mudanza de habitación",
          text: "Tu colchón, un escritorio y las cajas con tus cosas para cambiar de habitación dentro de Albacete.",
        },
        {
          icon: "apartment",
          title: "Pisos pequeños",
          text: "Traslada los muebles y enseres de un piso pequeño. Detalla el volumen para revisar las necesidades del traslado.",
        },
        {
          icon: "warehouse",
          title: "Mudanza a un trastero en Albacete",
          text: "Podemos recoger las cajas en tu piso y llevarlas al trastero. Si el colchón y otros muebles van a tu nueva casa, añade el trastero como parada intermedia al reservar.",
        },
        {
          icon: "inventory_2",
          title: "Muebles y cajas",
          text: "Agrupa tus objetos, protege las piezas delicadas y ten preparada la carga para aprovechar el tiempo contratado.",
        },
      ],
    },
    pricing: {
      eyebrow: "Un servicio adaptado a tu carga",
      title: "¿Buscas mudanzas baratas en Albacete?",
      text: (t) => [
        `Para una habitación o un piso pequeño, empieza por una furgoneta grande con conductor durante dos horas, desde ${eur(t.mudanza_base)}. Añade los servicios que necesites y consulta el precio cerrado antes de contratar.`,
        "Tener las cajas listas y los muebles preparados te ayuda a aprovechar el tiempo. Si necesitas apoyo con la carga o subir los objetos a un piso, selecciona esas opciones en la reserva.",
      ],
      groups: [
        {
          title: (t) => `Tu mudanza desde ${eur(t.mudanza_base)}`,
          items: [
            "Furgoneta grande con conductor.",
            "Dos horas de servicio incluidas.",
            "Precio cerrado antes de contratar.",
            "Seguimiento del servicio en tiempo real.",
          ],
        },
      ],
      note: {
        title: "Personaliza el traslado",
        text: "Puedes añadir ayuda del conductor para cargar y descargar, subida a pisos y una parada en el trastero. Revisa el coste y las condiciones de cada opción al reservar.",
      },
    },
    prices: (t) => [
      {
        label: "Mini mudanza",
        value: `${t.mudanza_base}€`,
        hint: `Furgoneta grande, ${INCLUDED_HOURS} horas incluidas`,
      },
      { label: "Hora adicional", value: `${t.mudanza_extra_hour}€`, hint: "Se añade al reservar" },
      { label: "Ayuda del conductor", value: `${t.mudanza_help}€`, hint: "Para cargar y descargar" },
      { label: "Parada intermedia", value: `${t.mudanza_stop}€`, hint: "Por cada parada extra" },
    ],
    steps: {
      eyebrow: "Organiza tu cambio",
      title: "Cómo reservar tu mudanza en Albacete",
      items: [
        {
          title: "Indica el recorrido",
          text: "Escribe dónde recogemos y dónde entregamos. Añade la parada en el trastero si la necesitas.",
        },
        {
          title: "Describe tus cosas",
          text: "Detalla muebles, cajas y dimensiones, además de las plantas y los ascensores de ambos edificios.",
        },
        {
          title: "Elige la ayuda",
          text: "Añade carga y descarga o subida a pisos. Revisa el precio y las condiciones antes de confirmar.",
        },
        {
          title: "Coordina el traslado",
          text: "Una vez aceptado, utiliza el chat y el seguimiento para coordinarte con el conductor.",
        },
      ],
    },
    tips: {
      eyebrow: "Todo listo para salir",
      title: "Prepara tu pequeña mudanza",
      text: "Una carga bien preparada facilita el traslado y ayuda a aprovechar las dos horas incluidas.",
      items: [
        "Cierra las cajas y señala las que contienen objetos frágiles.",
        "Mide los muebles, las puertas y el ascensor.",
        "Vacía cajones y protege las piezas delicadas.",
        "Desmonta los muebles que lo necesiten antes del servicio.",
        "Indica si necesitas ayuda para cargar o subir objetos a un piso.",
      ],
    },
    faqTitle: "Preguntas frecuentes sobre mudanzas en Albacete",
    faq: (t) => [
      {
        q: "¿Cuánto cuesta una pequeña mudanza en Albacete?",
        a: `El servicio parte de ${eur(t.mudanza_base)} e incluye una furgoneta grande con conductor durante dos horas. Las opciones adicionales se consultan en la reserva. Revisa siempre el precio final antes de contratar.`,
      },
      {
        q: "¿La ayuda para cargar y descargar está incluida?",
        a: "La ayuda del conductor para cargar y descargar es opcional, al igual que la subida a pisos. Selecciona los servicios que necesitas y comprueba su precio y condiciones antes de confirmar.",
      },
      {
        q: "¿Qué pasa si mi mudanza necesita más de dos horas?",
        a: `Las dos horas cuentan desde que el conductor llega a la dirección de recogida. Si calculas que necesitas más tiempo, añade horas adicionales al reservar (${eur(t.mudanza_extra_hour)} cada una) y revisa el precio final antes de confirmar.`,
      },
      {
        q: "¿Puedo añadir una parada en mi trastero?",
        a: "Sí, puedes añadir una parada en tu trastero durante la reserva. Detalla el recorrido y comprueba el importe final y las condiciones.",
      },
      {
        q: "¿Se incluye el embalaje y el desmontaje de muebles?",
        a: "Prepara y protege tus objetos y ten desmontados los muebles que lo necesiten. El embalaje y el desmontaje no se anuncian como incluidos en este servicio.",
      },
      {
        q: "¿Puedo solicitar una mudanza para hoy?",
        a: "Puedes consultar las opciones al reservar. La aceptación y el horario dependen de la disponibilidad de conductores.",
      },
      {
        q: "¿Y si solo necesito mover un sofá o una lavadora?",
        a: `Si vas a trasladar uno o pocos objetos sueltos, consulta nuestros portes en Albacete desde ${eur(t.porte_base)}. Para una habitación o un piso pequeño, detalla la carga en la reserva de mudanza.`,
        link: { text: "portes en Albacete", href: "/portes-albacete" },
      },
    ],
    closing: {
      title: "Tu próxima mudanza empieza aquí",
      text: "Cuéntanos qué necesitas trasladar por Albacete y consulta el precio antes de confirmar.",
      cta: (t) => `Reservar mi mudanza desde ${eur(t.mudanza_base)}`,
      note: "Furgoneta grande con conductor · 2 horas incluidas · Ayuda opcional",
    },
    blog: {
      title: "Consejos para tu pequeña mudanza",
      posts: [
        {
          slug: "pequenas-mudanzas-en-albacete",
          title: "Pequeñas mudanzas en Albacete",
          text: "Consejos para trasladar habitaciones, muebles y cajas.",
        },
        {
          slug: "precio-pequenas-mudanzas-albacete",
          title: "¿Cuánto cuesta una pequeña mudanza en Albacete?",
          text: "Aspectos que conviene revisar al organizar el traslado.",
        },
        {
          slug: "mudanza-de-particulares-en-albacete",
          title: "Cómo organizar una mudanza de particulares",
          text: "Prepara tu cambio de vivienda y el transporte de tus cosas.",
        },
      ],
    },
  },

  // Enfoque B2B (comercios). Del texto nuevo de Renato solo se toma lo que
  // encaja con ese enfoque; la versión para particulares va aparte.
  porte_tienda: {
    metaTitle: "Portes para tiendas en Albacete | Reparto para tu negocio",
    metaDescription: (t) =>
      `Servicio de entrega para comercios de Albacete por ${eur(t.tienda_base)}: hasta 3 productos, entrega a pie de calle con subida a domicilio si hay ascensor y firma del receptor. Automatiza tus entregas sin contratar personal.`,
    keywords: [
      "reparto para tiendas Albacete",
      "entrega a domicilio comercios Albacete",
      "transporte electrodomésticos Albacete",
    ],
    h1: "Contrata el servicio de entrega para tu negocio",
    lead: "Entrega a pie de calle, con subida a domicilio si hay ascensor, y firma del receptor. Hasta 3 productos por servicio.",
    intro: [
      "Si tienes una tienda en Albacete y entregas a domicilio, este servicio sustituye a tener repartidor propio. Contratas la entrega cuando la necesitas, sin costes fijos ni vehículo parado.",
      "Trabajamos habitualmente con tiendas de electrodomésticos y muebles. Cada entrega queda geolocalizada y firmada por quien la recibe, así que tienes justificante de la entrega sin llamar a nadie.",
      "También sirve para particulares: si has comprado algo en una tienda y necesitas que te lo lleven a casa, este es el servicio.",
      "Cada servicio incluye hasta 3 productos. La entrega es a pie de calle; si el edificio tiene ascensor, lo subimos hasta tu puerta.",
    ],
    uses: {
      title: "Entregas a domicilio para tiendas de muebles y electrodomésticos",
      items: [
        {
          icon: "draw",
          title: "Firma en la entrega",
          text: "El receptor firma al recibir. Queda registrada con la hora y la ubicación.",
        },
        {
          icon: "elevator",
          title: "Subida si hay ascensor",
          text: "Se entrega a pie de calle y se sube al piso solo cuando el edificio tiene ascensor.",
        },
        {
          icon: "storefront",
          title: "Sin personal en nómina",
          text: "Pagas por entrega. Ni sueldos, ni furgoneta, ni seguro de vehículo.",
        },
        {
          icon: "share_location",
          title: "Entregas geolocalizadas",
          text: "Tú y tu cliente veis el reparto avanzar en tiempo real.",
        },
      ],
    },
    pricing: {
      groups: [
        {
          title: "¿Qué incluye la entrega?",
          items: [
            "Furgoneta con conductor para transportar la compra.",
            "Recogida en la tienda y entrega en el domicilio del cliente.",
            "Subida al piso si hay ascensor.",
            "Firma del receptor en la entrega.",
          ],
        },
      ],
      note: {
        title: "¿No hay ascensor o el objeto no cabe?",
        text: "Indícalo antes de contratar y consulta las opciones y condiciones. La instalación de electrodomésticos y el montaje de muebles no se anuncian como incluidos.",
      },
    },
    prices: (t) => [
      {
        label: "Entrega para tiendas",
        value: `${t.tienda_base}€`,
        hint: "Por servicio, hasta 3 productos, con subida si hay ascensor",
      },
    ],
    faq: () => [
      {
        q: "¿Qué diferencia hay con un porte normal?",
        a: "Este servicio lleva hasta 3 productos comprados en tienda, se entrega a pie de calle con subida al domicilio solo si hay ascensor, y la firma del receptor es obligatoria. El porte no lleva firma.",
      },
      {
        q: "Tengo una tienda, ¿puedo tener un acuerdo?",
        a: "Sí. Escríbenos y organizamos el volumen de entregas de tu negocio. Si repartes a diario, podemos ajustar el flujo a tu forma de trabajar.",
      },
      {
        q: "¿Mi cliente puede seguir la entrega?",
        a: "Sí, la entrega se sigue en el mapa en tiempo real y avisamos en cada cambio de estado.",
      },
      {
        q: "¿Incluye montaje o instalación?",
        a: "El montaje de muebles, la instalación de electrodomésticos y la retirada del aparato antiguo no se anuncian como incluidos. Consulta cualquier necesidad adicional antes de contratar.",
      },
      {
        q: "¿Qué servicio elijo para mover objetos entre dos domicilios?",
        a: "Para objetos que no proceden de una recogida en tienda, consulta nuestros portes en Albacete. Para trasladar una habitación o un piso pequeño, elige pequeñas mudanzas.",
        link: { text: "portes en Albacete", href: "/portes-albacete" },
      },
    ],
  },

  paquete: {
    metaTitle: "Envío de paquetes en Albacete el mismo día",
    metaDescription:
      "Recogida de paquetes y documentos a domicilio en Albacete y entrega en el día en la capital. Envíos de Albacete a Villarrobledo en 24 horas.",
    keywords: [
      "envío de paquetes Albacete",
      "mensajería Albacete",
      "paquetería Villarrobledo",
      "envío urgente Albacete",
    ],
    h1: "Envío de paquetes en Albacete el mismo día",
    lead: "Envía documentación a un despacho, entrega un pedido a un cliente o mueve un paquete entre dos direcciones de Albacete capital. Recogemos y entregamos el mismo día, con firma del receptor y precio cerrado antes de contratar.",
    highlights: ["Albacete: el mismo día", "Villarrobledo: 24 horas", "Firma en la entrega"],
    headerNote: "Consulta la disponibilidad y el horario de recogida al reservar.",
    uses: {
      eyebrow: "Dos destinos, dos plazos",
      title: "Reparto y entrega el mismo día en Albacete",
      text: "Elige el servicio según el destino de tu envío. El reparto local cubre Albacete capital; los envíos desde Albacete a Villarrobledo tienen un plazo de 24 horas.",
      items: [
        {
          icon: "schedule",
          title: "Mismo día en Albacete",
          text: "Recogemos y entregamos dentro de la capital sin esperar a un reparto programado.",
        },
        {
          icon: "route",
          title: "Villarrobledo en 24 h",
          text: "Recogida en Albacete y entrega a domicilio en Villarrobledo al día siguiente.",
        },
        {
          icon: "draw",
          title: "Firma del receptor",
          text: "Obligatoria en todos los envíos: queda registrada con hora y ubicación.",
        },
        {
          icon: "scale",
          title: "Hasta 30 kg",
          text: "Tres tramos de peso dentro de la capital; hasta 10 kg en los envíos a Villarrobledo.",
        },
      ],
    },
    pricing: {
      groups: [
        {
          title: "Entregas el mismo día en Albacete",
          text: (t) =>
            `Recogida y entrega entre dos direcciones de la ciudad para documentos, sobres y paquetes de hasta 30 kg. Desde ${eur(t.pkg_light)}.`,
          items: [
            "Recogemos en la dirección que indiques.",
            "Entregamos el mismo día dentro de Albacete capital.",
            "El receptor firma en la entrega.",
          ],
        },
        {
          title: "Envíos de Albacete a Villarrobledo en 24 horas",
          text: (t) =>
            `Envía documentos, sobres y paquetes de hasta 10 kg desde Albacete a Villarrobledo. Desde ${eur(t.pkg_villarrobledo)}.`,
          items: [
            "Recogida en Albacete.",
            "Entrega en Villarrobledo en 24 horas.",
            "Consulta el horario y las condiciones al reservar.",
          ],
        },
      ],
    },
    prices: (t) => [
      { label: "Albacete · 0 – 9 kg", value: `${Number(t.pkg_light).toFixed(2)}€`, hint: "Entrega el mismo día" },
      { label: "Albacete · 10 – 19 kg", value: `${Number(t.pkg_medium).toFixed(2)}€`, hint: "Entrega el mismo día" },
      { label: "Albacete · 20 – 30 kg", value: `${Number(t.pkg_heavy).toFixed(2)}€`, hint: "Entrega el mismo día" },
      {
        label: "Villarrobledo · hasta 10 kg",
        value: `${Number(t.pkg_villarrobledo).toFixed(2)}€`,
        hint: "Recogida en Albacete, entrega en 24 h",
      },
    ],
    business: {
      eyebrow: "Tu negocio sigue en marcha",
      title: "Mensajería local para empresas y profesionales",
      text: [
        "¿Trabajas en una gestoría o un despacho de Albacete? Recogemos sobres y documentación en tu oficina y los entregamos en el día en otra dirección de la capital. Puedes seguir el envío y comprobar la firma del destinatario.",
        "Un servicio de reparto local para gestorías, asesorías, despachos, comercios y otros profesionales que necesitan mover documentación o paquetes sin desplazarse.",
      ],
      listTitle: "¿Qué puedes enviar?",
      list: [
        "Documentos y sobres entre oficinas y despachos.",
        "Paquetes para clientes de tu comercio.",
        "Material y pequeños suministros entre negocios.",
        "Objetos personales y paquetes entre particulares.",
      ],
      note: {
        title: "Describe el contenido y prepara el paquete",
        text: "Indica peso y dimensiones para comprobar que el envío se adapta al servicio. Protege el contenido antes de la recogida.",
      },
    },
    steps: {
      eyebrow: "De tu dirección a su puerta",
      title: "Cómo solicitar tu envío de paquetes",
      items: [
        {
          title: "Indica las direcciones",
          text: "Escribe el punto de recogida y el destino en Albacete o Villarrobledo.",
        },
        {
          title: "Detalla el paquete",
          text: "Indica contenido, peso y dimensiones, y los datos necesarios para coordinar la entrega.",
        },
        {
          title: "Revisa y confirma",
          text: "Consulta el precio final, la disponibilidad y las condiciones antes de contratar.",
        },
        {
          title: "Coordina la entrega",
          text: "Utiliza el seguimiento y el chat para coordinarte durante el servicio. El receptor firma al recibir el envío.",
        },
      ],
    },
    tips: {
      eyebrow: "Preparado para el reparto",
      title: "Ayúdanos a entregar tu paquete a la primera",
      text: "Un paquete protegido y unos datos correctos facilitan la recogida y la entrega.",
      items: [
        "Embala y cierra el paquete antes de la recogida.",
        "Indica el peso y las medidas reales del envío.",
        "Comprueba la dirección, la planta y el nombre del destinatario.",
        "Asegúrate de que haya alguien disponible para recibirlo.",
        "Consulta antes de contratar cualquier necesidad especial de transporte.",
      ],
    },
    faqTitle: "Preguntas frecuentes sobre mensajería local en Albacete",
    faq: (t) => [
      {
        q: "¿Cuánto cuesta el servicio de reparto local en Albacete?",
        a: `Los envíos locales parten de ${eur(t.pkg_light)}. Indica las direcciones y las características del paquete para consultar el precio final antes de contratar.`,
      },
      {
        q: "¿Hacéis entregas el mismo día en Albacete?",
        a: "Sí, el servicio local está pensado para recoger y entregar el mismo día dentro de Albacete capital. Consulta la disponibilidad y los horarios durante la reserva antes de confirmar.",
      },
      {
        q: "¿Cuánto tarda un envío de Albacete a Villarrobledo?",
        a: `El servicio desde Albacete a Villarrobledo tiene un plazo de entrega de 24 horas y parte de ${eur(t.pkg_villarrobledo)} para paquetes de hasta 10 kg. Revisa las condiciones y el horario de recogida al reservar.`,
      },
      {
        q: "¿Qué peso puede tener el paquete?",
        a: "En Albacete capital puedes enviar paquetes de hasta 30 kg. Para el servicio desde Albacete a Villarrobledo, el límite anunciado es de 10 kg. Indica también las dimensiones para comprobar que el envío se adapta al servicio.",
      },
      {
        q: "¿Puedo enviar documentación de mi empresa?",
        a: "Sí. La mensajería local para empresas y profesionales permite enviar documentos y sobres entre oficinas, gestorías, asesorías y despachos, además de paquetes para clientes.",
      },
      {
        q: "¿La entrega incluye firma del destinatario?",
        a: "Sí, el servicio incluye firma del receptor en la entrega. Facilita correctamente sus datos y comprueba que pueda recibir el envío.",
      },
      {
        q: "¿Puedo utilizar el servicio siendo particular?",
        a: "Sí. También puedes solicitar el envío de documentos y paquetes entre particulares. Indica las direcciones y las características del envío para consultar el precio.",
      },
      {
        q: "¿Y si necesito transportar un mueble o un electrodoméstico?",
        a: "Para objetos voluminosos, consulta nuestros portes en Albacete. Si vas a trasladar una habitación o un piso pequeño, elige pequeñas mudanzas.",
        link: { text: "portes en Albacete", href: "/portes-albacete" },
      },
    ],
    closing: {
      title: "Tu próximo envío, listo para salir",
      text: "Reparto local en Albacete el mismo día o entrega en Villarrobledo en 24 horas. Consulta el precio y continúa con tu solicitud.",
      cta: () => "Consultar precio de mi envío",
      note: (t) =>
        `Albacete desde ${eur(t.pkg_light)} · Villarrobledo desde ${eur(t.pkg_villarrobledo)}`,
    },
    blog: {
      title: "Guías de paquetería y mensajería local",
      posts: [
        {
          slug: "envio-de-paquetes-en-albacete",
          title: "Envío de paquetes en Albacete",
          text: "Cómo preparar y solicitar la recogida de un paquete.",
        },
        {
          slug: "reparto-entrega-mismo-dias-en-albacete",
          title: "Reparto y entrega el mismo día en Albacete",
          text: "Conoce las opciones de recogida y reparto local.",
        },
        {
          slug: "recogida-para-gestorias-en-albacete",
          title: "Recogida de documentación para gestorías",
          text: "Mensajería local para documentos y pequeños envíos profesionales.",
        },
      ],
    },
  },
};

/** Contenido + definición del servicio, listo para la plantilla de landing. */
export function getServicePage(key) {
  const service = SERVICES[key];
  const content = SERVICE_CONTENT[key];
  if (!service || !content) return null;
  return { service, content };
}
