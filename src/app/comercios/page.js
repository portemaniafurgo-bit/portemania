import Image from "next/image";
import Link from "next/link";
import LandingNavbar from "@/components/landing/LandingNavbar";
import Footer from "@/components/landing/Footer";
import FaqSection, { faqJsonLd } from "@/components/landing/FaqSection";
import BlogLinks from "@/components/landing/BlogLinks";
import { CheckList, Eyebrow, Note } from "@/components/landing/ServiceLanding";
import JsonLd from "@/components/seo/JsonLd";
import { getTariffs } from "@/lib/tariffs.server";
import { eur } from "@/lib/serviceContent";
import { serviceHref } from "@/lib/services";
import { breadcrumbJsonLd, pageMetadata, serviceJsonLd } from "@/lib/seo";

/**
 * Página B2B para comercios de Albacete (web de Renato, dic-2026).
 *
 * No es un servicio propio del flujo de compra: vende la "recogida en tienda"
 * (`porte_tienda`) a negocios, así que NO está en SERVICE_LIST y su botón
 * lleva al asistente con ese servicio. Precios de las tarifas vivas.
 */
export const metadata = pageMetadata({
  title: "Servicio de reparto para comercios en Albacete",
  description:
    "Entrega las compras de tu tienda de muebles o electrodomésticos a domicilio en Albacete. Recogida en el comercio, seguimiento del conductor y firma en la entrega.",
  path: "/comercios",
});

export const revalidate = 3600;

const H1 = "Servicio de reparto para comercios en Albacete";
const LEAD =
  "¿Has vendido una lavadora o un sofá y tu cliente necesita que se lo lleves a casa? Reserva la recogida en tu tienda, indica los accesos del domicilio y sigue la entrega hasta que el cliente firme la recepción.";
const START_HREF = "/solicitar?service=porte_tienda";

const options = [
  {
    icon: "chair",
    title: "Entrega de muebles y electrodomésticos",
    text: "Organiza el transporte de muebles, lavadoras y otras compras que necesitan una furgoneta. Indica el tamaño de los objetos y los accesos del domicilio antes de contratar.",
    href: serviceHref("porte_tienda"),
    link: "Ver recogida y entrega de compras",
  },
  {
    icon: "inventory_2",
    title: "Reparto de paquetes para comercios",
    text: "Para pedidos pequeños, elige mensajería local con entrega el mismo día en Albacete capital. También puedes enviar paquetes a Villarrobledo en 24 horas.",
    href: serviceHref("paquete"),
    link: "Ver reparto local y paquetería",
  },
  {
    icon: "apartment",
    title: "Transporte entre locales y oficinas",
    text: "Si necesitas trasladar mobiliario u objetos entre dos direcciones de tu empresa, detalla la carga y consulta las opciones del servicio de portes.",
    href: serviceHref("porte"),
    link: "Ver portes para empresas",
  },
];

const steps = [
  { title: "Prepara la compra", text: "Ten el pedido pagado, embalado y listo para su recogida." },
  {
    title: "Solicita el servicio",
    text: "Indica las direcciones, las características de la carga y los datos para coordinar la entrega.",
  },
  {
    title: "Revisa las condiciones",
    text: "Consulta precio y disponibilidad antes de confirmar. La aceptación depende de los conductores disponibles.",
  },
  {
    title: "Coordina el reparto",
    text: "Utiliza el seguimiento y el chat para organizar la entrega con el conductor.",
  },
];

const shops = [
  {
    name: "Ocasiones La Moneta",
    place: "Comercio en Albacete",
    url: "https://www.ocasioneslamoneta.es/",
    // Logo horizontal (500x161) de la web de Renato, dic-2026.
    image: { src: "/ocasiones-la-moneta.png", width: 500, height: 161 },
  },
];

const faq = [
  {
    q: "¿Puedo contratar entregas a domicilio para mi tienda en Albacete?",
    a: "Sí. Puedes solicitar la recogida desde tu comercio y la entrega en el domicilio del cliente. Detalla la compra y los accesos para comprobar que el servicio se adapta al transporte.",
  },
  {
    q: "¿Qué diferencia hay entre transportar una compra y enviar un paquete?",
    a: "La recogida en tienda está orientada a compras voluminosas que necesitan furgoneta. Para documentos y paquetes, consulta el servicio de mensajería local. Cada servicio tiene sus tarifas y condiciones.",
    link: { text: "mensajería local", href: serviceHref("paquete") },
  },
  {
    q: "¿Ofrecéis reparto el mismo día para comercios?",
    a: "La mensajería local permite entregas el mismo día en Albacete capital. Para recogidas de compras voluminosas, consulta la disponibilidad y el horario antes de contratar; no hay una hora de aceptación garantizada.",
  },
  {
    q: "¿Necesito tener una furgoneta propia?",
    a: "Puedes solicitar el transporte con furgoneta y conductor a través de ClicyVoy. Prepara la carga y facilita los datos de recogida y entrega.",
  },
  {
    q: "¿Se incluye el montaje o la instalación de la compra?",
    a: "El montaje de muebles, la instalación de electrodomésticos y la retirada del aparato antiguo no se anuncian como incluidos. Consulta cualquier necesidad adicional antes de contratar.",
  },
];

