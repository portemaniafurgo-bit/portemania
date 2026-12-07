// ============================================================
// Prueba de la migración 0033_comision_por_pedido.sql sin Postgres, con
// PGlite (Postgres en WebAssembly, en memoria).
//
// Monta el mismo esquema mínimo que partners.test.mjs (roles anon /
// authenticated / service_role, auth.uid(), is_staff(), la RLS REAL de
// transport_requests y los triggers REALES de la 0001/0010/0027 copiados), le
// añade un disparador «after update of status, driver_id» que imita al de los
// correos de fase (0032) para contar si salta, aplica la 0029 REAL y después
// la 0033 REAL sin tocarlas, y comprueba:
//   - relleno: pedidos con conductor o entregados quedan con la comisión
//     vigente; sin tocar updated_date ni disparar el trigger de fase;
//   - se puede aplicar dos veces y no re-sella lo ya sellado;
//   - sellado al aceptar (conductor directo, servidor/RPC, reasignación admin);
//   - no cambia al subir la tarifa después;
//   - se limpia al cancelar el conductor y se vuelve a sellar con la vigente;
//   - ni cliente, ni conductor, ni staff pueden escribirla (update ni insert);
//   - offer_drivers_public: solo el dueño y solo columnas públicas.
//
// Cómo ejecutarlo: igual que partners.test.mjs
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/comision-por-pedido.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG_0029 = path.join(here, '..', 'migrations', '0029_proteger_campos_pedido.sql');
const MIG_0033 = path.join(here, '..', 'migrations', '0033_comision_por_pedido.sql');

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
const suExec = (q) => db.exec(q);

