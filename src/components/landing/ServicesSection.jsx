"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { useAuth } from "@/lib/AuthContext";
import { buildRequestHref } from "@/lib/requestIntent";
import { SERVICE_LIST, serviceHref } from "@/lib/services";
import { useTariffs } from "@/lib/tariffs";

/**
 * Los cuatro servicios con su precio real (leído de las tarifas vivas).
 *
 * Aquí solo se vende: qué es, qué incluye y cuánto cuesta. Las condiciones que
 * generan fricción — plantas sin ascensor, límite de objetos, que la ayuda es
 * un trabajo de dos, el coste por parada — se explican dentro del proceso de
 * compra, no antes de que el cliente sepa si le interesa.
 */
export default function ServicesSection() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const tariffs = useTariffs();

  const go = (service) => {
    const path = isAuthenticated ? "/new-request" : "/solicitar";
    router.push(buildRequestHref(path, { service }));
  };

  // Textos de las tarjetas (web de Renato, dic-2026). El título y la entrada
  // son propios de la home; `service.label` sigue siendo el del flujo.
  const cards = {
    mini_mudanza: {
      title: "Mudanzas de habitación, piso pequeño o trastero",
      text: "¿Te mudas de habitación o cambias de piso en Albacete? Reserva una furgoneta grande con conductor durante dos horas para trasladar tu colchón, tus muebles y tus cajas.",
      price: `${tariffs.mudanza_base}€`,
      unit: "2 h incluidas",
      bullets: [
        "Furgoneta grande con conductor",
        "Opción de añadir una parada en tu trastero durante la mudanza",
        "Puedes añadir subida a pisos y ayuda del conductor para cargar y descargar",
      ],
      cta: "Reservar mi mudanza",
      more: "Ver pequeñas mudanzas en Albacete",
    },
    porte: {
      title: "Portes de muebles y electrodomésticos",
      text: "¿Has comprado un sofá de segunda mano o necesitas trasladar una lavadora entre dos locales? Reserva un porte entre dos direcciones de Albacete capital. Puedes añadir la subida a pisos al reservar.",
      price: `${tariffs.porte_base}€`,
      unit: "desde · precio cerrado",
      bullets: [
        "Ideal para muebles y electrodomésticos sueltos",
        "Recogida y entrega a pie de calle, con subida a pisos opcional",
        "Seguimiento del conductor en tiempo real",
      ],
      cta: "Solicitar porte",
      more: "Ver qué incluye el porte",
    },
    porte_tienda: {
      title: "De la tienda a tu domicilio en Albacete",
      text: "Recogemos tu compra en la tienda y la llevamos a casa. También puedes organizar el reparto desde tu comercio. El servicio incluye la subida al piso si hay ascensor.",
      price: `${tariffs.tienda_base}€`,
      unit: "por servicio",
      bullets: [
        "Hasta 3 productos por servicio",
        "Entrega con subida a domicilio si hay ascensor",
        "Firma del receptor en la entrega",
        "Pensado para tiendas que quieren automatizar sus repartos",
      ],
      cta: "Solicitar recogida en tienda",
      more: "Ver condiciones de recogida en tienda",
    },
    paquete: {
      title: "Envío de paquetes en Albacete el mismo día",
      text: "¿Necesitas enviar un paquete hoy? Lo recogemos y lo entregamos el mismo día en Albacete capital. Puedes enviar documentos, sobres y paquetes de hasta 30 kg, con firma en la entrega. También hacemos envíos de Albacete a Villarrobledo en 24 horas para paquetes de hasta 10 kg.",
      price: `${Number(tariffs.pkg_light).toFixed(2)}€`,
      unit: "desde · envíos locales",
      bullets: [
        "Entrega el mismo día en Albacete capital",
        `Villarrobledo en 24 h desde ${Number(tariffs.pkg_villarrobledo).toFixed(2)}€`,
        "Firma del receptor en la entrega",
      ],
      cta: "Solicitar envío urgente",
      more: "Ver tarifas de mensajería",
    },
  };

  return (
    <section id="servicios" className="py-20 md:py-24 bg-white relative overflow-hidden">
      <div className="absolute bottom-0 left-0 w-[500px] h-[500px] bg-purple-100 rounded-full blur-3xl translate-y-1/3 -translate-x-1/3 pointer-events-none" />

      <div className="max-w-7xl mx-auto px-6 relative z-10">
        <div className="max-w-2xl mb-12">
          {/* H1 de la home: es el primer encabezado del HTML (el hero no lleva
              ninguno) y va en el servidor, fuera del Suspense del hero. */}
          <h1 className="text-3xl md:text-4xl font-black tracking-tight text-gray-900 mb-3">
            Transporte con furgoneta en Albacete
          </h1>
          <p className="text-lg text-gray-500">
            Portes, mini mudanzas y entregas para particulares y comercios. Elige qué necesitas
            mover y consulta el precio antes de reservar.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {SERVICE_LIST.map((service, i) => {
            const card = cards[service.key];
            const featured = service.key === "mini_mudanza";

            return (
              <motion.article
                key={service.key}
                initial={{ opacity: 0, y: 24 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-80px" }}
                transition={{ delay: i * 0.06, duration: 0.4 }}
                className={`rounded-3xl p-8 flex flex-col transition-shadow hover:shadow-xl ${
                  featured
                    ? "bg-[#7145d6] text-white shadow-2xl"
                    : "bg-gray-50 border border-gray-200"
                }`}
              >
                <div
                  className={`w-14 h-14 rounded-2xl flex items-center justify-center mb-6 ${
                    featured ? "bg-white/20" : "bg-white shadow-sm text-[#7145d6]"
                  }`}
                >
                  <span className="material-symbols-outlined text-3xl">{service.icon}</span>
                </div>

                <h2
                  className={`text-2xl font-bold mb-2 ${featured ? "text-white" : "text-gray-900"}`}
                >
                  {card.title}
                </h2>
                <p className={`mb-6 ${featured ? "text-white/80" : "text-gray-500"}`}>
                  {card.text}
                </p>

                <div className="flex items-end gap-2 mb-6">
                  <span
                    className={`text-4xl font-black ${featured ? "text-white" : "text-[#7145d6]"}`}
                  >
                    {card.price}
                  </span>
                  <span className={`mb-1 ${featured ? "text-white/70" : "text-gray-500"}`}>
                    {card.unit}
                  </span>
                </div>

                <ul className="space-y-3 mb-8 flex-1">
                  {card.bullets.map((bullet) => (
                    <li key={bullet} className="flex items-start gap-3 text-sm">
                      <span
                        className={`material-symbols-outlined text-xl flex-shrink-0 ${
                          featured ? "text-white/80" : "text-[#7145d6]"
                        }`}
                      >
                        check_circle
                      </span>
                      <span className={featured ? "text-white/90" : "text-gray-600"}>{bullet}</span>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-wrap items-center gap-3 mt-auto">
                  <button
                    onClick={() => go(service.key)}
                    className={`px-6 py-3 rounded-full font-semibold text-sm transition-all active:scale-95 ${
                      featured
                        ? "bg-white text-[#7145d6] hover:bg-white/90"
                        : "bg-[#7145d6] text-white hover:bg-[#5a35b0]"
                    }`}
                  >
                    {card.cta}
                  </button>
                  <Link
                    href={serviceHref(service.key)}
                    className={`text-sm font-medium underline-offset-4 hover:underline ${
                      featured ? "text-white/90" : "text-[#7145d6]"
                    }`}
                  >
                    {card.more}
                  </Link>
                </div>
              </motion.article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
