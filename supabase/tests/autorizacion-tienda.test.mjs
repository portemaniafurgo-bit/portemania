// ============================================================
// Prueba de la migración 0034_autorizacion_tienda.sql sin Postgres, con
// PGlite (Postgres en WebAssembly, en memoria).
//
// Monta un esquema MÍNIMO que imita Supabase (roles, auth.uid(), is_staff(),
// transport_requests con las políticas de la 0003, driver_profiles y un
// storage.objects con las políticas del bucket delivery-proofs de la 0010),
// aplica la 0029 REAL (la de los campos protegidos, sin tocarla) y la 0034
// REAL dos veces, y comprueba:
//   - el dueño de una compra en tienda escribe la autorización con el pedido
//     abierto (pendiente y ya aceptado), y no con el pedido cerrado;
//   - solo referencias de SU pedido en la carpeta autorizacion, máximo 5;
//   - en otros servicios, error;
//   - el conductor ASIGNADO no puede cambiarla (se deshace en silencio), ni un
//     conductor ajeno sobre un pedido pendiente;
//   - al crear el pedido sale vacía aunque se mande algo;
//   - Storage: el dueño sube a <pedido>/autorizacion/ de su compra en tienda
//     abierta y a nada más; abren el fichero el dueño y el conductor
//     asignado, no un conductor que solo ve el pedido en la bolsa.
//
// Cómo ejecutarlo: PGLITE_DIR=<carpeta con @electric-sql/pglite>
//   node supabase/tests/autorizacion-tienda.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG_0029 = path.join(here, '..', 'migrations', '0029_proteger_campos_pedido.sql');
const MIG_0034 = path.join(here, '..', 'migrations', '0034_autorizacion_tienda.sql');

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

/** Como un usuario de la app (uid). */
async function as(uid, q, p = []) {
  return db.transaction(async (tx) => {
    await tx.exec('set local role authenticated');
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: 'authenticated' })]);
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

const CLIENT = '00000000-0000-0000-0000-0000000000c1';
const CLIENT2 = '00000000-0000-0000-0000-0000000000c2';
const DRV = '00000000-0000-0000-0000-0000000000d1';
const DRV2 = '00000000-0000-0000-0000-0000000000d2';

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create function auth.jwt() returns jsonb language sql stable as $$
    select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb)
  $$;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(auth.jwt() ->> 'sub', '')::uuid
  $$;
  create function auth.role() returns text language sql stable as $$
    select nullif(auth.jwt() ->> 'role', '')
  $$;
  grant execute on all functions in schema auth to anon, authenticated, service_role;

  create function public.is_staff() returns boolean language sql stable as $$ select false $$;

  create table public.driver_profiles (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    email text,
    status text
  );
  insert into public.driver_profiles (created_by_id, email, status) values
    ('${DRV}', 'd1@x.es', 'verified'), ('${DRV2}', 'd2@x.es', 'verified');

  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    created_by text,
    status text not null default 'pending',
    service_type text,
    vehicle_type text,
    needs_help boolean,
    origin_floors int,
    destination_floors int,
    origin_has_lift boolean,
    destination_has_lift boolean,
    origin_zone text,
    destination_zone text,
    extra_hours numeric,
    items_count int,
    package_weight numeric,
    stops jsonb,
    estimated_price numeric,
    price_breakdown jsonb,
    proposed_price numeric,
    payment_method text,
    driver_id uuid,
    driver_name text,
    accepted_at timestamptz,
    cargo_description text,
    updated_date timestamptz default now()
  );
  alter table public.transport_requests enable row level security;
  -- Políticas de la 0001/0003.
  create policy transport_requests_select on public.transport_requests for select using (
    public.is_staff() or created_by_id = auth.uid() or driver_id = auth.uid()
    or (status = 'pending' and exists (select 1 from public.driver_profiles dp
        where dp.created_by_id = auth.uid() and dp.status = 'verified')));
  create policy transport_requests_update on public.transport_requests for update using (
    public.is_staff() or created_by_id = auth.uid() or driver_id = auth.uid()
    or (status = 'pending' and exists (select 1 from public.driver_profiles dp
        where dp.created_by_id = auth.uid() and dp.status = 'verified')));
  create policy transport_requests_insert on public.transport_requests for insert to authenticated
    with check (created_by_id = auth.uid() and driver_id is null and status = 'pending');

  -- Storage mínimo.
  create schema storage;
  grant usage on schema storage to anon, authenticated, service_role;
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text,
    name text,
    owner_id text default (auth.uid())::text
  );
  grant select, insert on storage.objects to authenticated;
  alter table storage.objects enable row level security;
  create function storage.foldername(name text) returns text[] language sql immutable as $$
    select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1]
  $$;
  grant execute on function storage.foldername(text) to authenticated;
  -- Las dos políticas de delivery-proofs de la 0010.
  create policy "delivery proofs upload" on storage.objects for insert to authenticated
    with check (bucket_id = 'delivery-proofs' and exists (
      select 1 from public.transport_requests tr
       where tr.id::text = (storage.foldername(name))[1]
         and (tr.driver_id = auth.uid() or public.is_staff())));
  create policy "delivery proofs read" on storage.objects for select to authenticated
    using (bucket_id = 'delivery-proofs' and exists (
      select 1 from public.transport_requests tr
       where tr.id::text = (storage.foldername(name))[1]
         and (tr.created_by_id = auth.uid() or tr.driver_id = auth.uid() or public.is_staff())));
