// ============================================================
// Prueba de la migración 0039_seguimiento_compartido_fases.sql con PGlite.
// Esquema mínimo, luego la 0018 REAL y la 0039 REAL sin tocarlas. Comprueba:
//   - track_by_token devuelve las 3 marcas nuevas (arrived_pickup_at,
//     to_destination_at, arrived_dropoff_at) con su valor;
//   - sigue devolviendo TODAS las claves de la 0018 (apps en la calle);
//   - sin marcas puestas, las claves salen igual (con null);
//   - delivered / cancelled: solo { status, finished: true };
//   - token corto o desconocido: null;
//   - anon y authenticated pueden llamarla.
//
// Cómo ejecutarlo:
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/seguimiento-fases.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG18 = path.join(here, '..', 'migrations', '0018_seguimiento_compartido.sql');
const MIG39 = path.join(here, '..', 'migrations', '0039_seguimiento_compartido_fases.sql');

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
async function asRole(role, q, p = []) {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    return tx.query(q, p);
  });
}

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
  create table public.driver_profiles (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    created_date timestamptz not null default now(),
    full_name text,
    current_lat double precision,
    current_lng double precision,
    location_updated_at timestamptz
  );
  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    status text not null default 'pending',
    service_type text,
    driver_id uuid,
    driver_name text,
    destination_address text,
    destination_lat double precision,
    destination_lng double precision,
    arrived_pickup_at timestamptz,
    to_destination_at timestamptz,
    arrived_dropoff_at timestamptz
  );
`);

await db.exec(readFileSync(MIG18, 'utf8'));
await db.exec(readFileSync(MIG39, 'utf8'));

const DRIVER = '11111111-1111-1111-1111-111111111111';
const TOKEN = 'tok_abcdefghijklmnopqrstuvwxyz';
await su(
  `insert into public.driver_profiles (created_by_id, full_name, current_lat, current_lng, location_updated_at)
   values ($1, 'Pepe García López', 38.99, -1.85, now())`,
  [DRIVER],
);
await su(
  `insert into public.transport_requests
     (status, service_type, driver_id, driver_name, destination_address, destination_lat, destination_lng, share_token)
   values ('in_transit', 'portes', $1, 'Pepe García', 'Calle Mayor 1, Albacete', 38.995, -1.856, $2)`,
  [DRIVER, TOKEN],
);

const track = async (role = 'anon', token = TOKEN) =>
  (await asRole(role, `select public.track_by_token($1) as r`, [token])).rows[0].r;

const CLAVES_0018 = [
  'status', 'finished', 'service_type', 'driver_name', 'driver_lat', 'driver_lng',
  'location_updated_at', 'destination_address', 'destination_lat', 'destination_lng',
];
const MARCAS = ['arrived_pickup_at', 'to_destination_at', 'arrived_dropoff_at'];

// 1) En marcha, sin marcas: claves de siempre + las 3 nuevas a null.
let r = await track();
check('sin marcas: están todas las claves de la 0018',
  CLAVES_0018.every((k) => k in r), Object.keys(r));
check('sin marcas: las 3 marcas salen como claves con null',
  MARCAS.every((k) => k in r && r[k] === null), r);
check('valores de antes intactos (estado, nombre de pila, posición, destino)',
  r.status === 'in_transit' && r.finished === false && r.service_type === 'portes' &&
  r.driver_name === 'Pepe' && r.driver_lat === 38.99 && r.driver_lng === -1.85 &&
  r.destination_address === 'Calle Mayor 1, Albacete' && r.destination_lat === 38.995 &&
  r.destination_lng === -1.856 && r.location_updated_at !== null, r);
check('no aparecen claves nuevas aparte de las 3 marcas',
  Object.keys(r).sort().join(',') === [...CLAVES_0018, ...MARCAS].sort().join(','), Object.keys(r));

// 2) «He llegado a recogida».
await su(`update public.transport_requests set arrived_pickup_at = '2026-12-14T10:00:00Z'`);
r = await track();
check('He llegado a recogida: arrived_pickup_at con valor',
  r.status === 'in_transit' && r.arrived_pickup_at && new Date(r.arrived_pickup_at).toISOString() === '2026-12-14T10:00:00.000Z' &&
  r.to_destination_at === null && r.arrived_dropoff_at === null, r);

// 3) Carga recogida, en camino a la entrega y llegada.
await su(`update public.transport_requests set status = 'picked_up',
            to_destination_at = '2026-12-14T10:10:00Z', arrived_dropoff_at = '2026-12-14T10:30:00Z'`);
r = await track('authenticated');
check('He llegado a entrega: las 3 marcas con valor (authenticated también la llama)',
  r.status === 'picked_up' && MARCAS.every((k) => r[k]) &&
  new Date(r.to_destination_at).toISOString() === '2026-12-14T10:10:00.000Z' &&
  new Date(r.arrived_dropoff_at).toISOString() === '2026-12-14T10:30:00.000Z', r);
check('con marcas: siguen todas las claves de la 0018', CLAVES_0018.every((k) => k in r), Object.keys(r));

// 4) Entregado: como siempre, solo estado + finished.
await su(`update public.transport_requests set status = 'delivered'`);
r = await track();
check('delivered: { status: delivered, finished: true } y nada más',
  r.status === 'delivered' && r.finished === true && Object.keys(r).length === 2, r);

await su(`update public.transport_requests set status = 'cancelled'`);
r = await track();
check('cancelled: finished true sin posiciones', r.finished === true && !('driver_lat' in r), r);

// 5) Tokens malos.
check('token corto: null', (await track('anon', 'corto')) === null);
check('token desconocido: null', (await track('anon', 'tok_no_existe_1234567890')) === null);

// 6) Seguridad de la función tras la 0039.
const def = (await su(
  `select prosecdef, proconfig from pg_proc where proname = 'track_by_token'`,
)).rows[0];
check('sigue siendo security definer con search_path = public',
  def.prosecdef === true && (def.proconfig || []).includes('search_path=public'), def);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
