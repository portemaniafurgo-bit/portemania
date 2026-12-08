import Link from "next/link";
import { serviceHref } from "@/lib/services";
import { getTariffs } from "@/lib/tariffs.server";
import { eur } from "@/lib/serviceContent";

const shopSteps = [
  {
    icon: "storefront",
    title: "Recogida en tu tienda",
    text: "Indica la dirección del comercio y la del cliente. El conductor recoge el pedido en tu establecimiento para llevarlo al domicilio indicado.",
  },
  {
    icon: "elevator",
    title: "Entrega hasta el piso",
    text: "Si el edificio tiene ascensor, la subida al domicilio está incluida. Así puedes explicar al cliente dónde recibirá su compra antes de cerrar la venta.",
  },
  {
    icon: "draw",
    title: "Seguimiento y firma",
    text: "Tu cliente puede seguir el reparto en el mapa. Cuando recibe el pedido, firma la entrega y tu comercio dispone de un justificante.",
  },
];

/**
 * Bloque de texto indexable de la home: el reparto para comercios y el texto
 * que enlaza con las cuatro landings de servicio (refuerzo interno de enlazado).
 * El H1 de la home está en ServicesSection, antes que cualquier H2.
 *
 * Componente de servidor a propósito: el texto tiene que estar en el HTML que
 * recibe el buscador, no aparecer después por hidratación.
 */
