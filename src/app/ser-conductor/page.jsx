import LandingNavbar from "@/components/landing/LandingNavbar";
import DriversSection from "@/components/landing/DriversSection";
import BlogLinks from "@/components/landing/BlogLinks";
import Footer from "@/components/landing/Footer";
import SerConductorForm from "./SerConductorForm";
import JsonLd from "@/components/seo/JsonLd";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Trabaja con tu furgoneta en Albacete",
  description:
    "Buscamos autónomos con furgoneta en Albacete. Elige los portes que te compensan, decide cuándo termina tu jornada y cobra por cada servicio. Envía tu candidatura.",
  path: "/ser-conductor",
});

const driverPosts = [
  {
    slug: "trabaja-en-albacete-con-tu-furgoneta",
    title: "Trabaja con tu furgoneta en Albacete",
    text: "Información para autónomos que buscan nuevos servicios de transporte.",
  },
  {
    slug: "entregas-ultima-milla-comercios",
    title: "Entregas de última milla para comercios",
    text: "Cómo organizar entregas sin disponer de una flota propia.",
  },
];

/**
 * Captación de conductores. Componente de servidor: el texto de presentación
 * llega en el HTML; el formulario de candidatura es el componente de cliente.
 */
export default function SerConductorPage() {
  return (
    <div className="min-h-screen bg-white">
      <LandingNavbar />
      <DriversSection asPage />
      <SerConductorForm />
      <BlogLinks title="Lecturas para autónomos con furgoneta" posts={driverPosts} />
      <Footer />
      <JsonLd data={breadcrumbJsonLd([{ name: "Quiero ser conductor", path: "/ser-conductor" }])} />
    </div>
  );
}
