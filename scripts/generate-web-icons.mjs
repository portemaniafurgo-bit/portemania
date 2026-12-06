// Iconos de la WEB con la marca de ClicyVoy (convención de Next 16, ver
// node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/01-metadata/app-icons.md):
//   src/app/icon.png        512×512  → <link rel="icon">
//   src/app/apple-icon.png  180×180  → <link rel="apple-touch-icon">
// Sustituyen al favicon.ico de serie de Next (el triángulo), que se borra.
//
// Reutiliza el isotipo y el rasterizado de generate-app-assets.mjs (mismo
// trazado que el icono de la app Android): importarlo NO escribe nada.
//
// Uso (desde la raíz del repo):  node scripts/generate-web-icons.mjs
import { markOnly, render } from "./generate-app-assets.mjs";

const OUT = "src/app";

// Símbolo centrado sobre blanco con margen, como el icono de la app.
async function icon(size, file) {
  const inner = Math.round(size * 0.72);
  const pad = Math.floor((size - inner) / 2);
  await render(markOnly(), { width: inner, height: inner, fit: "contain", background: "#FFFFFF" })
    .extend({ top: pad, bottom: size - inner - pad, left: pad, right: size - inner - pad, background: "#FFFFFF" })
    .flatten({ background: "#FFFFFF" })
    .png()
    .toFile(`${OUT}/${file}`);
}

await icon(512, "icon.png");
await icon(180, "apple-icon.png");
console.log("Iconos web generados en", OUT, "(icon.png 512, apple-icon.png 180)");