`);

await db.exec(readFileSync(MIG_0029, 'utf8'));
const sql = readFileSync(MIG_0034, 'utf8');
await db.exec(sql);
await db.exec(sql);
check('La 0034 se aplica (sobre la 0029) dos veces sin error', true);

const newOrder = async (service = 'porte_tienda', owner = CLIENT) =>
  (await db.query(
    `insert into public.transport_requests (created_by_id, service_type, estimated_price) values ($1, $2, 40) returning id`,
    [owner, service],
  )).rows[0].id;
const authOf = async (id) =>
  (await db.query('select pickup_authorization as a from public.transport_requests where id = $1', [id])).rows[0].a;
const ref = (id, file = 'ticket.jpg') => `delivery-proofs://${id}/autorizacion/${file}`;
const setAuth = (uid, id, list) =>
  as(uid, `update public.transport_requests set pickup_authorization = $2::jsonb where id = $1`, [id, JSON.stringify(list)]);

// ---------- El dueño ----------
const o1 = await newOrder();
check('Pedido nuevo: autorización vacía', JSON.stringify(await authOf(o1)) === '[]', await authOf(o1));
let e = await errorOf(setAuth(CLIENT, o1, [ref(o1)]));
check('El dueño la sube con el pedido pendiente', e === null && (await authOf(o1))[0] === ref(o1), { e, a: await authOf(o1) });

await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2 where id = $1`, [o1, DRV]);
e = await errorOf(setAuth(CLIENT, o1, [ref(o1), ref(o1, 'firma.pdf')]));
check('…y con el pedido ya aceptado (sigue abierto)', e === null && (await authOf(o1)).length === 2, { e, a: await authOf(o1) });

e = await errorOf(setAuth(CLIENT, o1, [ref(o1, 'a'), ref(o1, 'b'), ref(o1, 'c'), ref(o1, 'd'), ref(o1, 'e'), ref(o1, 'f')]));
check('Más de 5 archivos: error', e !== null && /como mucho 5/.test(e), e);

const o2 = await newOrder();
e = await errorOf(setAuth(CLIENT, o1, [ref(o2)]));
check('Referencia de OTRO pedido: error', e !== null && /no válido/.test(e), e);
e = await errorOf(setAuth(CLIENT, o1, [`delivery-proofs://${o1}/firma.png`]));
check('Fuera de la carpeta autorizacion: error', e !== null && /no válido/.test(e), e);
e = await errorOf(setAuth(CLIENT, o1, ['https://otro.sitio/x.jpg']));
check('Un enlace cualquiera: error', e !== null && /no válido/.test(e), e);
e = await errorOf(setAuth(CLIENT, o1, [`delivery-proofs://${o1}/autorizacion/../../${o2}/x.jpg`]));
check('Con «..» en la ruta: error', e !== null && /no válido/.test(e), e);

