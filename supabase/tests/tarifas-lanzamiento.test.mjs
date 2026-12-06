// ============================================================
// Prueba de la migración 0031_tarifas_lanzamiento.sql sin Postgres, con
// PGlite (Postgres en WebAssembly, en memoria).
//
// Monta app_settings con el JSON de tarifas que hay HOY en producción (más una
// clave inventada), aplica el fichero 0031 REAL dos veces y comprueba:
//   - que solo cambian las seis claves de la 0031 y el resto sigue igual
//     (phase_gap_minutes, commission_pct, claves desconocidas…);
//   - que es idempotente;
//   - con quote_line (0010) y compute_quote (0026) copiados tal cual de sus
//     migraciones: los totales que cobra el servidor con las tarifas nuevas, y
//     que coinciden con lo que enseña la app (mobile/lib/pricing.js).
//
// Cómo ejecutarlo: igual que partners.test.mjs (PGLITE_DIR=<carpeta con
// @electric-sql/pglite> node supabase/tests/tarifas-lanzamiento.test.mjs).
// ============================================================

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(here, '..', 'migrations');
const MIG_0031 = path.join(MIGRATIONS, '0031_tarifas_lanzamiento.sql');

async function loadPGlite() {
  try {
    return (await import('@electric-sql/pglite')).PGlite;
  } catch { /* se busca en PGLITE_DIR o en la carpeta actual */ }
  for (const base of [process.env.PGLITE_DIR, process.cwd()].filter(Boolean)) {
    try {
      const req = createRequire(path.join(path.resolve(base), 'noop.js'));
      const resolved = req.resolve('@electric-sql/pglite');
      const esm = resolved.replace(/index\.cjs$/, 'index.js');
      return (await import(pathToFileURL(esm).href)).PGlite;
    } catch { /* siguiente */ }
  }
  console.error('No encuentro @electric-sql/pglite (ver cabecera de partners.test.mjs).');
  process.exit(2);
}

const PGlite = await loadPGlite();
const db = new PGlite();

let ok = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    ok++;
    console.log(`OK   ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`);
  }
}

/** Copia literal de una función de una migración (de `create or replace` a `$$;`). */
function extractFunction(file, name) {
  const sql = readFileSync(path.join(MIGRATIONS, file), 'utf8');
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`No encuentro ${name} en ${file}`);
  const body = sql.indexOf('$$', start);
  const end = sql.indexOf('$$;', body + 2);
  return sql.slice(start, end + 3);
}

// Tarifas de producción el 17-nov-2026 (las del brief) + una clave que la
// 0031 no conoce, para comprobar que la mezcla no la pierde.
const PROD = {
  pkg_light: 4.99, pkg_medium: 7.99, pkg_heavy: 9.99,
  porte_base: 40, porte_help: 12, porte_item: 3, porte_floor: 7,
  tienda_base: 30, mudanza_base: 99, mudanza_help: 39, mudanza_stop: 20,
  mudanza_floor: 15, commission_pct: 15, phase_gap_minutes: 0,
  pkg_villarrobledo: 19.99, mudanza_extra_hour: 25,
  card_discount_porte: 2, card_discount_mudanza_pct: 3,
  clave_desconocida: { a: 1 },
};
const CHANGED = {
  porte_base: 49, porte_help: 15, tienda_base: 40,
  pkg_light: 7.99, pkg_medium: 9.99, pkg_heavy: 11.99,
};

await db.exec(`
  create table public.app_settings (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    updated_date timestamptz not null default now(),
    key text unique not null,
    value jsonb
  );
`);
await db.query(`insert into public.app_settings (key, value) values ('tariffs', $1::jsonb)`, [JSON.stringify(PROD)]);
await db.exec(extractFunction('0010_servicios_y_tarifas.sql', 'quote_line'));
await db.exec(extractFunction('0026_tanda_septiembre.sql', 'compute_quote'));

const quote = async (payload) =>
  (await db.query(`select public.compute_quote($1::jsonb) as q`, [JSON.stringify(payload)])).rows[0].q;

// Antes: el servidor cobra con las tarifas viejas.
check('antes de la 0031: porte 40 €', Number((await quote({ service_type: 'porte' })).total) === 40);

