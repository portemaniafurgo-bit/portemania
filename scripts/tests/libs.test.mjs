// Pruebas ligeras (node puro, sin dependencias) de reglas que comparten la web
// y la app:
//   - safeNextPath (src/lib/postLogin.js): la vuelta tras el login no puede
//     sacar de la web ni volver al login;
//   - isActiveJob (src/lib/activeJobs.js y mobile/lib/activeJobs.js);
//   - counterGrossOf, grossFromNet e isCashLike (src/lib/commission.js y
//     mobile/lib/commission.js).
// Las copias web y app se prueban con los MISMOS casos: si alguien toca una y
// no la otra, falla.
//
// Uso (desde la raíz del repo): node scripts/tests/libs.test.mjs
//
// postLogin.js importa el cliente de Supabase (alias «@/…» de Next), así que
// no se puede importar tal cual: se copia SOLO el bloque de NEXT_BASE y
// safeNextPath a un .mjs temporal. Si ese bloque cambia de forma y no se
// encuentra, la prueba falla (no se salta en silencio). Los temporales van a
// la carpeta temporal del sistema y se borran al terminar.
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = mkdtempSync(path.join(tmpdir(), "clicyvoy-libs-"));
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  cond ? pass++ : fail++;
  console.log(`${cond ? "OK  " : "FAIL"} ${name}${extra !== "" ? "  " + JSON.stringify(extra) : ""}`);
};

async function load(rel, name) {
  const dest = path.join(tmp, name);
  copyFileSync(path.join(root, rel), dest);
  return import(pathToFileURL(dest).href);
}