e = await errorOf(setAuth(CLIENT, o1, []));
check('El dueño puede vaciarla', e === null && (await authOf(o1)).length === 0, { e, a: await authOf(o1) });
await setAuth(CLIENT, o1, [ref(o1)]);

const porte = await newOrder('porte');
e = await errorOf(setAuth(CLIENT, porte, [ref(porte)]));
check('En un porte normal: error', e !== null && /solo existe en la compra en tienda/.test(e), e);

const closed = await newOrder();
await db.query(`update public.transport_requests set status = 'delivered' where id = $1`, [closed]);
e = await errorOf(setAuth(CLIENT, closed, [ref(closed)]));
check('Con el pedido entregado: error', e !== null && /ya está cerrado/.test(e), e);

// ---------- Los demás ----------
e = await errorOf(setAuth(DRV, o1, [ref(o1, 'otra.jpg')]));
check('El conductor ASIGNADO no puede cambiarla (se deshace en silencio)', e === null && (await authOf(o1))[0] === ref(o1) && (await authOf(o1)).length === 1, { e, a: await authOf(o1) });
const o3 = await newOrder();
e = await errorOf(setAuth(DRV2, o3, [ref(o3)]));
check('Un conductor ajeno sobre un pedido pendiente tampoco', e === null && (await authOf(o3)).length === 0, { e, a: await authOf(o3) });
e = await errorOf(setAuth(CLIENT2, o3, [ref(o3)]));
check('Otro cliente: no la cambia', e === null && (await authOf(o3)).length === 0, { e, a: await authOf(o3) });

// Al crear, aunque la mande, sale vacía.
const ins = await as(CLIENT,
  `insert into public.transport_requests (created_by_id, service_type, pickup_authorization) values ($1, 'porte_tienda', $2::jsonb) returning id`,
  [CLIENT, JSON.stringify(['https://x/y.jpg'])]);
const insId = ins.rows[0].id;
check('Al crear el pedido desde la app sale vacía aunque se mande algo', JSON.stringify(await authOf(insId)) === '[]', await authOf(insId));

// El servidor (postgres) sí puede.
await db.query(`update public.transport_requests set pickup_authorization = '["x"]' where id = $1`, [o3]);
check('El servidor puede escribirla', (await authOf(o3))[0] === 'x');

// ---------- Storage ----------
const upload = (uid, name) =>
  errorOf(as(uid, `insert into storage.objects (bucket_id, name) values ('delivery-proofs', $1)`, [name]));
check('Storage: el dueño sube a <pedido>/autorizacion/', (await upload(CLIENT, `${o1}/autorizacion/t.jpg`)) === null);
check('Storage: el dueño NO sube fuera de autorizacion', (await upload(CLIENT, `${o1}/firma.png`)) !== null);
check('Storage: el dueño NO sube en un porte normal', (await upload(CLIENT, `${porte}/autorizacion/t.jpg`)) !== null);
check('Storage: el dueño NO sube con el pedido entregado', (await upload(CLIENT, `${closed}/autorizacion/t.jpg`)) !== null);
check('Storage: otro cliente NO sube al pedido ajeno', (await upload(CLIENT2, `${o3}/autorizacion/t.jpg`)) !== null);
check('Storage: un conductor ajeno NO sube', (await upload(DRV2, `${o3}/autorizacion/t.jpg`)) !== null);

const sees = async (uid, name) =>
  (await as(uid, `select count(*)::int as n from storage.objects where bucket_id = 'delivery-proofs' and name = $1`, [name])).rows[0].n === 1;
const file = `${o1}/autorizacion/t.jpg`;
check('Storage: el dueño abre el fichero', await sees(CLIENT, file));
check('Storage: el conductor asignado abre el fichero', await sees(DRV, file));
check('Storage: un conductor que no es el asignado NO lo abre', !(await sees(DRV2, file)));
check('Storage: otro cliente NO lo abre', !(await sees(CLIENT2, file)));

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
