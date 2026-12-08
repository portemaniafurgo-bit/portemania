import { SITE_URL } from "@/lib/blog";

export const SITE_NAME = "ClicyVoy";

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
  const url = path === "/" ? SITE_URL : `${SITE_URL}${path}`;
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