try {
  // ---------- safeNextPath ----------
  const src = readFileSync(path.join(root, "src/lib/postLogin.js"), "utf8");
  const start = src.indexOf("const NEXT_BASE");
  const fnStart = src.indexOf("export function safeNextPath");
  const end = fnStart >= 0 ? src.indexOf("\n}\n", fnStart) : -1;
  if (start < 0 || fnStart < 0 || end < 0) throw new Error("No encuentro NEXT_BASE / safeNextPath en src/lib/postLogin.js");
  writeFileSync(path.join(tmp, "postLogin.mjs"), src.slice(start, end + 3));
  const { safeNextPath } = await import(pathToFileURL(path.join(tmp, "postLogin.mjs")).href);

  ok("next: ruta interna", safeNextPath("/order/123") === "/order/123");
  ok("next: conserva la consulta", safeNextPath("/order/1?tab=chat") === "/order/1?tab=chat");
  ok("next: //otro.com no", safeNextPath("//otro.com") === null);
  ok("next: /\\otro.com no", safeNextPath("/\\otro.com") === null);
  ok("next: https://otro.com no", safeNextPath("https://otro.com/x") === null);
  ok("next: javascript: no", safeNextPath("javascript:alert(1)") === null);
  ok("next: /a/../..//otro.com no", safeNextPath("/a/../..//otro.com") === null, safeNextPath("/a/../..//otro.com"));
  ok("next: el login no (bucle)", safeNextPath("/login") === null && safeNextPath("/login-clientes?next=/x") === null);
  ok("next: /reset-password/ no", safeNextPath("/reset-password/abc") === null);
  ok("next: /loginx sí (no es el login)", safeNextPath("/loginx") === "/loginx");
  ok("next: vacío, null o no texto no", [undefined, null, "", 42, "order/1"].every(v => safeNextPath(v) === null));
  ok("next: más de 512 caracteres no", safeNextPath("/" + "a".repeat(512)) === null);

  // ---------- isActiveJob (web y app) ----------
  const NOW = Date.parse("2026-12-07T10:00:00Z");
  const inMin = m => new Date(NOW + m * 60_000).toISOString();
  for (const [label, rel] of [["web", "src/lib/activeJobs.js"], ["app", "mobile/lib/activeJobs.js"]]) {
    const { isActiveJob, isUpcomingJob } = await load(rel, `activeJobs-${label}.mjs`);
    const t = (name, job, want) => ok(`isActiveJob (${label}): ${name}`, isActiveJob(job, NOW) === want);
    t("sin pedido", null, false);
    t("pendiente", { status: "pending" }, false);
    t("entregado", { status: "delivered" }, false);
    t("en camino (in_transit)", { status: "in_transit", scheduled_at: inMin(600) }, true);
    t("recogido (picked_up)", { status: "picked_up" }, true);
    t("aceptado sin hora", { status: "accepted" }, true);
    t("aceptado a 2 h", { status: "accepted", scheduled_at: inMin(120) }, false);
    t("aceptado a 59 min", { status: "accepted", scheduled_at: inMin(59) }, true);
    t("aceptado a 60 min justos: aún no", { status: "accepted", scheduled_at: inMin(60) }, false);
    t("aceptado con la hora ya pasada", { status: "accepted", scheduled_at: inMin(-30) }, true);
    t("hora acordada CONFIRMADA a 10 min manda sobre la programada a 5 h",
      { status: "accepted", scheduled_at: inMin(300), agreed_start_at: inMin(10), agreed_start_status: "confirmed" }, true);
    t("hora acordada solo PROPUESTA no cuenta",
      { status: "accepted", scheduled_at: inMin(300), agreed_start_at: inMin(10), agreed_start_status: "proposed" }, false);
    t("fecha ilegible = sin hora", { status: "accepted", scheduled_at: "no es fecha" }, true);
    ok(`isUpcomingJob (${label}): aceptado a 2 h`, isUpcomingJob({ status: "accepted", scheduled_at: inMin(120) }, NOW) === true);
    ok(`isUpcomingJob (${label}): en camino no`, isUpcomingJob({ status: "in_transit" }, NOW) === false);
  }

  // ---------- comisión y Bizum (web y app) ----------
  for (const [label, rel] of [["web", "src/lib/commission.js"], ["app", "mobile/lib/commission.js"]]) {
    const { counterGrossOf, grossFromNet, isCashLike } = await load(rel, `commission-${label}.mjs`);
    ok(`grossFromNet (${label}): 85 € netos al 15 % = 100 €`, grossFromNet(85, 15) === 100, grossFromNet(85, 15));
    ok(`grossFromNet (${label}): 70 al 30 % = 100 (no 100,01)`, grossFromNet(70, 30) === 100, grossFromNet(70, 30));
    ok(`grossFromNet (${label}): redondea hacia arriba`, grossFromNet(10, 15) === 11.77, grossFromNet(10, 15));
    ok(`counterGrossOf (${label}): sin ancla = grossFromNet`, counterGrossOf(85, 15, null) === 100);
    ok(`counterGrossOf (${label}): neto igual al ancla = su bruto (no sube un céntimo)`,
      counterGrossOf("85.00", 15, { net: 85, gross: 100.01 }) === 100.01);
    ok(`counterGrossOf (${label}): neto cambiado = se recalcula`, counterGrossOf(86, 15, { net: 85, gross: 100.01 }) === grossFromNet(86, 15));
    ok(`counterGrossOf (${label}): neto no numérico = NaN`, Number.isNaN(counterGrossOf("abc", 15, null)));

    const since = { bizum_to_platform_since: "2026-12-01T00:00:00Z" };
    ok(`isCashLike (${label}): efectivo`, isCashLike({ payment_method: "cash" }, since) === true);
    ok(`isCashLike (${label}): tarjeta no`, isCashLike({ payment_method: "card" }, since) === false);
    ok(`isCashLike (${label}): Bizum sin ajuste = al conductor (en mano)`,
      isCashLike({ payment_method: "bizum", created_date: "2026-12-05T00:00:00Z" }, null) === true);
    ok(`isCashLike (${label}): Bizum creado desde el ajuste = a ClicyVoy (no en mano)`,
      isCashLike({ payment_method: "bizum", created_date: "2026-12-05T00:00:00Z" }, since) === false);
    ok(`isCashLike (${label}): Bizum creado ANTES del ajuste = regla antigua`,
      isCashLike({ payment_method: "bizum", created_date: "2026-11-20T00:00:00Z" }, since) === true);
    ok(`isCashLike (${label}): ajuste ilegible = regla antigua`,
      isCashLike({ payment_method: "bizum", created_date: "2026-12-05T00:00:00Z" }, { bizum_to_platform_since: "x" }) === true);
  }
} catch (err) {
  fail++;
  console.log(`FAIL error al preparar la prueba: ${err.message}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${pass} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
