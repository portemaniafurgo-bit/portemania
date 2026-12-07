// ============================================================
// Prueba de la migración 0037_mapa_conductores_disponibles.sql con PGlite.
// Esquema mínimo y la 0037 REAL sin tocarla. Comprueba:
//   - total = conductores verificados, disponibles y sin docs caducados;
//   - como mucho 5 puntos, solo con posición de las últimas 2 h;
//   - cada punto desplazado 150–250 m de la posición real;
//   - sin id, nombre ni hora; estable entre llamadas;
//   - anon y authenticated pueden llamarla.
//
// Cómo ejecutarlo:
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/mapa-conductores.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(here, '..', 'migrations', '0037_mapa_conductores_disponibles.sql');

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
const su = (q, p = []) => db.query(q, p);
async function asRole(role, q) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    return tx.query(q);
  });
}

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;
  create table public.driver_profiles (
    id uuid primary key default gen_random_uuid(),
    full_name text,
    status text not null default 'pending_verification',
    is_available boolean not null default true,
    docs_expired boolean not null default false,
    current_lat double precision,
    current_lng double precision,
    location_updated_at timestamptz
  );
`);

const sql = readFileSync(MIG, 'utf8');
await db.exec(sql);
await db.exec(sql);
check('la migración se aplica dos veces sin error', true);

// Datos ficticios alrededor de Albacete.
const real = [];
for (let i = 0; i < 8; i++) {
  const lat = 38.99 + i * 0.01;
  const lng = -1.86 + i * 0.01;
  real.push([lat, lng]);
  await su(`insert into public.driver_profiles (full_name, status, is_available, current_lat, current_lng, location_updated_at)
            values ($1, 'verified', true, $2, $3, now() - interval '10 minutes')`, [`Conductor ${i}`, lat, lng]);
}
// Disponible, pero posición de hace 3 h: cuenta en el total, no en el mapa.
await su(`insert into public.driver_profiles (status, is_available, current_lat, current_lng, location_updated_at)
          values ('verified', true, 39.5, -1.5, now() - interval '3 hours')`);
// Disponible sin posición: cuenta en el total.
await su(`insert into public.driver_profiles (status, is_available) values ('verified', true)`);
// No cuentan: no disponible, no verificado, docs caducados.
await su(`insert into public.driver_profiles (status, is_available, current_lat, current_lng, location_updated_at)
          values ('verified', false, 39.6, -1.6, now()),
                 ('pending_verification', true, 39.7, -1.7, now())`);
await su(`insert into public.driver_profiles (status, is_available, docs_expired, current_lat, current_lng, location_updated_at)
          values ('verified', true, true, 39.8, -1.8, now())`);

const res = (await su(`select public.public_available_drivers() as r`)).rows[0].r;
check('total = 10 (8 con posición + 1 vieja + 1 sin posición)', res.total === 10, res.total);
check('como mucho 5 puntos', Array.isArray(res.points) && res.points.length === 5, res.points?.length);
check('cada punto solo lleva lat y lng (sin id, nombre ni hora)',
  res.points.every(p => Object.keys(p).sort().join() === 'lat,lng'), res.points[0]);

const meters = (a, b) => {
  const R = 6371000;
  const dLat = ((b[0] - a[0]) * Math.PI) / 180;
  const dLng = ((b[1] - a[1]) * Math.PI) / 180;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos((a[0] * Math.PI) / 180) * Math.cos((b[0] * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
};
const dists = res.points.map(p => Math.min(...real.map(r => meters(r, [Number(p.lat), Number(p.lng)]))));
check('cada punto está a 150–250 m de una posición real (±15 m por el redondeo)',
  dists.every(d => d >= 135 && d <= 265), dists.map(Math.round));
check('ningún punto coincide con la posición real', dists.every(d => d > 100));
check('los puntos no salen de la posición vieja ni de los que no cuentan',
  res.points.every(p => Number(p.lat) < 39.2), res.points);

const again = (await su(`select public.public_available_drivers() as r`)).rows[0].r;
check('estable entre llamadas (misma hora)', JSON.stringify(again) === JSON.stringify(res));

const asAnon = (await asRole('anon', `select public.public_available_drivers() as r`)).rows[0].r;
check('anon puede llamarla', asAnon.total === 10);
const asAuth = (await asRole('authenticated', `select public.public_available_drivers() as r`)).rows[0].r;
check('authenticated puede llamarla', asAuth.total === 10);

await su(`update public.driver_profiles set is_available = false`);
const none = (await su(`select public.public_available_drivers() as r`)).rows[0].r;
check('sin nadie disponible: total 0 y lista vacía', none.total === 0 && none.points.length === 0, none);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
