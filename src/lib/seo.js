import { SITE_URL } from "@/lib/blog";

export const SITE_NAME = "ClicyVoy";

/** URL absoluta de una ruta del sitio. */
export function absoluteUrl(path = "/") {
  return path === "/" ? SITE_URL : `${SITE_URL}${path}`;
}

/** Empresa que presta los servicios (proveedor de los `Service`). */
export const LOCAL_BUSINESS = {
  "@type": "LocalBusiness",
  name: SITE_NAME,
  url: SITE_URL,
  areaServed: "Albacete",
};

/**
 * JSON-LD `Service` con su `Offer`. `price` es el número de la tarifa viva
 * (el mismo que se ve en la página), con IVA incluido.
 */
export function serviceJsonLd({ name, description, serviceType, path, price }) {
  const url = absoluteUrl(path);
  const data = {
    "@context": "https://schema.org",
    "@type": "Service",
    name,
    description,
    serviceType,
    url,
    areaServed: { "@type": "City", name: "Albacete" },
    provider: LOCAL_BUSINESS,
  };
  const amount = Number(price);
  if (Number.isFinite(amount) && amount > 0) {
    data.offers = {
      "@type": "Offer",
      price: amount.toFixed(2),
      priceCurrency: "EUR",
      url,
      priceSpecification: {
        "@type": "PriceSpecification",
        price: amount.toFixed(2),
        priceCurrency: "EUR",
        valueAddedTaxIncluded: true,
      },
    };
  }
  return data;
}

/**
 * JSON-LD `BreadcrumbList`. `items` = [{ name, path }], sin incluir "Inicio"
 * (se añade siempre como primer elemento).
 */
export function breadcrumbJsonLd(items) {
  const trail = [{ name: "Inicio", path: "/" }, ...items];
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: trail.map((item, i) => ({
      "@type": "ListItem",
      position: i + 1,
      name: item.name,
      item: absoluteUrl(item.path),
    })),
  };
}

/**
 * Metadatos de una página pública: title, description, canonical, Open Graph
 * y Twitter.
 *
 * - `title` va SIN la marca: el template del layout añade " | ClicyVoy".
 *   Con `absolute: true` se usa tal cual (la home, que ya lleva la marca).
 * - Next fusiona los metadatos de forma superficial: si la página define
 *   `openGraph`, sustituye entero el del layout. Por eso aquí se repiten
 *   `siteName`, `locale` y `type`.
 * - El título de Open Graph no pasa por el template: se le pone la marca aquí.
 */
export function pageMetadata({ title, description, path = "/", absolute = false, keywords }) {
  const url = absoluteUrl(path);
  const fullTitle = absolute ? title : `${title} | ${SITE_NAME}`;

  return {
    title: absolute ? { absolute: title } : title,
    description,
    ...(keywords ? { keywords } : {}),
    alternates: { canonical: url },
    openGraph: {
      type: "website",
      locale: "es_ES",
      siteName: SITE_NAME,
      url,
      title: fullTitle,
      description,
    },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description,
    },
  };
}
