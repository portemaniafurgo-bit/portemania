// ============================================================
// Prueba de la migración 0028_partners.sql (ClicyVoy Partners) sin Postgres.
//
// Usa PGlite (Postgres compilado a WebAssembly, en memoria). Monta un esquema
// MÍNIMO que imita lo de Supabase que la migración necesita (roles anon /
// authenticated / service_role, auth.users, auth.uid(), profiles,
// transport_requests, app_settings, is_admin(), is_staff() y los permisos por
// defecto de Supabase), aplica el fichero 0028 REAL sin tocarlo y recorre los
// escenarios como distintos usuarios (set local role + claims del JWT).
//
// Cómo ejecutarlo (no hace falta instalar nada en el repo):
//   1. En una carpeta cualquiera:   npm i --no-save @electric-sql/pglite
//   2. Desde ESA carpeta:           node <repo>/supabase/tests/partners.test.mjs
//      o desde donde sea (bash):    PGLITE_DIR=<esa carpeta> node supabase/tests/partners.test.mjs
//      (PowerShell):                $env:PGLITE_DIR = '<esa carpeta>'; node supabase/tests/partners.test.mjs
// Imprime una línea por comprobación y al final "N OK, M FAIL" (sale con
// código 1 si hay algún FAIL).
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION = path.join(here, '..', 'migrations', '0028_partners.sql');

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
  console.error('No encuentro @electric-sql/pglite. Instálalo en una carpeta (npm i --no-save @electric-sql/pglite) y ejecuta desde ahí o con PGLITE_DIR=<carpeta>.');
  process.exit(2);
}

const PGlite = await loadPGlite();
const db = new PGlite();

// ---------- utilidades ----------
let ok = 0;
let fail = 0;
const notices = [];
const onNotice = (n) => notices.push(n);

function check(name, cond, extra) {
  if (cond) {
    ok++;
    console.log(`OK   ${name}`);
  } else {
    fail++;
    console.log(`FAIL ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`);
  }
}

const warnings = () => notices.filter((n) => n.severity === 'WARNING');
let warnMark = 0;
const markWarnings = () => { warnMark = warnings().length; };
const newWarnings = () => warnings().slice(warnMark);

/** Como superusuario (postgres), igual que el backoffice o una migración. */
const su = (q, p = []) => db.query(q, p, { onNotice });
const suExec = (q) => db.exec(q, { onNotice });

/** Como un usuario de la app (uid) o como anónimo (uid = null). */
async function as(uid, q, p = []) {
  return db.transaction(async (tx) => {
    const role = uid ? 'authenticated' : 'anon';
    await tx.exec(`set local role ${role}`);
    const claims = uid ? { sub: uid, role } : { role };
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
    return tx.query(q, p, { onNotice });
  });
}

async function rpc(uid, fn, args = []) {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  const r = await as(uid, `select public.${fn}(${ph}) as r`, args);
  return r.rows[0].r;
}

async function errorOf(promise) {
  try {
    await promise;
    return null;
  } catch (e) {
    return String(e.message || e);
  }
}

const num = (v) => Number(v);

// ---------- usuarios ----------
const U = {
  admin: '00000000-0000-0000-0000-0000000000a1',
  p1: '00000000-0000-0000-0000-0000000000b1', // comercial Ana (y a veces conductora)
  p2: '00000000-0000-0000-0000-0000000000b2', // comercial Bea
  drv: '00000000-0000-0000-0000-0000000000d1', // conductor normal
  c1: '00000000-0000-0000-0000-0000000000c1',
  c2: '00000000-0000-0000-0000-0000000000c2',
  c3: '00000000-0000-0000-0000-0000000000c3',
  c4: '00000000-0000-0000-0000-0000000000c4',
  c5: '00000000-0000-0000-0000-0000000000c5',
  c6: '00000000-0000-0000-0000-0000000000c6',
  c7: '00000000-0000-0000-0000-0000000000c7',
};

// ---------- esquema mínimo que imita Supabase ----------
await suExec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;

  -- Permisos por defecto de Supabase: todo lo nuevo en public se concede a
  -- anon/authenticated/service_role (por eso la migración tiene que revocar).
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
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

  create table public.profiles (
    id uuid primary key references auth.users (id) on delete cascade,
    email text,
    full_name text,
    role text not null default 'client',
    created_date timestamptz not null default now()
  );

  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    created_by_id uuid,
    status text not null default 'pending',
    estimated_price numeric,
    final_price numeric,
    price_breakdown jsonb not null default '[]'::jsonb,
    payment_method text not null default 'card',
    driver_id uuid,
    tip_amount numeric
  );

  create table public.app_settings (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    key text unique not null,
    value jsonb
  );

  -- Mismas firmas y cuerpo que producción (0001).
  create or replace function public.is_admin()
  returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles p
      where p.id = auth.uid() and (p.role = 'admin' or p.email = 'renato.0550.calero@gmail.com'));
  $$;
  create or replace function public.is_staff()
  returns boolean language sql stable security definer set search_path = public as $$
    select exists (select 1 from public.profiles p
      where p.id = auth.uid() and (p.role in ('admin', 'staff') or p.email = 'renato.0550.calero@gmail.com'));
  $$;

  alter table public.app_settings enable row level security;
  create policy app_settings_select on public.app_settings for select using (true);
  create policy app_settings_write on public.app_settings for all
    using (public.is_admin()) with check (public.is_admin());
  insert into public.app_settings (key, value) values ('tariffs', '{"commission_pct": 15}');