const mig = readFileSync(MIG_0031, 'utf8');
await db.exec(mig);
const after1 = (await db.query(`select value from public.app_settings where key = 'tariffs'`)).rows[0].value;
await db.exec(mig);
const after2 = (await db.query(`select value from public.app_settings where key = 'tariffs'`)).rows[0].value;

for (const [k, v] of Object.entries(CHANGED)) {
  check(`cambia ${k} a ${v}`, Number(after1[k]) === v, after1[k]);
}
for (const [k, v] of Object.entries(PROD)) {
  if (k in CHANGED) continue;
  check(`no toca ${k}`, JSON.stringify(after1[k]) === JSON.stringify(v), after1[k]);
}
check('mismo número de claves', Object.keys(after1).length === Object.keys(PROD).length);
check('idempotente (dos veces = una)', JSON.stringify(after1) === JSON.stringify(after2));

// Sin fila de tarifas falla en vez de no hacer nada.
await db.exec(`delete from public.app_settings where key = 'tariffs'`);
let raised = false;
try { await db.exec(mig); } catch { raised = true; }
check('sin fila de tarifas: error', raised);
await db.exec('rollback').catch(() => {});
await db.query(`insert into public.app_settings (key, value) values ('tariffs', $1::jsonb)`, [JSON.stringify(after1)]);

// Precios que cobra el servidor con las tarifas nuevas.
const CASES = [
  ['porte', { service_type: 'porte' }, 49],
  ['porte con tarjeta (-2 €)', { service_type: 'porte', payment_method: 'card' }, 47],
  ['porte, 3 objetos', { service_type: 'porte', items_count: 3 }, 55],
  ['porte con ayuda, 3ª y 8ª sin ascensor', {
    service_type: 'porte', needs_help: true,
    origin_has_lift: false, origin_floors: 3,
    destination_has_lift: false, destination_floors: 8,
  }, 49 + 15 + 11 * 7],
  ['porte con ayuda y ascensor', {
    service_type: 'porte', needs_help: true,
    origin_has_lift: true, origin_floors: 4, destination_has_lift: true, destination_floors: 2,
  }, 64],
  ['compra en tienda', { service_type: 'porte_tienda' }, 40],
  ['compra en tienda con tarjeta (sin descuento)', { service_type: 'porte_tienda', payment_method: 'card' }, 40],
  ['paquete 0-9 kg', { service_type: 'paquete', package_weight: 'light' }, 7.99],
  ['paquete 10-19 kg', { service_type: 'paquete', package_weight: 'medium' }, 9.99],
  ['paquete 20-30 kg', { service_type: 'paquete', package_weight: 'heavy' }, 11.99],
  ['paquete Villarrobledo (igual)', { service_type: 'paquete', destination_zone: 'villarrobledo', package_weight: 'vr_light' }, 19.99],
  ['mini mudanza (igual)', { service_type: 'mini_mudanza' }, 99],
];

// Lo que enseña la app: mobile/lib/pricing.js + services.js copiados a una
// carpeta temporal como módulos (Node no resuelve el import sin extensión).
const tmp = mkdtempSync(path.join(os.tmpdir(), 'tarifas-0031-'));
const mobileLib = path.join(here, '..', '..', 'mobile', 'lib');
writeFileSync(path.join(tmp, 'services.mjs'), readFileSync(path.join(mobileLib, 'services.js'), 'utf8'));
writeFileSync(
  path.join(tmp, 'pricing.mjs'),
  readFileSync(path.join(mobileLib, 'pricing.js'), 'utf8').replace('from "./services"', 'from "./services.mjs"'),
);
const pricing = await import(pathToFileURL(path.join(tmp, 'pricing.mjs')).href);

for (const [name, payload, expected] of CASES) {
  const server = Number((await quote(payload)).total);
  check(`servidor: ${name} = ${expected} €`, server === expected, server);
  // La app con las tarifas vivas (las de la BD) y con sus valores por defecto.
  const live = pricing.quoteRequest({ ...pricing.DEFAULT_TARIFFS, ...after1 }, payload).total;
  const defaults = pricing.quoteRequest(pricing.DEFAULT_TARIFFS, payload).total;
  check(`app = servidor: ${name}`, live === server && defaults === server, { live, defaults, server });
}

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
