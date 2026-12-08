import Link from "next/link";

/**
 * Bloque "Del blog de ClicyVoy": artículos relacionados con la página.
 * `posts` = [{ slug, title, text }]; los enlaces son rutas relativas del blog.
 */
export default function BlogLinks({ title, posts, className }) {
  if (!posts?.length) return null;

  return (
    <section className={className || "max-w-4xl mx-auto px-6 py-16"}>
      <p className="text-sm font-semibold uppercase tracking-wider text-[#7145d6] mb-2">
        Del blog de ClicyVoy
      </p>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
        <h2 className="text-2xl md:text-3xl font-black text-gray-900">{title}</h2>
        <Link href="/blog" className="text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline">
          Ver todo el blog
        </Link>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        {posts.map((post) => (
          <article key={post.slug} className="bg-gray-50 border border-gray-200 rounded-2xl p-6 flex flex-col">
            <h3 className="text-lg font-bold text-gray-900 mb-1">
              <Link href={`/blog/${post.slug}`} className="hover:text-[#7145d6] transition-colors">
                {post.title}
              </Link>
            </h3>
            <p className="text-gray-600 text-sm leading-relaxed flex-1">{post.text}</p>
            <Link
              href={`/blog/${post.slug}`}
              className="inline-flex items-center gap-1 mt-4 text-sm font-medium text-[#7145d6] underline-offset-4 hover:underline"
            >
              Leer artículo
              <span className="material-symbols-outlined text-lg">arrow_forward</span>
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
}