`);

const migrationSql = readFileSync(MIGRATION, 'utf8');
let applyErr = await errorOf(suExec(migrationSql));
check('la migración 0028 se aplica sin errores', applyErr === null, applyErr);
if (applyErr) {
  console.log(`\n${ok} OK, ${fail + 1} FAIL`);
  process.exit(1);
}

// Usuarios y perfiles
async function addUser(id, email, fullName, role = 'client', daysOld = 0) {
  await su(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
  await su(
    `insert into public.profiles (id, email, full_name, role, created_date)
     values ($1, $2, $3, $4, now() - make_interval(days => $5::int))`,
    [id, email, fullName, role, daysOld],
  );
}
await addUser(U.admin, 'admin@x.test', 'Admin Jefe', 'admin');
await addUser(U.p1, 'ana@x.test', 'Ana López');
await addUser(U.p2, 'bea@x.test', 'Bea Ruiz');
await addUser(U.drv, 'drv@x.test', 'Dani Conductor', 'driver');
await addUser(U.c1, 'carla@x.test', 'Carla Gómez Pérez');
await addUser(U.c2, 'c2@x.test', 'Carlos Viejo');
await addUser(U.c3, 'c3@x.test', 'Cris Antiguo', 'client', 40);
await addUser(U.c4, 'c4@x.test', '');
await addUser(U.c5, 'c5@x.test', 'Celia');
await addUser(U.c6, 'c6@x.test', 'Clara');
await addUser(U.c7, 'c7@x.test', 'Coral');

// Pedidos: crear y cambiar estado como superusuario salvo que se diga otra cosa.
async function newOrder(client, { estimated = 100, final = null, breakdown = [], method = 'card', driver = U.drv, tip = null } = {}) {
  const r = await su(
    `insert into public.transport_requests (created_by_id, status, estimated_price, final_price, price_breakdown, payment_method, driver_id, tip_amount)
     values ($1, 'accepted', $2, $3, $4::jsonb, $5, $6, $7) returning id`,
    [client, estimated, final, JSON.stringify(breakdown), method, driver, tip],
  );
  return r.rows[0].id;
}
const setStatus = (id, status) => su(`update public.transport_requests set status = $2 where id = $1`, [id, status]);
const commissionOf = async (reqId) =>
  (await su(`select * from public.partner_commissions where request_id = $1`, [reqId])).rows[0];
const setSetting = (patch) =>
  su(`update public.app_settings set value = value || $1::jsonb where key = 'partner_program'`, [JSON.stringify(patch)]);

// ---------- ajustes ----------
{
  const s = (await su(`select value from public.app_settings where key = 'partner_program'`)).rows[0]?.value;
  check('ajustes partner_program creados con los valores del brief',
    s && s.enabled === true && s.first_pct === 5 && s.repeat_pct === 2 && s.hold_days === 15 &&
    s.min_payout === 20 && s.payout_interval_days === 30 && s.claim_window_days === 30 &&
    s.hold_same_driver_cash === true, s);
}

// ---------- alta de comercial ----------
markWarnings();
{
  let r = await rpc(U.p1, 'partner_activate', ['Ana López', '  Ana-Lopez ']);
  check('activar: alta correcta y slug normalizado a minúsculas', r.ok === true && r.slug === 'ana-lopez', r);
  r = await rpc(U.p1, 'partner_activate', ['Ana', 'otra-ana']);
  check('activar: un comercial por usuario (already_partner)', r.ok === false && r.reason === 'already_partner', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'ana-lopez']);
  check('activar: slug ocupado (slug_taken)', r.reason === 'slug_taken', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'Admin']);
  check('activar: palabra reservada (reserved_slug)', r.reason === 'reserved_slug', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'clicyvoy']);
  check('activar: "clicyvoy" reservado', r.reason === 'reserved_slug', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'ab']);
  check('activar: slug demasiado corto (bad_slug)', r.reason === 'bad_slug', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'bea ruiz!']);
  check('activar: caracteres no válidos (bad_slug)', r.reason === 'bad_slug', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea', 'a'.repeat(31)]);
  check('activar: slug de 31 caracteres (bad_slug)', r.reason === 'bad_slug', r);
  r = await rpc(U.p2, 'partner_activate', [' B ', 'bea']);
  check('activar: nombre demasiado corto (bad_name)', r.reason === 'bad_name', r);
  r = await rpc(U.p2, 'partner_activate', ['Bea Ruiz', 'bea']);
  check('activar: segunda comercial correcta', r.ok === true && r.slug === 'bea', r);
  const e = await errorOf(rpc(null, 'partner_activate', ['Anon', 'anon-x']));
  check('activar: anónimo no puede llamarla', e !== null && /permission denied/i.test(e), e);
}

// ---------- datos de cobro ----------
{
  let r = await rpc(U.p1, 'partner_update_payout_data', ['Ana López', 'ES12 3456']);
  check('IBAN: forma incorrecta (bad_iban)', r.reason === 'bad_iban', r);
  r = await rpc(U.p1, 'partner_update_payout_data', ['A', 'ES9121000418450200051332']);
  check('IBAN: titular demasiado corto (bad_holder)', r.reason === 'bad_holder', r);
  r = await rpc(U.p1, 'partner_update_payout_data', ['Ana López', 'es91 2100 0418 4502 0005 1332']);
  check('IBAN: español con espacios aceptado y normalizado', r.ok === true && r.iban_last4 === '1332', r);
  const stored = (await su(`select payout_iban from public.partners where user_id = $1`, [U.p1])).rows[0].payout_iban;
  check('IBAN: guardado sin espacios y en mayúsculas', stored === 'ES9121000418450200051332', stored);
  r = await rpc(U.c1, 'partner_update_payout_data', ['Carla', 'ES9121000418450200051332']);
  check('IBAN: quien no es comercial (not_partner)', r.reason === 'not_partner', r);
  r = await rpc(U.p1, 'partner_update_payout_data', ['Ana López', 'ES91210004184502000513']);
  check('IBAN: español con 20 dígitos rechazado', r.reason === 'bad_iban', r);
  // Se deja el IBAN bueno puesto
  await rpc(U.p1, 'partner_update_payout_data', ['Ana López', 'ES9121000418450200051332']);
  const de = await rpc(U.p2, 'partner_update_payout_data', ['Bea Ruiz', 'DE89 3704 0044 0532 0130 00']);
  check('IBAN: extranjero genérico aceptado', de.ok === true, de);
  // Bea se queda SIN datos de cobro para probar no_payout_data
  await su(`update public.partners set payout_holder = null, payout_iban = null where slug = 'bea'`);
}

// ---------- página pública ----------
{
  let r = await rpc(null, 'partner_public', ['ANA-LOPEZ']);
  check('público: anónimo ve nombre de pila y activo', r.first_name === 'Ana' && r.active === true, r);
  check('público: solo devuelve first_name y active', JSON.stringify(Object.keys(r).sort()) === '["active","first_name"]', r);
  r = await rpc(null, 'partner_public', ['no-existe']);
  check('público: slug desconocido = inactivo', r.active === false && r.first_name === null, r);
  for (const fn of ['partner_dashboard', 'partner_clients', 'partner_request_payout', 'partner_admin_list']) {
    const e = await errorOf(rpc(null, fn));
    check(`anónimo: no puede ejecutar ${fn}`, e !== null && /permission denied/i.test(e), e);
  }
  const e = await errorOf(rpc(null, 'partner_claim_referral', ['ana-lopez']));
  check('anónimo: no puede ejecutar partner_claim_referral', e !== null && /permission denied/i.test(e), e);
  for (const t of ['partners', 'partner_referrals', 'partner_commissions', 'partner_payouts']) {
    const e2 = await errorOf(as(null, `select * from public.${t}`));
    check(`anónimo: no puede leer ${t}`, e2 !== null && /permission denied/i.test(e2), e2);
  }
  for (const fn of ['partner_program_settings()', 'partner_totals(null)', "partner_first_name('x')"]) {
    const e3 = await errorOf(as(U.c1, `select public.${fn}`));
    check(`authenticated: no puede ejecutar el auxiliar ${fn}`, e3 !== null && /permission denied/i.test(e3), e3);
  }
}

// ---------- atribución ----------
{
  let r = await rpc(U.c1, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: cliente nuevo queda con Ana', r.ok === true, r);
  r = await rpc(U.c1, 'partner_claim_referral', ['Ana-Lopez']);
  check('atribución: repetir con el mismo comercial es idempotente (ok)', r.ok === true && r.already === true, r);
  r = await rpc(U.c1, 'partner_claim_referral', ['bea']);
  check('atribución: ya tiene comercial (already_referred)', r.reason === 'already_referred', r);
  r = await rpc(U.p1, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: su propio enlace (own_link)', r.reason === 'own_link', r);
  await newOrder(U.c2, { driver: null });
  r = await rpc(U.c2, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: ya tenía pedidos (has_orders)', r.reason === 'has_orders', r);
  r = await rpc(U.c3, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: perfil de hace 40 días (not_new)', r.reason === 'not_new', r);
  r = await rpc(U.c4, 'partner_claim_referral', ['no-existe']);
  check('atribución: código desconocido (unknown_code)', r.reason === 'unknown_code', r);
  await setSetting({ enabled: false });
  r = await rpc(U.c5, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: programa apagado (disabled)', r.reason === 'disabled', r);
  await setSetting({ enabled: true });
  const bea = (await su(`select id from public.partners where slug = 'bea'`)).rows[0].id;
  await rpc(U.admin, 'partner_admin_set_status', [bea, 'blocked']);
  r = await rpc(U.c5, 'partner_claim_referral', ['bea']);
  check('atribución: comercial bloqueado responde unknown_code', r.reason === 'unknown_code', r);
  await rpc(U.admin, 'partner_admin_set_status', [bea, 'active']);
  r = await rpc(U.c6, 'partner_claim_referral', ['bea']);
  check('atribución: Clara queda con Bea', r.ok === true, r);
  r = await rpc(U.c4, 'partner_claim_referral', ['ana-lopez']);
  check('atribución: cliente sin nombre queda con Ana', r.ok === true, r);
}

// ---------- comisiones ----------
const ORD = {};
{
  markWarnings();
  // A: primer servicio de Carla, 100 € estimado, tarjeta, conductor normal, con propina
  ORD.A = await newOrder(U.c1, { estimated: 100, tip: 10 });
  await setStatus(ORD.A, 'delivered');
  let c = await commissionOf(ORD.A);
  check('comisión: primer servicio = first al 5 %', c && c.kind === 'first' && num(c.rate_pct) === 5 && num(c.amount) === 5, c);
  check('comisión: la propina no cuenta (base 100)', c && num(c.base_amount) === 100, c?.base_amount);
  check('comisión: nace pendiente y sin avisos', c && c.status === 'pending' && c.flags.length === 0, c);
  const days = (await su(`select extract(epoch from (available_at - now())) / 86400 as d from public.partner_commissions where request_id = $1`, [ORD.A])).rows[0].d;
  check('comisión: disponible a los 15 días (hora del servidor)', num(days) > 14.99 && num(days) <= 15.0001, days);
  check('comisión: guarda conductor y forma de pago', c && c.driver_id === U.drv && c.payment_method === 'card', c);

  // B: segundo servicio con penalización pendiente cobrada en él
  ORD.B = await newOrder(U.c1, {
    estimated: 50, final: 60,
    breakdown: [{ key: 'base', label: 'Porte', amount: 55 }, { key: 'pending_cancellation', label: 'Penalización', amount: 5 }],
  });
  await setStatus(ORD.B, 'delivered');
  c = await commissionOf(ORD.B);
  check('comisión: siguiente servicio = repeat al 2 %', c && c.kind === 'repeat' && num(c.rate_pct) === 2, c);
  check('comisión: base = precio final − penalización (60 − 5 = 55)', c && num(c.base_amount) === 55 && num(c.amount) === 1.1, c);

  // Sin línea de penalización: base = final_price
  ORD.B2 = await newOrder(U.c1, { estimated: 40, final: 45 });
  await setStatus(ORD.B2, 'delivered');
  c = await commissionOf(ORD.B2);
  check('comisión: sin penalización, base = final_price (45)', c && num(c.base_amount) === 45 && num(c.amount) === 0.9, c);

  // Penalización mayor que el precio: base 0 → no hay comisión
  ORD.Z = await newOrder(U.c1, { estimated: 3, breakdown: [{ key: 'pending_cancellation', amount: 5 }] });
  await setStatus(ORD.Z, 'delivered');
  c = await commissionOf(ORD.Z);
  check('comisión: base negativa se queda en 0 y no genera comisión', c === undefined, c);

  // D: Ana conduce el servicio de su propia clienta, con tarjeta
  ORD.D = await newOrder(U.c1, { estimated: 100, driver: U.p1, method: 'card' });
  await setStatus(ORD.D, 'delivered');
  c = await commissionOf(ORD.D);
  check('antifraude: mismo conductor con tarjeta = marcada same_driver pero pendiente',
    c && c.status === 'pending' && c.flags.includes('same_driver') && !c.flags.includes('cash'), c);

  // E: Ana conduce y cobra en efectivo
  ORD.E = await newOrder(U.c1, { estimated: 100, driver: U.p1, method: 'cash' });
  await setStatus(ORD.E, 'delivered');
  c = await commissionOf(ORD.E);
  check('antifraude: mismo conductor en efectivo = retenida (held)',
    c && c.status === 'held' && c.flags.includes('same_driver') && c.flags.includes('cash'), c);

  // Con hold_same_driver_cash = false, solo se marca
  await setSetting({ hold_same_driver_cash: false });
  ORD.E2 = await newOrder(U.c1, { estimated: 100, driver: U.p1, method: 'cash' });
  await setStatus(ORD.E2, 'delivered');
  c = await commissionOf(ORD.E2);
  check('antifraude: con hold_same_driver_cash=false queda pendiente y marcada', c && c.status === 'pending' && c.flags.includes('same_driver'), c);
  await setSetting({ hold_same_driver_cash: true });

  // Efectivo con conductor normal: cuenta igual
  ORD.CASH = await newOrder(U.c1, { estimated: 50, method: 'cash' });
  await setStatus(ORD.CASH, 'delivered');
  c = await commissionOf(ORD.CASH);
  check('efectivo con otro conductor: comisión normal pendiente', c && c.status === 'pending' && c.flags.length === 0 && c.payment_method === 'cash', c);

  check('ninguna advertencia del trigger en los casos normales', newWarnings().length === 0, newWarnings().map((n) => n.message));

  // Des-entregar y re-entregar A
  await setStatus(ORD.A, 'in_transit');
  c = await commissionOf(ORD.A);
  check('des-entregar: comisión pendiente pasa a reversed', c && c.status === 'reversed', c);
  await setStatus(ORD.A, 'delivered');
  c = await commissionOf(ORD.A);
  check('re-entregar: la comisión anulada revive pendiente', c && c.status === 'pending', c);
  check('re-entregar: se recalcula como repeat (Carla ya tiene otras vivas)', c && c.kind === 'repeat' && num(c.amount) === 2, c);
  const n = (await su(`select count(*)::int as n from public.partner_commissions where request_id = $1`, [ORD.A])).rows[0].n;
  check('re-entregar: sigue habiendo UNA comisión por pedido', n === 1, n);

  // Des-entregar una retenida
  await setStatus(ORD.E2, 'cancelled');
  c = await commissionOf(ORD.E2);
  check('des-entregar: también anula una pendiente marcada', c.status === 'reversed', c);

  // Repetir 'delivered' -> 'delivered' no hace nada
  await su(`update public.transport_requests set status = 'delivered' where id = $1`, [ORD.B]);
  c = await commissionOf(ORD.B);
  check('delivered → delivered no recalcula', c && num(c.amount) === 1.1 && c.status === 'pending', c);

  // Cliente sin comercial
  const o = await newOrder(U.c2);
  await setStatus(o, 'delivered');
  check('cliente sin comercial: no hay comisión', (await commissionOf(o)) === undefined);

  // Comercial bloqueado: no genera
  const bea = (await su(`select id from public.partners where slug = 'bea'`)).rows[0].id;
  await rpc(U.admin, 'partner_admin_set_status', [bea, 'blocked']);
  const ob = await newOrder(U.c6);
  await setStatus(ob, 'delivered');
  check('comercial bloqueado: no hay comisión', (await commissionOf(ob)) === undefined);
  await rpc(U.admin, 'partner_admin_set_status', [bea, 'active']);

  // Programa apagado: no genera
  await setSetting({ enabled: false });
  const od = await newOrder(U.c6);
  await setStatus(od, 'delivered');
  check('programa apagado: no hay comisión', (await commissionOf(od)) === undefined);
  await setSetting({ enabled: true });

  // Fallo dentro del trigger: un ajuste roto no impide la entrega
  markWarnings();
  await setSetting({ first_pct: 'abc' });
  const of = await newOrder(U.c6);
  const err = await errorOf(setStatus(of, 'delivered'));
  const st = (await su(`select status from public.transport_requests where id = $1`, [of])).rows[0].status;
  check('fallo del trigger: la entrega se guarda igual', err === null && st === 'delivered', { err, st });
  check('fallo del trigger: no se crea comisión', (await commissionOf(of)) === undefined);
  check('fallo del trigger: deja un WARNING', newWarnings().some((w) => /zz_partner_commission/.test(w.message)), newWarnings().map((w) => w.message));
  await setSetting({ first_pct: 5 });

  // Desglose roto (importe no numérico): tampoco bloquea
  markWarnings();
  const og = await newOrder(U.c6, { breakdown: [{ key: 'pending_cancellation', amount: 'mucho' }] });
  const err2 = await errorOf(setStatus(og, 'delivered'));
  check('fallo del trigger por desglose roto: no bloquea la entrega', err2 === null && (await commissionOf(og)) === undefined, err2);
  check('fallo del trigger por desglose roto: deja un WARNING', newWarnings().length === 1, newWarnings().map((w) => w.message));

  // El conductor marca entregado desde la app (rol authenticated, no superusuario)
  markWarnings();
  ORD.H = await newOrder(U.c6, { estimated: 80 });
  await as(U.drv, `update public.transport_requests set status = 'delivered' where id = $1`, [ORD.H]);
  c = await commissionOf(ORD.H);
  // Las anteriores de Clara no generaron comisión (bloqueo, apagado, fallos): ésta es su first
  check('entrega hecha por el conductor (authenticated): genera la comisión first de Clara', c && c.kind === 'first' && num(c.amount) === 4, c);
  check('sin advertencias al entregar como authenticated', newWarnings().length === 0, newWarnings().map((w) => w.message));
}

// ---------- RLS ----------
{
  let r = await as(U.p1, `select slug from public.partners`);
  check('RLS: Ana solo ve su fila de partners', r.rows.length === 1 && r.rows[0].slug === 'ana-lopez', r.rows);
  r = await as(U.p1, `select * from public.partner_commissions`);
  check('RLS: Ana no lee comisiones directamente', r.rows.length === 0, r.rows.length);
  r = await as(U.p1, `select * from public.partner_referrals`);
  check('RLS: Ana no lee la cartera directamente', r.rows.length === 0, r.rows.length);
  r = await as(U.c1, `select * from public.partners`);
  check('RLS: un cliente no ve ningún comercial', r.rows.length === 0, r.rows.length);
  let e = await errorOf(as(U.p1, `insert into public.partner_commissions (partner_id, kind, base_amount, rate_pct, amount, available_at) select id, 'first', 1, 1, 1, now() from public.partners`));
  check('RLS: Ana no puede insertar comisiones', e !== null && /permission denied/i.test(e), e);
  e = await errorOf(as(U.p1, `update public.partners set status = 'active', slug = 'x-y-z'`));
  check('RLS: Ana no puede actualizar su fila', e !== null && /permission denied/i.test(e), e);
  e = await errorOf(as(U.p1, `delete from public.partner_payouts`));
  check('RLS: Ana no puede borrar solicitudes', e !== null && /permission denied/i.test(e), e);
  r = await as(U.admin, `select count(*)::int as n from public.partner_commissions`);
  check('RLS: el staff lee todas las comisiones', r.rows[0].n > 5, r.rows[0]);
  r = await as(U.admin, `select count(*)::int as n from public.partners`);
  check('RLS: el staff lee todos los comerciales', r.rows[0].n === 2, r.rows[0]);
}

// ---------- panel, cartera y lista ----------
{
  const d = await rpc(U.p1, 'partner_dashboard');
  check('panel: responde ok con su slug', d.ok === true && d.partner.slug === 'ana-lopez', d);
  check('panel: 2 clientes (Carla y la cliente sin nombre)', d.clients === 2, d.clients);
  check('panel: serie de 6 meses', Array.isArray(d.monthly) && d.monthly.length === 6, d.monthly);
  const lastMonth = d.monthly[5];
  check('panel: el mes actual suma lo generado y los meses vacíos van a 0',
    Math.abs(num(lastMonth.amount) - 9) < 0.001 && lastMonth.services === 6 &&
    d.monthly.slice(0, 5).every((m) => num(m.amount) === 0), d.monthly);
  check('panel: nada disponible todavía (todo en espera de 15 días)', num(d.totals.available) === 0, d.totals);
  check('panel: retenido = 2 € (servicio en efectivo conducido por Ana)', num(d.totals.held) === 2, d.totals);
  check('panel: IBAN enmascarado (solo últimos 4)', d.payout_data.present === true && d.payout_data.iban_last4 === '1332' && !JSON.stringify(d).includes('ES9121'), d.payout_data);
  check('panel: ajustes del programa', d.settings.first_pct === 5 && d.settings.min_payout === 20 && d.settings.hold_days === 15, d.settings);
  check('panel: no puede pedir cobro aún', d.can_request === false, d.can_request);
  check('panel: al comercial no se le enseña lo anulado', !('reversed' in d.totals), d.totals);
  const generated = num(d.totals.generated);
  // A 2 (revivida como repeat) + B 1.1 + B2 0.9 + D 2 + E 2 + CASH 1 = 9 (E2 anulada)
  check('panel: total generado sin contar lo anulado (9 €)', Math.abs(generated - 9) < 0.001, d.totals);

  const cl = await rpc(U.p1, 'partner_clients');
  check('cartera: 2 filas', cl.length === 2, cl);
  const carla = cl.find((x) => x.first_name === 'Carla');
  check('cartera: solo nombre de pila', !!carla && !JSON.stringify(cl).includes('Gómez'), cl);
  check('cartera: cliente sin nombre sale como "Cliente"', cl.some((x) => x.first_name === 'Cliente'), cl);
  check('cartera: sin ids, emails ni teléfonos', !JSON.stringify(cl).includes(U.c1) && !JSON.stringify(cl).includes('@'), cl);
  check('cartera: servicios entregados de Carla', carla && carla.services === 7, carla);
  check('cartera: comisión viva de Carla = 9 €', carla && Math.abs(num(carla.commission) - 9) < 0.001, carla);

  const nop = await rpc(U.c1, 'partner_dashboard');
  check('panel: quien no es comercial (not_partner)', nop.ok === false && nop.reason === 'not_partner', nop);
  const ncl = await rpc(U.c1, 'partner_clients');
  check('cartera: quien no es comercial recibe lista vacía', Array.isArray(ncl) && ncl.length === 0, ncl);

  // Periodo de espera: A y B pasan a disponibles
  await su(`update public.partner_commissions set available_at = now() - interval '1 minute' where request_id = any($1::uuid[])`, [[ORD.A, ORD.B]]);
  const list = await rpc(U.p1, 'partner_commission_list', [50]);
  const la = list.filter((x) => x.status === 'available');
  check('lista: 2 comisiones aparecen como available (calculado)', la.length === 2, list.map((x) => x.status));
  check('lista: sin request_id ni ids de usuario', !JSON.stringify(list).includes(ORD.A) && !JSON.stringify(list).includes(U.c1), list[0]);
  check('lista: nombre de pila del cliente', list.every((x) => x.client_first_name === 'Carla'), list.map((x) => x.client_first_name));
  check('lista: respeta el límite', (await rpc(U.p1, 'partner_commission_list', [2])).length === 2);
  const stored = (await su(`select count(*)::int as n from public.partner_commissions where status = 'available'`)).rows[0].n;
  check('"available" no se guarda nunca en la tabla', stored === 0, stored);
  const d2 = await rpc(U.p1, 'partner_dashboard');
  check('panel: disponible = 3,10 € tras la espera', Math.abs(num(d2.totals.available) - 3.1) < 0.001, d2.totals);
}

// ---------- cobros ----------
let payout1;
{
  let r = await rpc(U.p2, 'partner_request_payout');
  check('cobro: sin IBAN (no_payout_data)', r.reason === 'no_payout_data', r);
  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: por debajo del mínimo (below_minimum)', r.reason === 'below_minimum' && Math.abs(num(r.available) - 3.1) < 0.001, r);
  r = await rpc(U.c1, 'partner_request_payout');
  check('cobro: quien no es comercial (not_partner)', r.reason === 'not_partner', r);

  // F: servicio grande → 20 € (repeat 2 % de 1000)
  ORD.F = await newOrder(U.c1, { estimated: 1000 });
  await setStatus(ORD.F, 'delivered');
  // G: recién entregado, todavía en espera
  ORD.G = await newOrder(U.c1, { estimated: 100 });
  await setStatus(ORD.G, 'delivered');
  await su(`update public.partner_commissions set available_at = now() - interval '1 minute' where request_id = $1`, [ORD.F]);

  // Comercial bloqueado no puede pedir
  const ana = (await su(`select id from public.partners where slug = 'ana-lopez'`)).rows[0].id;
  await rpc(U.admin, 'partner_admin_set_status', [ana, 'blocked']);
  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: comercial bloqueado (inactive)', r.reason === 'inactive', r);
  await rpc(U.admin, 'partner_admin_set_status', [ana, 'active']);

  const d = await rpc(U.p1, 'partner_dashboard');
  check('panel: ya puede pedir cobro (can_request)', d.can_request === true, d);

  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: solicitud correcta por 23,10 €', r.ok === true && Math.abs(num(r.amount) - 23.1) < 0.001 && r.commissions === 3, r);
  payout1 = r.payout_id;
  const moved = (await su(`select request_id, status, payout_id from public.partner_commissions where payout_id = $1`, [payout1])).rows;
  check('cobro: exactamente A, B y F pasan a requested',
    moved.length === 3 && moved.every((m) => m.status === 'requested') &&
    [ORD.A, ORD.B, ORD.F].every((id) => moved.some((m) => m.request_id === id)), moved);
  const g = await commissionOf(ORD.G);
  const e = await commissionOf(ORD.E);
  check('cobro: lo que está en espera o retenido no entra', g.status === 'pending' && g.payout_id === null && e.status === 'held', { g: g.status, e: e.status });
  const po = (await su(`select * from public.partner_payouts where id = $1`, [payout1])).rows[0];
  check('cobro: guarda copia de titular e IBAN', po.holder === 'Ana López' && po.iban === 'ES9121000418450200051332', po);

  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: segunda solicitud con una abierta (pending_request)', r.reason === 'pending_request', r);

  const dup = await errorOf(su(`insert into public.partner_payouts (partner_id, amount) values ($1, 1)`, [ana]));
  check('cobro: el índice único impide una segunda solicitud abierta', dup !== null && /partner_payouts_one_requested_idx|duplicate key/i.test(dup), dup);

  const own = await as(U.p1, `select id from public.partner_payouts`);
  check('RLS: Ana ve su solicitud de cobro', own.rows.length === 1, own.rows);
  const other = await as(U.p2, `select id from public.partner_payouts`);
  check('RLS: Bea no ve la solicitud de Ana', other.rows.length === 0, other.rows);
}

// ---------- admin ----------
{
  const ana = (await su(`select id from public.partners where slug = 'ana-lopez'`)).rows[0].id;
  const adminFns = [
    ['partner_admin_list', []],
    ['partner_admin_payouts', [null]],
    ['partner_admin_resolve_payout', [payout1, 'paid', null]],
    ['partner_admin_set_status', [ana, 'blocked']],
    ['partner_admin_release_commission', ['00000000-0000-0000-0000-000000000000', 'release']],
    ['partner_admin_commissions', [ana]],
  ];
  for (const [fn, args] of adminFns) {
    const e = await errorOf(rpc(U.p1, fn, args));
    check(`admin: un no-admin no puede usar ${fn}`, e !== null && /Solo el administrador/.test(e), e);
  }
  const still = (await su(`select status from public.partner_payouts where id = $1`, [payout1])).rows[0].status;
  check('admin: el intento del no-admin no cambió nada', still === 'requested', still);

  const lst = await rpc(U.admin, 'partner_admin_list');
  const la = lst.find((x) => x.slug === 'ana-lopez');
  check('admin: lista de comerciales con email y avisos', lst.length === 2 && la.email === 'ana@x.test' && la.flags.same_driver >= 2 && la.flags.held === 1, la);

  let pays = await rpc(U.admin, 'partner_admin_payouts', [null]);
  check('admin: solicitudes con IBAN completo para pagar', pays.length === 1 && pays[0].iban === 'ES9121000418450200051332', pays);
  check('admin: proporción en efectivo y nº same_driver de la solicitud', num(pays[0].cash_share_pct) === 0 && pays[0].same_driver === 0 && pays[0].commissions === 3, pays[0]);
  pays = await rpc(U.admin, 'partner_admin_payouts', ['paid']);
  check('admin: filtro por estado', pays.length === 0, pays);

  // Mientras está solicitada, el pedido B deja de estar entregado
  await setStatus(ORD.B, 'in_transit');
  let cb = await commissionOf(ORD.B);
  check('des-entregar con la comisión solicitada: se deja y se marca order_undelivered', cb.status === 'requested' && cb.flags.includes('order_undelivered'), cb);

  // Rechazo
  let r = await rpc(U.admin, 'partner_admin_resolve_payout', [payout1, 'rejected', 'IBAN no coincide']);
  check('admin: rechazar solicitud', r.ok === true, r);
  const po = (await su(`select * from public.partner_payouts where id = $1`, [payout1])).rows[0];
  check('admin: solicitud rechazada con nota, fecha y quién', po.status === 'rejected' && po.note === 'IBAN no coincide' && po.resolved_by === U.admin && po.resolved_at, po);
  const back = (await su(`select request_id, status, payout_id from public.partner_commissions where request_id = any($1::uuid[])`, [[ORD.A, ORD.F]])).rows;
  check('admin: al rechazar, las comisiones vuelven a pendiente sin payout_id', back.every((b) => b.status === 'pending' && b.payout_id === null), back);
  cb = await commissionOf(ORD.B);
  check('admin: al rechazar, la de un pedido ya no entregado se anula', cb.status === 'reversed' && cb.payout_id === null, cb);
  r = await rpc(U.admin, 'partner_admin_resolve_payout', [payout1, 'paid', null]);
  check('admin: no se puede resolver dos veces (not_requested)', r.reason === 'not_requested', r);

  // Rechazada no cuenta para el plazo: puede volver a pedir ya
  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: tras un rechazo puede volver a pedir enseguida', r.ok === true && Math.abs(num(r.amount) - 22) < 0.001, r);
  const payout2 = r.payout_id;

  r = await rpc(U.admin, 'partner_admin_resolve_payout', [payout2, 'paid', 'Transferencia 15/11']);
  check('admin: marcar pagada', r.ok === true, r);
  const paid = (await su(`select status from public.partner_commissions where payout_id = $1`, [payout2])).rows;
  check('admin: al pagar, sus comisiones quedan paid', paid.length === 2 && paid.every((p) => p.status === 'paid'), paid);

  // Plazo entre solicitudes
  await su(`update public.partner_commissions set available_at = now() - interval '1 minute' where request_id = $1`, [ORD.G]);
  await su(`update public.partner_commissions set available_at = now() - interval '1 minute', status = 'pending' where request_id = $1`, [ORD.D]);
  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: segunda solicitud dentro de 30 días (too_soon)', r.reason === 'too_soon' && r.next_request_at, r);
  await su(`update public.partner_payouts set requested_at = now() - interval '31 days' where id = $1`, [payout2]);
  r = await rpc(U.p1, 'partner_request_payout');
  check('cobro: pasados 30 días el plazo se cumple (y vuelve a mirar el mínimo)', r.reason === 'below_minimum', r);

  // Des-entregar un pedido ya pagado: se deja y se marca
  await setStatus(ORD.F, 'cancelled');
  const cf = await commissionOf(ORD.F);
  check('des-entregar con la comisión pagada: sigue paid y marcada', cf.status === 'paid' && cf.flags.includes('order_undelivered'), cf);
  // Re-entregar un pedido con comisión pagada: no se toca
  await setStatus(ORD.F, 'delivered');
  const cf2 = await commissionOf(ORD.F);
  check('re-entregar con la comisión pagada: no se recalcula', cf2.status === 'paid' && num(cf2.amount) === 20, cf2);

  // Liberar / anular comisiones
  const ce = await commissionOf(ORD.E);
  r = await rpc(U.admin, 'partner_admin_release_commission', [ce.id, 'release']);
  check('admin: liberar una retenida la deja pendiente', r.ok === true && (await commissionOf(ORD.E)).status === 'pending', r);
  r = await rpc(U.admin, 'partner_admin_release_commission', [ce.id, 'release']);
  check('admin: liberar una que no está retenida (bad_status)', r.reason === 'bad_status', r);
  r = await rpc(U.admin, 'partner_admin_release_commission', [ce.id, 'reverse']);
  check('admin: anular una pendiente', r.ok === true && (await commissionOf(ORD.E)).status === 'reversed', r);
  r = await rpc(U.admin, 'partner_admin_release_commission', [cf2.id, 'reverse']);
  check('admin: no se anula una pagada (bad_status)', r.reason === 'bad_status', r);
  r = await rpc(U.admin, 'partner_admin_release_commission', [ce.id, 'otra']);
  check('admin: acción desconocida (bad_action)', r.reason === 'bad_action', r);
  r = await rpc(U.admin, 'partner_admin_set_status', [ana, 'vacaciones']);
  check('admin: estado desconocido (bad_status)', r.reason === 'bad_status', r);

  const all = await rpc(U.admin, 'partner_admin_commissions', [ana]);
  check('admin: detalle de comisiones con avisos y pedido', all.length > 5 && all.some((x) => x.flags.includes('order_undelivered')) && all.every((x) => x.slug === 'ana-lopez'), all.length);
  const everything = await rpc(U.admin, 'partner_admin_commissions', [null]);
  check('admin: detalle de todas las comisiones si no se indica comercial', everything.length > all.length, everything.length);
}

// ---------- borrado de pedidos y de cuentas ----------
{
  // El admin borra un pedido con comisión pendiente
  const cg = await commissionOf(ORD.G);
  await su(`delete from public.transport_requests where id = $1`, [ORD.G]);
  const after = (await su(`select status, request_id from public.partner_commissions where id = $1`, [cg.id])).rows[0];
  check('borrar pedido: su comisión pendiente se anula y se conserva sin pedido', after.status === 'reversed' && after.request_id === null, after);
  // Borra un pedido con comisión pagada
  const cf = await commissionOf(ORD.F);
  await su(`delete from public.transport_requests where id = $1`, [ORD.F]);
  const afterF = (await su(`select status, flags from public.partner_commissions where id = $1`, [cf.id])).rows[0];
  check('borrar pedido: la pagada se conserva y se marca order_deleted', afterF.status === 'paid' && afterF.flags.includes('order_deleted'), afterF);

  // Se borra la cuenta de la clienta Carla
  const before = (await su(`select count(*)::int as n from public.partner_commissions where client_user_id = $1`, [U.c1])).rows[0].n;
  await su(`delete from auth.users where id = $1`, [U.c1]);
  const ref = (await su(`select count(*)::int as n from public.partner_referrals where client_user_id = $1`, [U.c1])).rows[0].n;
  const orphan = (await su(`select count(*)::int as n from public.partner_commissions where client_user_id is null`)).rows[0].n;
  check('borrar cliente: sale de la cartera (cascade)', ref === 0, ref);
  check('borrar cliente: sus comisiones se conservan sin cliente', before > 0 && orphan >= before, { before, orphan });
  const cl = await rpc(U.p1, 'partner_clients');
  check('borrar cliente: la cartera de Ana ya no lo muestra', cl.length === 1, cl);
  const list = await rpc(U.p1, 'partner_commission_list');
  check('borrar cliente: sus comisiones salen como "Cliente"', list.some((x) => x.client_first_name === 'Cliente'), list.map((x) => x.client_first_name));

  // Se borra el conductor normal (aparece en driver_id de comisiones)
  const e1 = await errorOf(su(`delete from auth.users where id = $1`, [U.drv]));
  check('borrar conductor: no lo impide ninguna clave de comisiones', e1 === null, e1);

  // Se borra el admin que resolvió cobros
  const e2 = await errorOf(su(`delete from auth.users where id = $1`, [U.admin]));
  const rb = (await su(`select count(*)::int as n from public.partner_payouts where resolved_by is not null`)).rows[0].n;
  check('borrar admin: no lo impide y resolved_by queda vacío', e2 === null && rb === 0, { e2, rb });
  await addUser(U.admin, 'admin2@x.test', 'Admin Dos', 'admin');

  // Se borra la comercial Bea
  const bea = (await su(`select id from public.partners where slug = 'bea'`)).rows[0].id;
  const e3 = await errorOf(su(`delete from auth.users where id = $1`, [U.p2]));
  const pb = (await su(`select user_id, status from public.partners where id = $1`, [bea])).rows[0];
  check('borrar comercial: el comercial se conserva sin usuario', e3 === null && pb && pb.user_id === null, { e3, pb });
  const pub = await rpc(null, 'partner_public', ['bea']);
  check('borrar comercial: su enlace público sale inactivo', pub.active === false, pub);
  const cr = await rpc(U.c7, 'partner_claim_referral', ['bea']);
  check('borrar comercial: su enlace ya no atribuye (unknown_code)', cr.reason === 'unknown_code', cr);
  const ss = await rpc(U.admin, 'partner_admin_set_status', [bea, 'active']);
  check('borrar comercial: el admin no puede reactivarlo sin usuario (no_user)', ss.reason === 'no_user', ss);
  // Clara (cliente de Bea) entrega otro servicio: no genera comisión
  const oc = await newOrder(U.c6);
  await setStatus(oc, 'delivered');
  check('borrar comercial: sus clientes ya no generan comisión', (await commissionOf(oc)) === undefined);
  const lst = await rpc(U.admin, 'partner_admin_list');
  check('borrar comercial: la lista del admin lo muestra sin usuario', lst.some((x) => x.slug === 'bea' && x.has_user === false && x.email === null), lst.map((x) => [x.slug, x.has_user]));
}

// ---------- solicitud con efectivo y mismo conductor: lo que ve el admin ----------
{
  // Quedan vivas de Ana: D (2 €, tarjeta, conducida por Ana) y CASH (1 €, efectivo).
  await setSetting({ min_payout: 1 });
  await su(`update public.partner_commissions set available_at = now() - interval '1 minute' where request_id = $1`, [ORD.CASH]);
  const r = await rpc(U.p1, 'partner_request_payout');
  check('cobro con efectivo y mismo conductor: solicitud de 3 €', r.ok === true && Math.abs(num(r.amount) - 3) < 0.001 && r.commissions === 2, r);
  const pays = await rpc(U.admin, 'partner_admin_payouts', ['requested']);
  check('admin: la solicitud muestra 33,3 % en efectivo y 1 same_driver',
    pays.length === 1 && num(pays[0].cash_share_pct) === 33.3 && num(pays[0].cash_amount) === 1 && pays[0].same_driver === 1, pays[0]);
  await setSetting({ min_payout: 20 });
}

// ---------- permisos de todas las funciones nuevas (catálogo) ----------
{
  const fns = (await su(`
    select p.proname, p.oid::regprocedure::text as sig, p.prosecdef,
           coalesce(array_to_string(p.proconfig, ','), '') as cfg,
           has_function_privilege('anon', p.oid, 'execute') as anon_x,
           has_function_privilege('authenticated', p.oid, 'execute') as auth_x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and (p.proname like 'partner%' or p.proname like 'zz_partner%')`)).rows;
  check('catálogo: 19 funciones nuevas', fns.length === 19, fns.map((f) => f.proname));
  const internal = ['partner_program_settings', 'partner_first_name', 'partner_totals', 'zz_partner_commission', 'zz_partner_commission_on_delete'];
  const badAnon = fns.filter((f) => f.anon_x !== (f.proname === 'partner_public'));
  check('catálogo: anon solo puede ejecutar partner_public', badAnon.length === 0, badAnon.map((f) => f.sig));
  const badAuth = fns.filter((f) => f.auth_x === internal.includes(f.proname));
  check('catálogo: authenticated ejecuta las RPC y ninguna auxiliar ni de trigger', badAuth.length === 0, badAuth.map((f) => f.sig));
  const badDef = fns.filter((f) => !['partner_program_settings', 'partner_first_name'].includes(f.proname) && !f.prosecdef);
  check('catálogo: RPC y triggers son security definer', badDef.length === 0, badDef.map((f) => f.sig));
  const badPath = fns.filter((f) => !/search_path=public/.test(f.cfg));
  check('catálogo: todas fijan search_path = public', badPath.length === 0, badPath.map((f) => [f.sig, f.cfg]));
}

// ---------- advertencias en toda la prueba ----------
check('en toda la prueba solo hay los 2 WARNING provocados a propósito', warnings().length === 2, warnings().map((w) => w.message));

// ---------- aplicar la migración otra vez con datos ----------
{
  await setSetting({ min_payout: 25 });
  const snap = async () => (await su(`
    select (select count(*) from public.partners)::int as p,
           (select count(*) from public.partner_referrals)::int as r,
           (select count(*) from public.partner_commissions)::int as c,
           (select count(*) from public.partner_payouts)::int as y,
           (select coalesce(sum(amount), 0) from public.partner_commissions)::text as s,
           (select string_agg(status, ',' order by id) from public.partner_commissions) as st`)).rows[0];
  const before = await snap();
  const e = await errorOf(suExec(migrationSql));
  const after = await snap();
  check('reaplicar la migración con datos: sin errores', e === null, e);
  check('reaplicar la migración: datos intactos', JSON.stringify(before) === JSON.stringify(after), { before, after });
  const s = (await su(`select value from public.app_settings where key = 'partner_program'`)).rows[0].value;
  check('reaplicar la migración: no pisa los ajustes editados', s.min_payout === 25, s);
  const trg = (await su(`select count(*)::int as n from pg_trigger where tgname like 'zz_partner_commission%'`)).rows[0].n;
  check('reaplicar la migración: los triggers no se duplican', trg === 2, trg);
  // Tras reaplicar, los permisos siguen cerrados
  const e2 = await errorOf(as(null, `select * from public.partners`));
  check('reaplicar la migración: anónimo sigue sin leer partners', e2 !== null, e2);
}

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
