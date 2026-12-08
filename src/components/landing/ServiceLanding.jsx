import Link from "next/link";
import LandingNavbar from "@/components/landing/LandingNavbar";
import Footer from "@/components/landing/Footer";
import FaqSection, { faqJsonLd } from "@/components/landing/FaqSection";
import BlogLinks from "@/components/landing/BlogLinks";
import { getServicePage, resolve } from "@/lib/serviceContent";
import { getTariffs } from "@/lib/tariffs.server";
import JsonLd from "@/components/seo/JsonLd";
import { breadcrumbJsonLd, pageMetadata, serviceJsonLd } from "@/lib/seo";

/**
 * Plantilla de las páginas de servicio (`/portes-albacete`, `/mini-mudanzas-albacete`…).
 *
 * Componente de servidor con las tarifas vivas: el precio que indexa Google es
 * el mismo que verá el cliente al reservar, y cambiarlo en Ajustes se refleja
 * sin desplegar.
 *
 * Cada bloque (usos, precios, pasos, consejos, cierre, blog) solo se pinta si
 * el contenido del servicio lo trae: ver `serviceContent.js`.
 */
export default async function ServiceLanding({ serviceKey }) {
  const page = getServicePage(serviceKey);
  if (!page) return null;

  const { service, content } = page;
  const tariffs = await getTariffs();
  const priceRows = content.prices(tariffs);
  const faq = content.faq(tariffs);
  const startHref = `/solicitar?service=${service.key}`;
  const h1 = resolve(content.h1, tariffs);
  const highlights = resolve(content.highlights, tariffs);
  const { uses, pricing, steps, tips, business, closing, blog } = content;

  return (
    <div className="min-h-screen bg-white">
      <LandingNavbar />

      {/* Cabecera */}
      <header className="bg-[#7145d6] text-white">
        <div className="max-w-5xl mx-auto px-6 py-16 md:py-24">
          <nav aria-label="Migas de pan" className="text-sm text-white/70 mb-6">
            <Link href="/" className="hover:text-white">
              Inicio
            </Link>
            <span className="mx-2">/</span>
            <span className="text-white">{service.label}</span>
          </nav>

          <h1 className="text-4xl md:text-5xl font-black tracking-tight leading-tight max-w-3xl">
            {h1}
          </h1>
          <p className="text-lg md:text-xl text-white/85 mt-4 max-w-2xl font-light">
            {content.lead}
          </p>

          {highlights?.length > 0 && (
            <ul className="flex flex-wrap gap-x-6 gap-y-2 mt-6 text-sm text-white/85">
              {highlights.map((item) => (
                <li key={item} className="flex items-center gap-2">
                  <span className="material-symbols-outlined text-xl text-white/80">check_circle</span>
                  {item}
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-4 mt-8">
            <Link
              href={startHref}
              className="bg-white text-[#7145d6] font-semibold px-7 py-3.5 rounded-full hover:bg-white/90 transition-colors shadow-lg"
            >
              Reservar ahora
            </Link>
            <span className="text-white/80 text-sm">
              Desde <strong className="text-white text-lg">{priceRows[0].value}</strong> ·{" "}
              {priceRows[0].hint}
            </span>
          </div>
          {content.headerNote && <p className="text-white/70 text-sm mt-4">{content.headerNote}</p>}
        </div>
      </header>

      {/* Texto informativo y usos del servicio */}
      <section className="max-w-4xl mx-auto px-6 py-16">
        {content.intro?.length > 0 && (
          <div className="space-y-5 text-gray-600 leading-relaxed text-lg mb-12">
            {content.intro.map((paragraph) => (
              <p key={paragraph.slice(0, 40)}>{paragraph}</p>
            ))}
          </div>
        )}

        {uses && (
          <>
            <Eyebrow text={uses.eyebrow} />
            <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-2">{uses.title}</h2>
            {uses.text && <p className="text-gray-600 leading-relaxed text-lg">{uses.text}</p>}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-8">
              {uses.items.map((feature) => (
                <div key={feature.title} className="bg-gray-50 border border-gray-200 rounded-2xl p-6">
                  <span className="material-symbols-outlined text-[#7145d6] text-3xl">
                    {feature.icon}
                  </span>
                  <h3 className="text-lg font-bold text-gray-900 mt-3 mb-1">{feature.title}</h3>
                  <p className="text-gray-600 text-sm leading-relaxed">{feature.text}</p>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Precios */}
      <section className="bg-gray-50 border-y border-gray-200">
        <div className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text={pricing?.eyebrow} />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-2">
            {resolve(pricing?.title, tariffs) || `Precios de ${service.label.toLowerCase()}`}
          </h2>
          {resolve(pricing?.text, tariffs)?.map((paragraph) => (
            <p key={paragraph.slice(0, 40)} className="text-gray-600 leading-relaxed mb-4">
              {paragraph}
            </p>
          ))}
          <p className="text-gray-500 mb-8">
            Precios finales con IVA incluido. Ves el desglose completo antes de confirmar la
            reserva.
          </p>

          <div className="bg-white border border-gray-200 rounded-2xl divide-y divide-gray-100 overflow-hidden">
            {priceRows.map((row) => (
              <div key={row.label} className="flex items-center justify-between gap-4 px-6 py-4">
                <div>
                  <p className="font-semibold text-gray-900">{row.label}</p>
                  <p className="text-sm text-gray-500">{row.hint}</p>
                </div>
                <span className="text-xl font-black text-[#7145d6] whitespace-nowrap">
                  {row.value}
                </span>
              </div>
            ))}
          </div>

          {pricing?.groups?.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 mt-8">
              {pricing.groups.map((group) => {
                const groupTitle = resolve(group.title, tariffs);
                const groupText = resolve(group.text, tariffs);
                return (
                  <div key={groupTitle} className="bg-white border border-gray-200 rounded-2xl p-6">
                    <h3 className="text-lg font-bold text-gray-900 mb-2">{groupTitle}</h3>
                    {groupText && (
                      <p className="text-gray-600 text-sm leading-relaxed mb-3">{groupText}</p>
                    )}
                    <CheckList items={group.items} />
                  </div>
                );
              })}
            </div>
          )}

          {pricing?.note && <Note note={pricing.note} className="mt-6" />}

          <Link
            href={startHref}
            className="inline-flex items-center gap-2 mt-8 bg-[#7145d6] text-white font-semibold px-7 py-3.5 rounded-full hover:bg-[#5a35b0] transition-colors"
          >
            Reservar {service.label.toLowerCase()}
            <span className="material-symbols-outlined text-lg">arrow_forward</span>
          </Link>
        </div>
      </section>

      {/* Uso profesional (paquetería) o para comercios (recogida en tienda) */}
      {business && (
        <section className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text={business.eyebrow} />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-4">{business.title}</h2>
          <div className="space-y-5 text-gray-600 leading-relaxed text-lg">
            {business.text.map((paragraph) => (
              <p key={paragraph.slice(0, 40)}>{paragraph}</p>
            ))}
          </div>
          {business.cta && (
            <Link
              href={startHref}
              className="inline-flex items-center gap-2 mt-6 text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline"
            >
              {business.cta}
              <span className="material-symbols-outlined text-lg">arrow_forward</span>
            </Link>
          )}
          {business.list?.length > 0 && (
            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-6 mt-8">
              <h3 className="text-lg font-bold text-gray-900 mb-3">{business.listTitle}</h3>
              <CheckList items={business.list} />
            </div>
          )}
          {business.card && (
            <div className="bg-gray-50 border border-gray-200 rounded-2xl p-6 mt-8">
              <h3 className="text-lg font-bold text-gray-900 mb-1">{business.card.title}</h3>
              <p className="text-gray-600 text-sm leading-relaxed">{business.card.text}</p>
              <Link
                href={business.card.href}
                className="inline-flex items-center gap-1 mt-4 text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline"
              >
                {business.card.link}
                <span className="material-symbols-outlined text-lg">arrow_forward</span>
              </Link>
            </div>
          )}
          {business.note && <Note note={business.note} className="mt-6" />}
        </section>
      )}

      {/* Cómo se contrata */}
      {steps && (
        <section className={business ? "bg-gray-50 border-y border-gray-200" : undefined}>
          <div className="max-w-4xl mx-auto px-6 py-16">
            <Eyebrow text={steps.eyebrow} />
            <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-8">{steps.title}</h2>
            <ol className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              {steps.items.map((step, i) => (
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
      )}

      {/* Consejos para preparar el servicio */}
      {tips && (
        <section className="max-w-4xl mx-auto px-6 py-16">
          <Eyebrow text={tips.eyebrow} />
          <h2 className="text-2xl md:text-3xl font-black text-gray-900 mb-2">{tips.title}</h2>
          <p className="text-gray-600 leading-relaxed text-lg mb-6">{tips.text}</p>
          <CheckList items={tips.items} />
        </section>
      )}

      {/* Preguntas frecuentes */}
      <FaqSection title={content.faqTitle} items={faq} />

      {/* Cierre */}
      {closing && (
        <section className="bg-[#7145d6] text-white">
          <div className="max-w-4xl mx-auto px-6 py-16">
            <h2 className="text-2xl md:text-3xl font-black tracking-tight">{closing.title}</h2>
            <p className="text-lg text-white/85 mt-3 font-light">{closing.text}</p>
            <Link
              href={startHref}
              className="inline-flex items-center gap-2 mt-8 bg-white text-[#7145d6] font-semibold px-7 py-3.5 rounded-full hover:bg-white/90 transition-colors shadow-lg"
            >
              {resolve(closing.cta, tariffs)}
              <span className="material-symbols-outlined text-lg">arrow_forward</span>
            </Link>
            {closing.note && (
              <p className="text-white/70 text-sm mt-4">{resolve(closing.note, tariffs)}</p>
            )}
            {closing.cross && (
              <p className="text-white/85 mt-4">
                {closing.cross.before}
                <Link href={closing.cross.href} className="text-white underline underline-offset-4">
                  {closing.cross.text}
                </Link>
                {closing.cross.after}
              </p>
            )}
          </div>
        </section>
      )}

      {blog && <BlogLinks title={blog.title} posts={blog.posts} />}

      <Footer />

      <JsonLd
        data={[
          serviceJsonLd({
            name: h1,
            description: content.lead,
            serviceType: service.label,
            path: `/${service.slug}`,
            // Misma tarifa que el "Desde" visible de la cabecera.
            price: tariffs[service.priceKey || "pkg_light"],
          }),
          faqJsonLd(faq),
          breadcrumbJsonLd([{ name: service.label, path: `/${service.slug}` }]),
        ]}
      />
    </div>
  );
}

export function Eyebrow({ text }) {
  if (!text) return null;
  return (
    <p className="text-sm font-semibold uppercase tracking-wider text-[#7145d6] mb-2">{text}</p>
  );
}

export function CheckList({ items }) {
  if (!items?.length) return null;
  return (
    <ul className="space-y-3">
      {items.map((item) => (
        <li key={item} className="flex items-start gap-3 text-sm">
          <span className="material-symbols-outlined text-xl flex-shrink-0 text-[#7145d6]">
            check_circle
          </span>
          <span className="text-gray-600">{item}</span>
        </li>
      ))}
    </ul>
  );
}

export function Note({ note, className = "" }) {
  return (
    <div className={`bg-purple-50 border border-purple-100 rounded-2xl p-6 ${className}`}>
      <p className="font-semibold text-gray-900">{note.title}</p>
      <p className="text-gray-600 text-sm leading-relaxed mt-1">{note.text}</p>
    </div>
  );
}

/**
 * Metadatos de la página de servicio, para el `generateMetadata` de cada ruta.
 * Asíncrono porque el título y la descripción llevan el precio de las tarifas
 * vivas (el mismo que se ve en la página).
 */
export async function serviceMetadata(serviceKey) {
  const page = getServicePage(serviceKey);
  if (!page) return {};
  const { service, content } = page;
  const tariffs = await getTariffs();

  return pageMetadata({
    title: resolve(content.metaTitle, tariffs),
    description: resolve(content.metaDescription, tariffs),
    path: `/${service.slug}`,
    keywords: content.keywords,
  });
}