const posts = [
  {
    slug: "entregas-ultima-milla-comercios",
    title: "Entregas de última milla para comercios",
    text: "Cómo organizar entregas sin disponer de una flota propia.",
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
];

export default async function ComerciosPage() {
  const tariffs = await getTariffs();
  const shopPrice = eur(tariffs.tienda_base);

  return (
    <div className="min-h-screen bg-white">
      <LandingNavbar />

      {/* Cabecera (misma plantilla que las páginas de servicio) */}
      <header className="bg-[#7145d6] text-white">
        <div className="max-w-5xl mx-auto px-6 py-16 md:py-24">
          <nav aria-label="Migas de pan" className="text-sm text-white/70 mb-6">
            <Link href="/" className="hover:text-white">
              Inicio
            </Link>
            <span className="mx-2">/</span>
            <span className="text-white">Comercios</span>
          </nav>

          <p className="text-sm font-semibold uppercase tracking-wider text-white/70 mb-2">
            Tiendas locales · Albacete
          </p>
          <h1 className="text-4xl md:text-5xl font-black tracking-tight leading-tight max-w-3xl">
            {H1}
          </h1>
          <p className="text-lg md:text-xl text-white/85 mt-4 max-w-2xl font-light">{LEAD}</p>

          <ul className="flex flex-wrap gap-x-6 gap-y-2 mt-6 text-sm text-white/85">
            {["Precio antes de contratar", "Entrega a domicilio", "Firma del receptor"].map((item) => (
              <li key={item} className="flex items-center gap-2">
                <span className="material-symbols-outlined text-xl text-white/80">check_circle</span>
                {item}
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center gap-4 mt-8">
            <Link
              href={START_HREF}
              className="bg-white text-[#7145d6] font-semibold px-7 py-3.5 rounded-full hover:bg-white/90 transition-colors shadow-lg"
            >
              Solicitar transporte para mi tienda
            </Link>
            <Link href="#comercios" className="text-white/90 text-sm font-medium underline-offset-4 hover:underline">
              Ver comercios colaboradores
            </Link>
          </div>
        </div>
      </header>

      {/* Qué puede contratar un comercio */}
      <section className="max-w-4xl mx-auto px-6 py-16">
        <Eyebrow text="De tu mostrador a su casa" />
        <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-2">
          Entregas a domicilio para tiendas de muebles y electrodomésticos
        </h2>
        <p className="text-gray-600 leading-relaxed text-lg">
          Ofrece una solución de transporte a quienes compran productos voluminosos. Coordina la
          recogida desde tu negocio y facilita que el cliente reciba la compra en casa.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mt-8">
          {options.map((option) => (
            <div key={option.title} className="bg-gray-50 border border-gray-200 rounded-2xl p-6 flex flex-col">
              <span className="material-symbols-outlined text-[#7145d6] text-3xl">{option.icon}</span>
              <h3 className="text-lg font-bold text-gray-900 mt-3 mb-1">{option.title}</h3>
              <p className="text-gray-600 text-sm leading-relaxed flex-1">{option.text}</p>
              <Link
                href={option.href}
                className="inline-flex items-center gap-1 mt-4 text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline"
              >
                {option.link}
                <span className="material-symbols-outlined text-lg">arrow_forward</span>
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* Precio */}
      <section className="bg-gray-50 border-y border-gray-200">
        <div className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text="Un transporte para cada compra" />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-4">
            Recogida en tienda y entrega a domicilio por {shopPrice}
          </h2>
          <div className="space-y-4 text-gray-600 leading-relaxed">
            <p>
              El servicio de recogida de compras cuesta {shopPrice} por servicio, con IVA incluido
              y hasta 3 productos. Revisa el importe final antes de confirmar.
            </p>
            <p>
              Para documentos y paquetes, la mensajería local en Albacete parte de{" "}
              {eur(tariffs.pkg_light)}. Elige el servicio según las características de tu envío.
            </p>
          </div>
          <Link
            href={serviceHref("porte_tienda")}
            className="inline-flex items-center gap-1 mt-4 text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline"
          >
            Consultar el servicio de transporte para tiendas
            <span className="material-symbols-outlined text-lg">arrow_forward</span>
          </Link>

          <div className="bg-white border border-gray-200 rounded-2xl p-6 mt-8">
            <h3 className="text-lg font-bold text-gray-900 mb-3">Prepara la entrega con tu cliente</h3>
            <CheckList
              items={[
                "Indica la dirección de la tienda y del destinatario.",
                "Detalla el número de objetos, su peso y dimensiones.",
                "Comprueba el horario de recogida y los accesos.",
                "Coordina que haya alguien para recibir y firmar.",
              ]}
            />
          </div>
          <Note
            className="mt-6"
            note={{
              title: "Subida a domicilio con ascensor",
              text: "La recogida en tienda incluye subida al piso si hay ascensor. Si la compra no cabe o el edificio no tiene ascensor, consulta las opciones antes de contratar.",
            }}
          />
        </div>
      </section>

      {/* Cómo se contrata */}
      <section>
        <div className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text="Tú atiendes tu negocio" />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-8">
            Cómo contratar el transporte de tus pedidos
          </h2>
          <ol className="grid grid-cols-1 sm:grid-cols-2 gap-6">
            {steps.map((step, i) => (
              <li key={step.title} className="bg-white rounded-3xl border border-gray-200 p-8">
                <div className="w-12 h-12 rounded-full bg-[#7145d6] text-white flex items-center justify-center font-bold text-xl shadow-md mb-5">
                  {i + 1}
                </div>
                <h3 className="text-xl font-bold text-gray-900 mb-2">{step.title}</h3>
                <p className="text-gray-500 leading-relaxed">{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Comercios que ya trabajan con ClicyVoy */}
      <section id="comercios" className="bg-gray-50 border-y border-gray-200 scroll-mt-20">
        <div className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text="Comercio local" />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-2">
            Comercios de Albacete que confían en ClicyVoy
          </h2>
          <p className="text-gray-600 leading-relaxed text-lg">
            Estos son los negocios que ya utilizan nuestros servicios para transportar sus productos
            hasta sus clientes.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-8">
            {shops.map((shop) => (
              <a
                key={shop.name}
                href={shop.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`Visitar la web de ${shop.name}`}
                className="group bg-white border border-gray-200 rounded-2xl p-6 flex items-center gap-6 hover:shadow-xl transition-shadow"
              >
                <Image
                  src={shop.image.src}
                  alt={shop.name}
                  width={shop.image.width}
                  height={shop.image.height}
                  sizes="(min-width: 640px) 160px, 112px"
                  className="w-28 sm:w-40 h-auto rounded-xl flex-shrink-0"
                />
                <div>
                  <h3 className="text-lg font-bold text-gray-900">{shop.name}</h3>
                  <p className="text-gray-500 text-sm">{shop.place}</p>
                  <span className="inline-flex items-center gap-1 mt-3 text-sm font-medium text-[#7145d6] group-hover:underline underline-offset-4">
                    Visitar su web
                    <span className="material-symbols-outlined text-lg">open_in_new</span>
                  </span>
                </div>
              </a>
            ))}
          </div>
        </div>
      </section>

      <FaqSection
        eyebrow="Dudas de tu negocio"
        title="Preguntas frecuentes sobre transporte para comercios"
        items={faq}
      />

      {/* Cierre */}
      <section className="bg-[#7145d6] text-white">
        <div className="max-w-4xl mx-auto px-6 py-16">
          <h2 className="text-2xl md:text-3xl font-black tracking-tight">
            Tu próxima venta también puede llegar a casa
          </h2>
          <p className="text-lg text-white/85 mt-3 font-light">
            Organiza el transporte desde tu comercio en Albacete y consulta el precio antes de
            confirmar.
          </p>
          <Link
            href={START_HREF}
            className="inline-flex items-center gap-2 mt-8 bg-white text-[#7145d6] font-semibold px-7 py-3.5 rounded-full hover:bg-white/90 transition-colors shadow-lg"
          >
            Solicitar una entrega para mi comercio
            <span className="material-symbols-outlined text-lg">arrow_forward</span>
          </Link>
        </div>
      </section>

      <BlogLinks title="Reparto y transporte para tu negocio" posts={posts} />

      <Footer />

      <JsonLd
        data={[
          serviceJsonLd({
            name: H1,
            description: LEAD,
            serviceType: "Reparto para comercios",
            path: "/comercios",
            price: tariffs.tienda_base,
          }),
          faqJsonLd(faq),
          breadcrumbJsonLd([{ name: "Comercios", path: "/comercios" }]),
        ]}
      />
    </div>
  );
}
