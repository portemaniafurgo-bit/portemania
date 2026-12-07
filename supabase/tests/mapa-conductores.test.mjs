// ============================================================
// Prueba de la migración 0037_mapa_conductores_disponibles.sql con PGlite.
// Esquema mínimo y la 0037 REAL sin tocarla. Comprueba:
//   - total = conductores verificados, disponibles y sin docs caducados;
//   - como mucho 5 puntos, solo con posición de las últimas 2 h;
//   - cada punto desplazado 150–250 m de la posición real;
//   - sin id, nombre ni hora; estable entre llamadas;
//   - anon y authenticated pueden llamarla;
//   - la sal: se crea al aplicar, no cambia al reaplicar y nadie la lee desde
//     la web/app; sin ella el desplazamiento NO se reproduce con el id;
//   - get_public_drivers(): misma lista, pero con ids opacos y estables (no
//     el id real del perfil).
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
    vehicle_type text,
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
const salt1 = (await su(`select value from public.private_secrets where key = 'map_salt'`)).rows[0]?.value;
await db.exec(sql);
check('la migración se aplica dos veces sin error', true);
const salt2 = (await su(`select value from public.private_secrets where key = 'map_salt'`)).rows[0]?.value;
check('la sal se crea al aplicar (64 hex) y no cambia al reaplicar',
  /^[0-9a-f]{64}$/.test(salt1 || '') && salt1 === salt2, { salt1, salt2 });
async function errorOf(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return String(e.message || e);
  }
}
const eSaltAnon = await errorOf(asRole('anon', `select value from public.private_secrets`));
check('anon no puede leer la sal', eSaltAnon !== null, eSaltAnon);
const eSaltAuth = await errorOf(asRole('authenticated', `select value from public.private_secrets`));
check('authenticated no puede leer la sal', eSaltAuth !== null, eSaltAuth);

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

// Quien conoce el id real (antes lo daba get_public_drivers) e intenta rehacer
// el desplazamiento SIN la sal (fórmula de la versión anterior) no acierta.
const sinSal = (await su(`
  select round((current_lat + (150 + (h2 % 101)) * cos(radians(h1 % 360)) / 111320.0)::numeric, 4) as lat,
         round((current_lng + (150 + (h2 % 101)) * sin(radians(h1 % 360)) / (111320.0 * cos(radians(current_lat))))::numeric, 4) as lng
    from (
      select d.current_lat, d.current_lng,
             ('x' || substr(h, 1, 8))::bit(32)::bigint as h1,
             ('x' || substr(h, 9, 8))::bit(32)::bigint as h2
        from public.driver_profiles d,
             lateral (select md5(d.id::text || '|' || to_char(date_trunc('hour', now()), 'YYYY-MM-DD"T"HH24')) as h) x
       where d.current_lat is not null
    ) q`)).rows.map(r => `${Number(r.lat)},${Number(r.lng)}`);
const publicados = res.points.map(p => `${Number(p.lat)},${Number(p.lng)}`);
check('sin la sal, el id no permite rehacer ningún punto publicado',
  publicados.every(p => !sinSal.includes(p)), { publicados, sinSal });

// ---------- get_public_drivers(): ids opacos ----------
const realIds = (await su(`select id::text as id from public.driver_profiles`)).rows.map(r => r.id);
const pub1 = (await asRole('anon', `select id::text as id, name, vehicle_type, lat, lng from public.get_public_drivers()`)).rows;
const pub2 = (await asRole('authenticated', `select id::text as id from public.get_public_drivers()`)).rows;
check('get_public_drivers: anon y authenticated la llaman; mismos conductores que antes (verificados y disponibles)',
  pub1.length === 11 && pub2.length === 11, { anon: pub1.length, auth: pub2.length });
check('get_public_drivers: ningún id es el id real de un perfil', pub1.every(r => !realIds.includes(r.id)), pub1.map(r => r.id));
check('get_public_drivers: ids distintos entre sí (sirven de clave de lista)', new Set(pub1.map(r => r.id)).size === pub1.length);
check('get_public_drivers: ids estables entre llamadas',
  JSON.stringify(pub1.map(r => r.id).sort()) === JSON.stringify(pub2.map(r => r.id).sort()));
check('get_public_drivers: mismas columnas que en la 0001',
  Object.keys(pub1[0]).sort().join() === 'id,lat,lng,name,vehicle_type', Object.keys(pub1[0]));

const asAnon = (await asRole('anon', `select public.public_available_drivers() as r`)).rows[0].r;
check('anon puede llamarla', asAnon.total === 10);
const asAuth = (await asRole('authenticated', `select public.public_available_drivers() as r`)).rows[0].r;
check('authenticated puede llamarla', asAuth.total === 10);

await su(`update public.driver_profiles set is_available = false`);
const none = (await su(`select public.public_available_drivers() as r`)).rows[0].r;
check('sin nadie disponible: total 0 y lista vacía', none.total === 0 && none.points.length === 0, none);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
