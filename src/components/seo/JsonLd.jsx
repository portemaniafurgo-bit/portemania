/**
 * Datos estructurados schema.org en la página (guía de Next: JSON-LD).
 * Se escapa "<" para que ningún texto pueda cerrar la etiqueta <script>.
 */
export default function JsonLd({ data }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}
