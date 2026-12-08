import Link from "next/link";

/**
 * Lista de preguntas frecuentes (home, páginas de servicio y de comercios).
 *
 * Las respuestas son texto plano: el mismo texto va al JSON-LD `FAQPage`. Si
 * una respuesta lleva enlace, `item.link.text` es un trozo literal de `item.a`
 * y aquí solo se envuelve en un <Link>, sin cambiar el texto.
 */
export default function FaqSection({ title = "Preguntas frecuentes", eyebrow, items, className }) {
  if (!items?.length) return null;

  return (
    <section className={className || "max-w-4xl mx-auto px-6 py-16"}>
      {eyebrow && (
        <p className="text-sm font-semibold uppercase tracking-wider text-[#7145d6] mb-2">
          {eyebrow}
        </p>
      )}
      <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-8">{title}</h2>
      <div className="space-y-4">
        {items.map((item) => (
          <details
            key={item.q}
            className="group bg-gray-50 border border-gray-200 rounded-2xl px-6 py-4"
          >
            <summary className="font-semibold text-gray-900 cursor-pointer list-none flex items-center justify-between gap-4">
              {item.q}
              <span className="material-symbols-outlined text-gray-400 group-open:rotate-180 transition-transform">
                expand_more
              </span>
            </summary>
            <p className="text-gray-600 leading-relaxed mt-3">
              <AnswerText item={item} />
            </p>
          </details>
        ))}
      </div>
    </section>
  );
}

function AnswerText({ item }) {
  const { a, link } = item;
  const at = link ? a.indexOf(link.text) : -1;
  if (at < 0) return a;
  return (
    <>
      {a.slice(0, at)}
      <Link href={link.href} className="text-[#7145d6] hover:underline">
        {link.text}
      </Link>
      {a.slice(at + link.text.length)}
    </>
  );
}

/** JSON-LD `FAQPage` con el mismo texto que la lista visible. */
export function faqJsonLd(items) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: items.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: { "@type": "Answer", text: item.a },
    })),
  };
}