export default async function SeoContent() {
  const tariffs = await getTariffs();

  return (
    <section className="py-20 md:py-24 bg-gray-50 border-t border-gray-100">
      <div className="max-w-4xl mx-auto px-6">
        {/* Reparto para comercios */}
        <h2 className="text-3xl md:text-4xl font-black tracking-tight text-gray-900 mb-2 leading-tight">
          ¿Se lo lleváis a casa?
          <br />
          <span className="text-[#7145d6]">Ahora puedes decir que sí.</span>
        </h2>
        <div className="space-y-5 text-gray-600 leading-relaxed">
          <p>
            Tu comercio vende y ClicyVoy se encarga de llevar la compra a casa de tu cliente.
            Únete a los comercios que confían sus entregas a nuestro servicio de transporte en
            Albacete.
          </p>
          <p>
            <strong className="text-gray-900">{eur(tariffs.tienda_base)} por entrega</strong>,
            hasta 3 productos por servicio.
          </p>
          <p>
            Comercios de Albacete que confían en ClicyVoy.{" "}
            <Link href="/comercios" className="text-[#7145d6] hover:underline">
              Conoce los comercios que usan nuestros servicios
            </Link>
            .
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-8">
          {shopSteps.map((step) => (
            <div key={step.title} className="bg-white border border-gray-200 rounded-2xl p-6">
              <span className="material-symbols-outlined text-[#7145d6] text-3xl">{step.icon}</span>
              <h3 className="text-lg font-bold text-gray-900 mt-3 mb-1">{step.title}</h3>
              <p className="text-gray-600 text-sm leading-relaxed">{step.text}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 mt-8 mb-16">
          <Link
            href="/solicitar?service=porte_tienda"
            className="px-6 py-3 rounded-full font-semibold text-sm transition-all active:scale-95 bg-[#7145d6] text-white hover:bg-[#5a35b0]"
          >
            Contratar un reparto
          </Link>
          <Link
            href={serviceHref("porte_tienda")}
            className="text-sm font-medium underline-offset-4 hover:underline text-[#7145d6]"
          >
            Consultar condiciones
          </Link>
        </div>

        <h2 className="text-3xl md:text-4xl font-black tracking-tight text-gray-900 mb-6 leading-tight">
          Portes, mini mudanzas, envío de paquetes y transporte con furgoneta en Albacete
        </h2>

        <div className="prose-clicyvoy space-y-5 text-gray-600 leading-relaxed">
          <p>
            En <strong>ClicyVoy</strong> puedes contratar una <strong>furgoneta con conductor en
            Albacete</strong> para hacer portes, mini mudanzas, recogidas en tiendas, transporte de
            paquetes y traslados de objetos voluminosos de forma rápida y completamente online. Ves
            el precio antes de reservar y sigues al conductor en tiempo real desde el móvil.
          </p>
          <p>
            También trabajamos con comercios que quieren entregar a sus clientes sin contratar
            personal propio. Si tienes una tienda —de electrodomésticos, muebles o cualquier
            producto voluminoso— puedes automatizar tus repartos con nosotros: cada entrega queda
            geolocalizada y firmada por quien la recibe.
          </p>

          <h3 className="text-2xl font-bold text-gray-900 pt-4">Nuestros servicios</h3>
          <p>Realizamos distintos tipos de transporte adaptados a cada necesidad:</p>
          <ul className="space-y-2 list-disc list-inside marker:text-[#7145d6]">
            <li>
              <Link href={serviceHref("porte")} className="text-[#7145d6] hover:underline">
                Portes de muebles y electrodomésticos
              </Link>{" "}
              en Albacete capital.
            </li>
            <li>
              <Link href={serviceHref("mini_mudanza")} className="text-[#7145d6] hover:underline">
                Mini mudanzas
              </Link>{" "}
              para habitaciones, estudios y pisos pequeños.
            </li>
            <li>
              <Link href={serviceHref("porte_tienda")} className="text-[#7145d6] hover:underline">
                Recogidas y entregas en tiendas
              </Link>
              , para particulares y para comercios.
            </li>
            <li>Transporte de compras hechas en Wallapop o Facebook Marketplace.</li>
            <li>
              <Link href={serviceHref("paquete")} className="text-[#7145d6] hover:underline">
                Envío de paquetes en Albacete y Villarrobledo
              </Link>
              .
            </li>
            <li>Transporte de objetos grandes que no caben en un turismo.</li>
          </ul>

          <h3 className="text-2xl font-bold text-gray-900 pt-4">
            Reserva una furgoneta con conductor en minutos
          </h3>
          <p>
            Con ClicyVoy no necesitas alquilar una furgoneta ni conducir un vehículo grande. Los
            conductores usan su propia furgoneta y se encargan del transporte: tú solo indicas
            dónde recogemos y dónde entregamos. Durante la reserva puedes añadir la ayuda del
            conductor si el servicio lo requiere.
          </p>

          <h4 className="text-xl font-bold text-gray-900 pt-4">¿Por qué elegir ClicyVoy?</h4>
          <p>
            Cada vez más personas buscan una forma rápida de transportar una compra, hacer un
            traslado pequeño o mover objetos voluminosos sin esperar varios días. Con nosotros
            tienes:
          </p>
          <ul className="space-y-2 list-disc list-inside marker:text-[#7145d6]">
            <li>Reserva online en pocos minutos, sin llamadas ni presupuestos.</li>
            <li>Conductores verificados, con su documentación revisada.</li>
            <li>Precio transparente y cerrado antes de contratar.</li>
            <li>Seguimiento del conductor en tiempo real.</li>
            <li>Chat directo durante el servicio.</li>
            <li>Distintos tipos de transporte según lo que necesites mover.</li>
          </ul>
          <p>
            Además ofrecemos <strong>envío de paquetería urgente a Villarrobledo</strong>, con
            recogida en Albacete y entrega a domicilio en 24 horas.
          </p>

          <h3 className="text-2xl font-bold text-gray-900 pt-4">
            El transporte que necesitas, cuando lo necesitas
          </h3>
          <p>
            Tanto si necesitas hacer un porte, una mini mudanza, recoger una compra en una tienda o
            enviar un paquete —como si eres un comercio que quiere externalizar sus entregas— en
            ClicyVoy encontrarás una forma rápida, cómoda y segura de resolverlo. Solicita tu
            servicio online y descubre otra manera de mover cosas grandes sin complicaciones.
          </p>
        </div>
      </div>
    </section>
  );
}