async function as(uid, q, p = []) {
  return db.transaction(async (tx) => {
    const role = uid ? 'authenticated' : 'anon';
    await tx.exec(`set local role ${role}`);
    const claims = uid ? { sub: uid, role, email: EMAIL[uid] } : { role };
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
const EMAIL = {}; // email del JWT de cada usuario (la RLS y la 0029 casan el perfil por email)
const pctOf = async (id) => {
  const v = (await su(`select commission_pct from public.transport_requests where id = $1`, [id])).rows[0]?.commission_pct;
  return v == null ? null : Number(v);
};
const setTariff = (pct) =>
  su(`update public.app_settings set value = value || jsonb_build_object('commission_pct', $1::numeric) where key = 'tariffs'`, [pct]);

const U = {
  admin: '00000000-0000-0000-0000-0000000000a1',
  staff: '00000000-0000-0000-0000-0000000000a2',
  drv: '00000000-0000-0000-0000-0000000000d1',
  drv2: '00000000-0000-0000-0000-0000000000d2',
  c1: '00000000-0000-0000-0000-0000000000c1',
  c2: '00000000-0000-0000-0000-0000000000c2',
};

await suExec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;

  create schema auth;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users (id uuid primary key, email text);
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

  create table public.profiles (id uuid primary key, email text, role text not null default 'client');
  create table public.driver_profiles (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    created_by_id uuid,
    email text,
    full_name text,
    phone text,
    photo_url text,
    status text not null default 'pending_verification',
    average_rating numeric not null default 5,
    rating numeric,
    rating_count integer not null default 0,
    total_trips integer not null default 0
  );
  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    updated_date timestamptz not null default now(),
    created_by text,
    created_by_id uuid,
    status text not null default 'pending',
    estimated_price numeric,
    final_price numeric,
    price_breakdown jsonb not null default '[]'::jsonb,
    payment_method text not null default 'card',
    payment_status text not null default 'pending',
    stripe_session_id text,
    driver_id uuid,
    driver_name text,
    accepted_at timestamptz,
    driver_cancel_at timestamptz,
    proposed_price numeric,
    service_type text,
    vehicle_type text,
    needs_help boolean not null default false,
    origin_floors integer not null default 0,
    destination_floors integer not null default 0,
    origin_has_lift boolean,
    destination_has_lift boolean,
    origin_zone text not null default 'albacete',
    destination_zone text not null default 'albacete',
    extra_hours numeric not null default 0,
    items_count integer,
    package_weight text,
    stops jsonb not null default '[]'::jsonb,
    driver_transfer_id text,
    driver_transfer_amount numeric,
    driver_transferred_at timestamptz,
    tip_payment_intent_id text,
    tip_transfer_id text,
    tip_transfer_amount numeric,
    tip_transferred_at timestamptz,
    delivered_stamped_at timestamptz
  );
  create table public.price_offers (
    id uuid primary key default gen_random_uuid(),
    request_id uuid not null references public.transport_requests (id) on delete cascade,
    driver_id uuid not null,
    driver_name text,
    amount numeric not null,
    status text not null default 'pending'
  );
  create table public.app_settings (key text primary key, value jsonb);
  insert into public.app_settings (key, value) values ('tariffs', '{"commission_pct": 15, "porte_base": 49}');

  create or replace function public.is_staff()
  returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles p where p.id = auth.uid() and p.role in ('admin', 'staff'));
  $$;

  alter table public.transport_requests enable row level security;
  create policy transport_requests_select on public.transport_requests for select
    using (public.is_staff() or created_by_id = auth.uid() or driver_id = auth.uid()
      or (status = 'pending' and exists (select 1 from public.driver_profiles dp
            where (dp.created_by_id = auth.uid() or lower(dp.email) = lower(auth.jwt() ->> 'email'))
              and dp.status = 'verified')));
  create policy transport_requests_insert on public.transport_requests for insert
    with check (created_by_id = auth.uid());
  create policy transport_requests_update on public.transport_requests for update
    using (public.is_staff() or created_by_id = auth.uid() or driver_id = auth.uid()
      or (status = 'pending' and exists (select 1 from public.driver_profiles dp
            where (dp.created_by_id = auth.uid() or lower(dp.email) = lower(auth.jwt() ->> 'email'))
              and dp.status = 'verified')))
    with check (public.is_staff() or created_by_id = auth.uid() or driver_id = auth.uid()
      or (status = 'pending' and driver_id is null));

  create or replace function public.set_updated_date()
  returns trigger language plpgsql as $$
  begin
    new.updated_date := now();
    return new;
  end;
  $$;
  create trigger set_updated_date before update on public.transport_requests
    for each row execute function public.set_updated_date();

  create or replace function public.protect_order_payment_fields()
  returns trigger language plpgsql security invoker set search_path = public as $$
  begin
    if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
       or coalesce(auth.role(), '') = 'service_role' then
      return new;
    end if;
    if public.is_staff() then
      return new;
    end if;
    new.payment_status := old.payment_status;
    new.final_price := old.final_price;
    new.stripe_session_id := old.stripe_session_id;
    return new;
  end;
  $$;
  create trigger trg_protect_order_payment_fields
    before update on public.transport_requests
    for each row execute function public.protect_order_payment_fields();

  create or replace function public.stamp_final_price()
  returns trigger language plpgsql security invoker set search_path = public as $$
  begin
    if new.status = 'delivered' and old.status is distinct from 'delivered' and new.final_price is null then
      new.final_price := new.estimated_price;
    end if;
    return new;
  end;
  $$;
  create trigger trg_stamp_final_price
    before update on public.transport_requests
    for each row execute function public.stamp_final_price();

  -- Imita al disparador de correos de fase (0032) y a los de avisos y
  -- comerciales («after update of status ...»): cuenta cuántas veces salta.
  create table public.phase_hits (request_id uuid, at timestamptz default now());
  create or replace function public.fake_phase_email()
  returns trigger language plpgsql security definer set search_path = public as $$
  begin
    insert into public.phase_hits (request_id) values (new.id);
    return new;
  end;
  $$;
  create trigger zz_notify_phase_email
    after update of status, driver_id on public.transport_requests
    for each row execute function public.fake_phase_email();
`);

for (const [id, email, role] of [
  [U.admin, 'admin@x.test', 'admin'], [U.staff, 'staff@x.test', 'staff'],
  [U.drv, 'drv@x.test', 'driver'], [U.drv2, 'drv2@x.test', 'driver'],
  [U.c1, 'c1@x.test', 'client'], [U.c2, 'c2@x.test', 'client'],
]) {
  EMAIL[id] = email;
  await su(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  await su(`insert into public.profiles (id, email, role) values ($1, $2, $3)`, [id, email, role]);
}
// drv: perfil creado por el admin (created_by_id ajeno), casa por email.
await su(`insert into public.driver_profiles (created_by_id, email, full_name, phone, photo_url, status, rating, rating_count, total_trips)
          values ($1, 'DRV@x.test', 'Dani Pérez García', '600111222', 'https://x/dani.jpg', 'verified', 4.8, 12, 37),
                 ($2, 'drv2@x.test', 'Dora', '600333444', null, 'verified', null, 0, 0)`, [U.admin, U.drv2]);

// ---------- pedidos que existen ANTES de aplicar la 0033 ----------
const OLD = '2026-01-10T10:00:00Z';
async function legacy(status, driver) {
  const r = await su(
    `insert into public.transport_requests (created_by_id, status, estimated_price, driver_id, updated_date)
     values ($1, $2, 100, $3, $4) returning id`, [U.c1, status, driver, OLD]);
  return r.rows[0].id;
}
const L = {
  accepted: await legacy('accepted', U.drv),
  delivered: await legacy('delivered', U.drv),
  deliveredNoDriver: await legacy('delivered', null),
  pending: await legacy('pending', null),
  cancelled: await legacy('cancelled', null),
};

await suExec(readFileSync(MIG_0029, 'utf8'));
const sql0033 = readFileSync(MIG_0033, 'utf8');
const e1 = await errorOf(suExec(sql0033));
check('la 0033 se aplica sin errores', e1 === null, e1);
if (e1) {
  console.log(`\n${ok} OK, ${fail} FAIL`);
  process.exit(1);
}

check('relleno: aceptado con conductor → 15', (await pctOf(L.accepted)) === 15);
check('relleno: entregado con conductor → 15', (await pctOf(L.delivered)) === 15);
check('relleno: entregado sin conductor → 15', (await pctOf(L.deliveredNoDriver)) === 15);
check('relleno: pendiente sin conductor → NULL', (await pctOf(L.pending)) === null);
check('relleno: cancelado sin conductor → NULL', (await pctOf(L.cancelled)) === null);
const upd = (await su(`select count(*)::int n from public.transport_requests where updated_date <> $1::timestamptz`, [OLD])).rows[0].n;
check('relleno: no toca updated_date', upd === 0, upd);
const hits0 = (await su(`select count(*)::int n from public.phase_hits`)).rows[0].n;
check('relleno: no dispara el trigger «after update of status, driver_id» (correos/avisos)', hits0 === 0, hits0);
const trg = (await su(`select tgenabled from pg_trigger where tgname = 'set_updated_date' and tgrelid = 'public.transport_requests'::regclass`)).rows[0];
check('set_updated_date vuelve a quedar activo tras el relleno', trg?.tgenabled === 'O', trg);

// Segunda pasada con la tarifa ya en 30: no re-sella.
await setTariff(30);
const e2 = await errorOf(suExec(sql0033));
check('la 0033 se puede aplicar dos veces', e2 === null, e2);
check('segunda pasada: lo ya sellado sigue en 15', (await pctOf(L.accepted)) === 15 && (await pctOf(L.delivered)) === 15);
await setTariff(15);

const order = (
  await su(`select tgname from pg_trigger where tgrelid = 'public.transport_requests'::regclass and not tgisinternal
    and tgname in ('trg_protect_order_core_fields','trg_stamp_final_price','zz_seal_order_commission') order by tgname`)
).rows.map((r) => r.tgname);
check('orden: core (0029) < stamp_final_price < zz_seal_order_commission',
  JSON.stringify(order) === JSON.stringify(['trg_protect_order_core_fields', 'trg_stamp_final_price', 'zz_seal_order_commission']), order);

// ---------- el cliente crea un pedido intentando colar commission_pct ----------
const created = await as(U.c1,
  `insert into public.transport_requests (created_by_id, status, estimated_price, commission_pct)
   values ($1, 'pending', 100, 0) returning id`, [U.c1]);
const R1 = created.rows[0].id;
check('insert del cliente con commission_pct = 0 → NULL', (await pctOf(R1)) === null);

// ---------- el conductor acepta directo (update de un tercero, 0029) ----------
const acc = await as(U.drv,
  `update public.transport_requests set status = 'accepted', driver_id = $2, driver_name = 'Dani',
     accepted_at = now(), commission_pct = 0 where id = $1 and status = 'pending' returning id`, [R1, U.drv]);
check('conductor acepta directo: la fila se actualiza', acc.rows.length === 1);
check('sellado al aceptar con la vigente (15), aunque intente mandar 0', (await pctOf(R1)) === 15);

// ---------- sube la tarifa: lo aceptado no cambia ----------
await setTariff(30);
await as(U.drv, `update public.transport_requests set status = 'in_transit' where id = $1`, [R1]);
check('subir la tarifa a 30 no cambia un pedido ya aceptado (sigue 15)', (await pctOf(R1)) === 15);
await as(U.drv, `update public.transport_requests set commission_pct = 0 where id = $1`, [R1]);
check('el conductor no puede escribirla', (await pctOf(R1)) === 15);
await as(U.c1, `update public.transport_requests set commission_pct = 1 where id = $1`, [R1]);
check('el cliente no puede escribirla', (await pctOf(R1)) === 15);
await as(U.staff, `update public.transport_requests set commission_pct = 2 where id = $1`, [R1]);
check('el staff tampoco la escribe por la API', (await pctOf(R1)) === 15);

// ---------- el conductor cancela: se limpia; otro acepta: vigente ----------
await as(U.drv,
  `update public.transport_requests set status = 'pending', driver_id = null, driver_name = null,
     accepted_at = null, driver_cancel_at = now() where id = $1`, [R1]);
check('el conductor cancela → vuelve a pendientes sin comisión (NULL)', (await pctOf(R1)) === null);
await as(U.drv2,
  `update public.transport_requests set status = 'accepted', driver_id = $2, driver_name = 'Dora', accepted_at = now()
   where id = $1 and status = 'pending'`, [R1, U.drv2]);
check('el siguiente conductor sella la vigente entonces (30)', (await pctOf(R1)) === 30);

// ---------- vía servidor (como accept_price_offer / accept_at_client_price) ----------
const R2 = (await su(`insert into public.transport_requests (created_by_id, status, estimated_price, proposed_price)
                      values ($1, 'pending', 100, 90) returning id`, [U.c2])).rows[0].id;
check('pedido creado por el servidor sin conductor → NULL', (await pctOf(R2)) === null);
await su(`update public.transport_requests set status = 'accepted', driver_id = $2, driver_name = 'Dani',
            accepted_at = now(), final_price = 90 where id = $1 and status = 'pending'`, [R2, U.drv]);
check('aceptar por RPC (postgres) sella la vigente (30)', (await pctOf(R2)) === 30);

// ---------- reasignación del admin A → B con la tarifa en 25 ----------
await setTariff(25);
await as(U.admin, `update public.transport_requests set driver_id = $2, driver_name = 'Dora' where id = $1`, [R2, U.drv2]);
check('reasignación del admin a otro conductor sella la vigente (25)', (await pctOf(R2)) === 25);

// ---------- entrega: se conserva ----------
await as(U.drv2, `update public.transport_requests set status = 'picked_up' where id = $1`, [R2]);
await as(U.drv2, `update public.transport_requests set status = 'delivered' where id = $1`, [R2]);
check('al entregar se conserva la sellada (25)', (await pctOf(R2)) === 25);

// ---------- el servidor sí puede corregirla sin cambiar de conductor ----------
await su(`update public.transport_requests set commission_pct = 20 where id = $1`, [R2]);
check('el servidor (postgres) puede corregirla a mano', (await pctOf(R2)) === 20);

// ---------- reasignación del admin de un pedido YA entregado: no re-sella ----------
await setTariff(35);
await as(U.admin, `update public.transport_requests set driver_id = $2, driver_name = 'Dani' where id = $1`, [R2, U.drv]);
check('entregado + reasignación del admin: conserva la sellada (20, no 35)', (await pctOf(R2)) === 20);
await as(U.admin, `update public.transport_requests set driver_id = null, driver_name = null where id = $1`, [R2]);
check('entregado + admin quita el conductor: no se limpia (20)', (await pctOf(R2)) === 20);
await as(U.admin, `update public.transport_requests set commission_pct = 1 where id = $1`, [R2]);
check('entregado: el staff sigue sin poder escribirla (20)', (await pctOf(R2)) === 20);
await su(`update public.transport_requests set driver_id = $2, commission_pct = 18 where id = $1`, [R2, U.drv2]);
check('entregado: el servidor sí puede fijarla a mano al reasignar (18)', (await pctOf(R2)) === 18);
await setTariff(25);

// ---------- tarifa sin commission_pct: NULL, no un número inventado ----------
await su(`update public.app_settings set value = value - 'commission_pct' where key = 'tariffs'`);
const R3 = (await su(`insert into public.transport_requests (created_by_id, status, estimated_price) values ($1, 'pending', 50) returning id`, [U.c1])).rows[0].id;
await as(U.drv, `update public.transport_requests set status = 'accepted', driver_id = $2 where id = $1`, [R3, U.drv]);
check('sin commission_pct en tariffs: se queda NULL (la pantalla usa la vigente)', (await pctOf(R3)) === null);
await setTariff(30);

// ---------- offer_drivers_public ----------
const R4 = (await su(`insert into public.transport_requests (created_by_id, status, estimated_price, proposed_price)
                      values ($1, 'pending', 100, 80) returning id`, [U.c1])).rows[0].id;
await su(`insert into public.price_offers (request_id, driver_id, driver_name, amount, status) values
            ($1, $2, 'Dani Pérez García', 95, 'pending'),
            ($1, $3, 'Dora', 99, 'rejected')`, [R4, U.drv, U.drv2]);
const pub = await as(U.c1, `select * from public.offer_drivers_public($1)`, [R4]);
const row = pub.rows[0];
check('offer_drivers_public: el dueño ve solo las ofertas vivas', pub.rows.length === 1, pub.rows);
check('offer_drivers_public: nombre de pila, foto, valoración y servicios',
  row?.first_name === 'Dani' && row?.photo_url === 'https://x/dani.jpg' && Number(row?.rating) === 4.8 && row?.total_trips === 37, row);
check('offer_drivers_public: sin teléfono, email ni apellidos',
  !('phone' in (row || {})) && !('email' in (row || {})) && !JSON.stringify(row).includes('García'), row);
const eOther = await errorOf(as(U.c2, `select * from public.offer_drivers_public($1)`, [R4]));
check('offer_drivers_public: otro cliente no puede', eOther && eOther.includes('No es tu pedido'), eOther);
const eAnon = await errorOf(as(null, `select * from public.offer_drivers_public($1)`, [R4]));
check('offer_drivers_public: sin sesión no puede', eAnon !== null, eAnon);
console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
