// ============================================================
// Prueba de la migración 0038_datos_fiscales_titular.sql con PGlite. Monta
// app_settings con la RLS REAL de la 0001 (lectura pública, escritura admin)
// y aplica la 0038 REAL sin tocarla. Comprueba:
//   - se aplica dos veces, siembra 'issuer' vacío y no pisa uno editado;
//   - anon y un cliente cualquiera NO leen 'issuer' (sí las tarifas);
//   - el staff sí lo lee y el admin lo puede editar;
//   - order_issuer: vacío → null; relleno → solo para el cliente o el
//     conductor del pedido (o staff); a otro usuario y a anon, null.
// Datos de prueba ficticios.
//
// Cómo ejecutarlo:
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/datos-fiscales-titular.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(here, '..', 'migrations', '0038_datos_fiscales_titular.sql');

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

const U = {
  admin: '00000000-0000-0000-0000-0000000000a1',
  staff: '00000000-0000-0000-0000-0000000000a2',
  client: '00000000-0000-0000-0000-0000000000c1',
  other: '00000000-0000-0000-0000-0000000000c2',
  drv: '00000000-0000-0000-0000-0000000000d1',
};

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

  create table public.profiles (id uuid primary key, role text not null default 'client');
  create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin')
  $$;
  create function public.is_staff() returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles where id = auth.uid() and role in ('admin', 'staff'))
  $$;

  create table public.app_settings (
    id uuid primary key default gen_random_uuid(),
    key text unique not null,
    value jsonb
  );
  alter table public.app_settings enable row level security;
  create policy app_settings_select on public.app_settings for select using (true);
  create policy app_settings_write on public.app_settings for all
    using (public.is_admin()) with check (public.is_admin());
  grant select, insert, update, delete on public.app_settings to anon, authenticated;
  insert into public.app_settings (key, value) values ('tariffs', '{"commission_pct": 15}');

  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    driver_id uuid
  );
`);
await su(`insert into public.profiles values ($1, 'admin'), ($2, 'staff'), ($3, 'client'), ($4, 'client'), ($5, 'driver')`,
  [U.admin, U.staff, U.client, U.other, U.drv]);
const order = (await su(`insert into public.transport_requests (created_by_id, driver_id) values ($1, $2) returning id`, [U.client, U.drv])).rows[0].id;

const sql = readFileSync(MIG, 'utf8');
await db.exec(sql);
await db.exec(sql);
check('la migración se aplica dos veces sin error', true);
const seed = (await su(`select value from public.app_settings where key = 'issuer'`)).rows[0]?.value;
check('semilla vacía', seed && seed.name === '' && seed.tax_id === '' && seed.address === '', seed);

const issuerFor = async (uid) => (await as(uid, `select public.order_issuer($1) as v`, [order])).rows[0]?.v;
check('ajuste vacío: order_issuer devuelve null (como hoy)', (await issuerFor(U.client)) === null);

// El admin lo rellena (datos ficticios).
await as(U.admin, `update public.app_settings set value = '{"name": "Titular Prueba SL", "tax_id": "B00000000", "address": "Calle Falsa 1, Albacete"}' where key = 'issuer'`);
const stored = (await su(`select value from public.app_settings where key = 'issuer'`)).rows[0].value;
check('el admin puede editarlo', stored.tax_id === 'B00000000', stored);

const keysFor = async (uid) => (await as(uid, `select key from public.app_settings order by key`)).rows.map(r => r.key);
check('anon NO lee issuer (sí tariffs)', JSON.stringify(await keysFor(null)) === '["tariffs"]', await keysFor(null));
check('un cliente NO lee issuer directamente', !(await keysFor(U.other)).includes('issuer'));
check('el staff sí lo lee', (await keysFor(U.staff)).includes('issuer'));
check('el admin sí lo lee', (await keysFor(U.admin)).includes('issuer'));

const asClient = await issuerFor(U.client);
check('cliente del pedido: recibe los datos', asClient?.name === 'Titular Prueba SL' && asClient?.tax_id === 'B00000000', asClient);
check('conductor del pedido: recibe los datos', (await issuerFor(U.drv))?.tax_id === 'B00000000');
check('staff: recibe los datos', (await issuerFor(U.staff))?.tax_id === 'B00000000');
check('otro usuario: null', (await issuerFor(U.other)) === null);
let anonErr = null;
try { await issuerFor(null); } catch (e) { anonErr = String(e.message || e); }
check('anon no puede llamarla', anonErr !== null, anonErr);

await db.exec(sql);
check('volver a aplicarla no pisa lo editado',
  (await su(`select value->>'tax_id' as t from public.app_settings where key = 'issuer'`)).rows[0].t === 'B00000000');

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
