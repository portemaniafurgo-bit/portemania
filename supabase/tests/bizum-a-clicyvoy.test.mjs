// ============================================================
// Prueba de la migración 0036_bizum_a_clicyvoy.sql con PGlite (Postgres en
// WebAssembly, en memoria). Esquema mínimo y la 0036 REAL sin tocarla.
// Comprueba:
//   - se aplica dos veces, siembra el ajuste 'bizum' y no pisa uno editado;
//   - bizum_to_platform: nulo = regla antigua; con fecha, solo Bizum creados
//     desde esa fecha; efectivo/tarjeta nunca; fecha ilegible = regla antigua;
//   - confirm_payment_collected: igual que antes para efectivo y Bizum antiguo;
//     error claro para Bizum a ClicyVoy; nadie más que el conductor.
//
// Cómo ejecutarlo:
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/bizum-a-clicyvoy.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(here, '..', 'migrations', '0036_bizum_a_clicyvoy.sql');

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
async function as(uid, q, p = []) {
  return db.transaction(async (tx) => {
    const role = uid ? 'authenticated' : 'anon';
    await tx.exec(`set local role ${role}`);
    const claims = uid ? { sub: uid, role } : { role };
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    return tx.query(q, p);
  });
}
async function errorOf(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return String(e.message || e);
  }
}

const DRV = '00000000-0000-0000-0000-0000000000d1';
const OTHER = '00000000-0000-0000-0000-0000000000d2';

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;

  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
  $$;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(auth.jwt() ->> 'sub', '')::uuid
  $$;
  grant execute on all functions in schema auth to anon, authenticated;

  create table public.app_settings (
    id uuid primary key default gen_random_uuid(),
    key text unique not null,
    value jsonb
  );
  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    status text not null default 'pending',
    driver_id uuid,
    payment_method text,
    payment_status text not null default 'pending',
    arrived_dropoff_at timestamptz
  );
  grant select on public.app_settings to anon, authenticated;
`);

const sql = readFileSync(MIG, 'utf8');
await db.exec(sql);
await db.exec(sql);
check('la migración se aplica dos veces sin error', true);
const seed = (await su(`select value from public.app_settings where key = 'bizum'`)).rows[0]?.value;
check('semilla: número de ClicyVoy y activación nula', seed?.phone === '644 30 33 84' && seed?.bizum_to_platform_since === null, seed);

await su(`update public.app_settings set value = jsonb_set(value, '{phone}', '"600 000 000"') where key = 'bizum'`);
await db.exec(sql);
check('volver a aplicarla no pisa el número editado por el admin',
  (await su(`select value->>'phone' as p from public.app_settings where key = 'bizum'`)).rows[0].p === '600 000 000');

const mk = async (method, created, status = 'delivered') =>
  (await su(`insert into public.transport_requests (created_date, status, driver_id, payment_method)
             values ($1, $2, $3, $4) returning id`, [created, status, DRV, method])).rows[0].id;
const toPlatform = async (id) =>
  (await su(`select public.bizum_to_platform(r) as v from public.transport_requests r where id = $1`, [id])).rows[0].v;
const setSince = (v) =>
  su(`update public.app_settings set value = jsonb_set(value, '{bizum_to_platform_since}', $1::jsonb) where key = 'bizum'`, [JSON.stringify(v)]);

const oldBizum = await mk('bizum', '2026-11-01T10:00:00Z');
const newBizum = await mk('bizum', '2026-12-10T10:00:00Z');
const newCash = await mk('cash', '2026-12-10T10:00:00Z');
const newCard = await mk('card', '2026-12-10T10:00:00Z');

check('ajuste nulo: ningún Bizum va a ClicyVoy (regla antigua)', !(await toPlatform(oldBizum)) && !(await toPlatform(newBizum)));
await setSince('2026-12-08T00:00:00+01:00');
check('con fecha: Bizum creado después → a ClicyVoy', (await toPlatform(newBizum)) === true);
check('con fecha: Bizum anterior → regla antigua', (await toPlatform(oldBizum)) === false);
check('efectivo y tarjeta nunca', (await toPlatform(newCash)) === false && (await toPlatform(newCard)) === false);
await setSince('no es una fecha');
check('fecha ilegible → regla antigua', (await toPlatform(newBizum)) === false);
await setSince('2026-12-08T00:00:00+01:00');

// ---------- confirm_payment_collected ----------
const confirm = (uid, id) => as(uid, `select payment_status from public.confirm_payment_collected($1)`, [id]);
const rCash = await confirm(DRV, newCash);
check('efectivo: el conductor sigue confirmando el cobro', rCash.rows[0]?.payment_status === 'paid', rCash.rows);
const rOld = await confirm(DRV, oldBizum);
check('Bizum antiguo (al conductor): sigue confirmándolo él', rOld.rows[0]?.payment_status === 'paid', rOld.rows);
const eNew = await errorOf(confirm(DRV, newBizum));
check('Bizum a ClicyVoy: el conductor no puede marcarlo cobrado', eNew && eNew.includes('lo confirma la empresa'), eNew);
check('…y el pedido sigue pendiente de pago',
  (await su(`select payment_status from public.transport_requests where id = $1`, [newBizum])).rows[0].payment_status === 'pending');
const eOther = await errorOf(confirm(OTHER, newCash));
check('otro conductor no puede', eOther && eOther.includes('no es tuyo'), eOther);
const eCard = await errorOf(confirm(DRV, newCard));
check('tarjeta: sigue rechazándose', eCard && eCard.includes('tarjeta'), eCard);
const eAnon = await errorOf(as(null, `select public.confirm_payment_collected($1)`, [newCash]));
check('anon no puede', eAnon !== null, eAnon);

await setSince(null);
const pending = await mk('bizum', '2026-12-10T10:00:00Z');
const rBack = await confirm(DRV, pending);
check('ajuste vuelto a nulo: el conductor vuelve a confirmar el Bizum', rBack.rows[0]?.payment_status === 'paid', rBack.rows);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
