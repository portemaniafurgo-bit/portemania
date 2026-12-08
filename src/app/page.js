import { Suspense } from "react";
import LandingNavbar from "@/components/landing/LandingNavbar";
import HeroSection from "@/components/landing/HeroSection";
import ServicesSection from "@/components/landing/ServicesSection";
import HowItWorks from "@/components/landing/HowItWorks";
import SeoContent from "@/components/landing/SeoContent";
import FaqSection, { faqJsonLd } from "@/components/landing/FaqSection";
import JsonLd from "@/components/seo/JsonLd";
import GoogleReviews from "@/components/landing/GoogleReviews";
import DriversSection from "@/components/landing/DriversSection";
import BlogLinks from "@/components/landing/BlogLinks";
import Footer from "@/components/landing/Footer";
import { getTariffs } from "@/lib/tariffs.server";
import { eur } from "@/lib/serviceContent";
import { LOCAL_BUSINESS, pageMetadata } from "@/lib/seo";

// La home ya lleva la marca en el título: no pasa por el template del layout.
export const metadata = pageMetadata({
  title: "Transporte con furgoneta en Albacete | ClicyVoy",
  absolute: true,
  description:
    "Reserva portes de muebles, pequeñas mudanzas, transporte de compras a domicilio y envío de paquetes en Albacete. Consulta el precio antes de confirmar.",
  path: "/",
});

/** Preguntas frecuentes de la home, con los precios de las tarifas vivas. */
function homeFaq(t) {
  return [
    {
      q: "¿Qué servicio elijo para llevar un sofá?",
      a: `Para trasladarlo de una vivienda a otra, reserva un porte y prepáralo a pie de calle. Si lo has comprado en una tienda, la recogida en tienda incluye la subida a casa cuando hay ascensor. Cuesta ${eur(t.tienda_base)} por servicio.`,
    },
    {
      q: "¿Puedo recoger mis cosas en dos sitios?",
      a: "Sí. En una mini mudanza puedes añadir una parada intermedia al reservar. Así puedes pasar por el trastero antes de llegar al nuevo piso.",
    },
    {
      q: "¿Qué puedo enviar a Villarrobledo?",
      a: `Recogemos paquetes de hasta 10 kg en Albacete capital para entregarlos en Villarrobledo en 24 horas por ${eur(t.pkg_villarrobledo)}. Dentro de Albacete capital se admiten hasta 30 kg.`,
    },
    {
      q: "¿Cuándo sabré el precio del transporte?",
      a: "Verás el importe y las opciones de tu servicio en la reserva, antes de confirmarla.",
    },
  ];
}

const homePosts = [
  {
    slug: "transportar-un-sofa-en-albacete",
    title: "¿Cuánto cuesta transportar un sofá en Albacete?",
    text: "Qué tener en cuenta al preparar el transporte de un sofá.",
  },
  {
    slug: "pequenas-mudanzas-en-albacete",
    title: "Pequeñas mudanzas en Albacete",
    text: "Consejos para trasladar habitaciones, muebles y cajas.",
  },
  {
    slug: "reparto-entrega-mismo-dias-en-albacete",
    title: "Reparto y entrega el mismo día en Albacete",
    text: "Conoce las opciones de recogida y reparto local.",
  },
];

export default async function LandingPage() {
  const tariffs = await getTariffs();
  const faq = homeFaq(tariffs);

  return (
    <div className="min-h-screen">
      {/* En móvil el navbar va arriba y fijo; en escritorio, bajo el hero. */}
      <div className="md:hidden sticky top-0 z-50">
        <LandingNavbar />
      </div>

      <Suspense fallback={<div className="h-[620px] bg-purple-100 animate-pulse" />}>
        <HeroSection />
      </Suspense>

      <div className="hidden md:block">
        <LandingNavbar />
      </div>

      <ServicesSection />
      <HowItWorks />
      <SeoContent />
      <FaqSection title="Preguntas frecuentes antes de reservar" items={faq} />
      <GoogleReviews />
      <DriversSection />
      <BlogLinks title="Consejos para tus transportes en Albacete" posts={homePosts} />
      <Footer />

      {/* Empresa (sin valoración autoasignada) y preguntas frecuentes visibles. */}
      <JsonLd data={[{ "@context": "https://schema.org", ...LOCAL_BUSINESS }, faqJsonLd(faq)]} />
    </div>
  );
}
