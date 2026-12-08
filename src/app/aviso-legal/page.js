import Link from "next/link";
import JsonLd from "@/components/seo/JsonLd";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";

/**
 * Aviso legal: datos del titular (LSSI) e índice de las políticas.
 *
 * Es una página índice: las condiciones, la privacidad y las cookies viven en
 * /terminos, /privacidad y /cookies (no se borran ni se redirigen). Aquí solo
 * va un resumen de cada una, tomado de la web de Renato (dic-2026), y el
 * enlace al texto completo.
 */
export const metadata = pageMetadata({
  title: "Aviso legal",
  description:
    "Aviso legal de ClicyVoy: titular, NIF, domicilio y correo de contacto, con el resumen y los enlaces a las condiciones del servicio, la política de privacidad y la de cookies.",
  path: "/aviso-legal",
});

// Mismo correo de contacto que el resto de páginas legales.
const CONTACT_EMAIL = "portemaniafurgo@gmail.com";

const owner = [
  ["Nombre comercial", "ClicyVoy"],
  ["Titular", "Renato Calero Martínez"],
  ["NIF", "74522609X"],
  ["Domicilio profesional", "Calle Gerona, 15, 02006 Albacete (España)"],
];

const index = [
  { href: "#titular", label: "Titular y contacto" },
  { href: "/terminos", label: "Términos y condiciones" },
  { href: "/privacidad", label: "Política de privacidad" },
  { href: "/cookies", label: "Política de cookies" },
];

export default function AvisoLegalPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-12 space-y-8">
      <div>
        <h1 className="text-3xl font-display font-bold text-foreground">Aviso legal y políticas de ClicyVoy</h1>
        <p className="text-sm text-muted-foreground mt-2">Actualizado el 6 de diciembre de 2026</p>
      </div>

      <nav aria-label="Contenido del aviso legal">
        <ul className="text-sm space-y-1 list-disc list-inside">
          {index.map((item) => (
            <li key={item.href}>
              <Link href={item.href} className="text-primary hover:underline">
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <section id="titular" className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">Titular y contacto</h2>
        <dl className="text-sm text-muted-foreground leading-relaxed space-y-1">
          {owner.map(([label, value]) => (
            <div key={label}>
              <dt className="inline font-semibold text-foreground">{label}: </dt>
              <dd className="inline">{value}</dd>
            </div>
          ))}
          <div>
            <dt className="inline font-semibold text-foreground">Correo de atención: </dt>
            <dd className="inline">
              <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>
            </dd>
          </div>
        </dl>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Desde esta web puedes consultar y reservar servicios de transporte. Utiliza los contenidos,
          el chat y el seguimiento para gestionar tu servicio. Respeta la privacidad de las demás
          personas y los derechos sobre fotografías, textos y marcas.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">Condiciones del servicio</h2>
        <h3 className="text-base font-heading font-semibold text-foreground">Qué puedes reservar</h3>
        <p className="text-sm text-muted-foreground leading-relaxed">
          ClicyVoy pone en contacto a particulares y comercios con conductores profesionales. En
          Albacete puedes solicitar portes, pequeñas mudanzas, recogidas en tienda y reparto de
          paquetes. La ruta de Albacete a Villarrobledo corresponde al servicio de paquetería con
          entrega en 24 horas.
        </p>
        <h3 className="text-base font-heading font-semibold text-foreground">Precio y confirmación</h3>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Introduce las direcciones, describe la carga y revisa el resumen antes de confirmar.
          Comprueba el precio final con impuestos, la fecha, los accesos y si están incluidas la
          subida a pisos, la ayuda para cargar, las paradas o las horas adicionales. En una
          recogida en tienda, el importe corresponde al transporte de tu compra.
        </p>
        <h3 className="text-base font-heading font-semibold text-foreground">Cancelaciones y desistimiento</h3>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Puedes cancelar sin coste una solicitud pendiente de asignación. Si ya hay conductor,
          consulta las condiciones comunicadas al reservar y contacta con atención al cliente. Para
          consumidores, el transporte de bienes contratado para una fecha o periodo específicos está
          exceptuado del derecho de desistimiento conforme al artículo 103.l del texto refundido de
          la Ley General para la Defensa de los Consumidores y Usuarios. Esta excepción es
          independiente de las opciones de cancelación ofrecidas al reservar.
        </p>
        <h3 className="text-base font-heading font-semibold text-foreground">Incidencias con el transporte</h3>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Si la mercancía llega dañada, deja constancia en la entrega cuando sea posible. Envía al
          correo de atención la referencia del servicio, una descripción y, si las tienes,
          fotografías del embalaje y del daño. Puedes reclamar aunque no hayas contratado un seguro
          adicional. Se aplican los plazos, responsabilidades y tribunales competentes que
          correspondan por ley.
        </p>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Consulta el texto completo en los{" "}
          <Link href="/terminos" className="text-primary hover:underline">términos y condiciones</Link>.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">Política de privacidad</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Renato Calero Martínez, titular de ClicyVoy, es el responsable del tratamiento. Puedes
          contactar con él en el correo indicado en el apartado de titularidad.
        </p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>
            <strong>Clientes.</strong> Usamos tus datos de contacto, direcciones y detalles de la
            carga para preparar la reserva y ejecutar el servicio. Las fotos y los mensajes que
            facilites permiten coordinar la recogida y resolver incidencias.
          </li>
          <li>
            <strong>Destinatarios.</strong> Si recibes un envío solicitado por otra persona o por
            una tienda, esa persona o comercio facilita los datos de entrega. Usamos tu nombre,
            dirección y contacto por el interés legítimo de coordinar y acreditar la entrega. En los
            servicios que lo prevén se recoge la firma de recepción.
          </li>
          <li>
            <strong>Conductores.</strong> Para estudiar tu candidatura y gestionar la colaboración
            comprobamos los datos de identidad, permiso, vehículo, seguro y alta profesional.
            Durante el transporte, la ubicación del conductor permite al cliente seguir su pedido.
          </li>
          <li>
            <strong>Pagos y facturación.</strong> Gestionamos el cobro para ejecutar la reserva y
            conservamos la documentación de facturación por obligación legal.
          </li>
        </ul>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Puedes solicitar acceso, rectificación, supresión, limitación, oposición o portabilidad,
          según corresponda, y retirar tu consentimiento para los usos que se basen en él. Escribe
          al correo de atención indicando tu solicitud. Puedes reclamar ante la{" "}
          <a href="https://www.aepd.es/" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
            Agencia Española de Protección de Datos
          </a>
          .
        </p>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Consulta los proveedores, los plazos de conservación, la baja de cuenta y las
          transferencias internacionales en la{" "}
          <Link href="/privacidad" className="text-primary hover:underline">política de privacidad</Link>.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">Política de cookies</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Las tecnologías opcionales requieren tu consentimiento previo cuando así lo exige la ley.
          Puedes borrar los datos de un sitio desde la configuración de privacidad de tu navegador.
          Al eliminar los datos de autenticación puede que tengas que iniciar sesión de nuevo.
        </p>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Consulta las finalidades y duraciones en la{" "}
          <Link href="/cookies" className="text-primary hover:underline">política de cookies</Link>.
        </p>
      </section>

      <p className="text-sm">
        <Link href="/" className="text-primary hover:underline">Volver a ClicyVoy</Link>
      </p>
      <JsonLd data={breadcrumbJsonLd([{ name: "Aviso legal", path: "/aviso-legal" }])} />
    </div>
  );
}
