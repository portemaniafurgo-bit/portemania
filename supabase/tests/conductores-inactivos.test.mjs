// ============================================================
// Prueba de la migración 0035_conductores_inactivos.sql con PGlite (Postgres
// en WebAssembly, en memoria). Esquema mínimo + notify_push y pg_cron FALSOS
// (apuntan las llamadas), y la 0035 REAL sin tocarla. Comprueba:
//   - se aplica dos veces y programa el job horario;
//   - 24 h sin actividad → se pregunta UNA vez (marca + push driver_idle_check);
//   - cuenta como actividad: la app nueva (touch), la posición, el token push
//     (apps viejas al arrancar) y aceptar/cambiar de fase;
//   - 2 h después sin actividad → no disponible + push driver_idle_off;
//   - si responde (abre la app) no se le apaga y la marca se borra;
//   - no toca a quien tiene un servicio en marcha, ni a no verificados;
//   - de madrugada no hace nada;
//   - touch_driver_activity: solo su perfil (por email), y anon no puede;
//   - siembra al aplicar: los perfiles que ya existían arrancan con
//     last_active_at = ahora y la primera pasada no les pregunta;
//   - interruptor: ponerse «disponible» (cualquier versión de app/web) cuenta
//     como actividad y borra la pregunta; un usuario no puede escribir a mano
//     last_active_at / idle_asked_at / idle_off_at;
//   - cuentan como actividad los mensajes de chat, los descartes y las
//     contraofertas (lo que escriben las apps viejas con la app abierta).
//
// Cómo ejecutarlo:
//   PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/conductores-inactivos.test.mjs
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(here, '..', 'migrations', '0035_conductores_inactivos.sql');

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

// Datos de prueba ficticios.
const U = {
  a: '00000000-0000-0000-0000-00000000000a', // inactivo (app nueva)
  b: '00000000-0000-0000-0000-00000000000b', // activo por token push (app vieja)
  c: '00000000-0000-0000-0000-00000000000c', // activo por posición
  d: '00000000-0000-0000-0000-00000000000d', // con servicio en marcha
  e: '00000000-0000-0000-0000-00000000000e', // no verificado
  f: '00000000-0000-0000-0000-00000000000f', // activo por aceptar pedido
  g: '00000000-0000-0000-0000-000000000001', // activo por mensaje de chat
  h: '00000000-0000-0000-0000-000000000002', // activo por descartar una oferta
  i: '00000000-0000-0000-0000-000000000003', // activo por contraoferta
  s: '00000000-0000-0000-0000-000000000005', // perfil que ya existía al aplicar
  admin: '00000000-0000-0000-0000-0000000000a1',
};

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;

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
    updated_date timestamptz not null default now(),
    created_by_id uuid,
    email text,
    status text not null default 'pending_verification',
    is_available boolean not null default true,
    location_updated_at timestamptz
  );
  create table public.push_tokens (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null,
    token text not null unique,
    updated_date timestamptz not null default now()
  );
  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    driver_id uuid,
    status text not null default 'pending',
    accepted_at timestamptz,
    phase_changed_at timestamptz,
    delivery_time timestamptz
  );
  create table public.chat_messages (
    id uuid primary key default gen_random_uuid(),
    created_date timestamptz not null default now(),
    request_id uuid,
    sender_id uuid,
    message text not null default ''
  );
  create table public.driver_dismissals (
    driver_id uuid not null,
    request_id uuid not null,
    created_date timestamptz not null default now(),
    primary key (driver_id, request_id)
  );
  create table public.price_offers (
    id uuid primary key default gen_random_uuid(),
    request_id uuid,
    driver_id uuid not null,
    amount numeric not null default 10,
    created_date timestamptz not null default now(),
    updated_date timestamptz not null default now()
  );
  -- Como en producción: la app escribe su perfil como authenticated (aquí sin
  -- RLS; lo que se prueba es el trigger).
  grant select, update on public.driver_profiles to authenticated;

  create table public.push_calls (id serial primary key, mode text not null, order_id uuid);
  create function public.notify_push(p_mode text, p_order_id uuid default null)
  returns void language plpgsql security definer set search_path = public as $$
  begin
    insert into public.push_calls (mode, order_id) values (p_mode, p_order_id);
  end;
  $$;

  create schema cron;
  create table cron.jobs (name text primary key, schedule text, command text);
  create function cron.schedule(p_name text, p_schedule text, p_command text) returns bigint
  language plpgsql as $$
  begin
    insert into cron.jobs values (p_name, p_schedule, p_command)
    on conflict (name) do update set schedule = excluded.schedule, command = excluded.command;
    return 1;
  end;
  $$;
  create function cron.unschedule(p_name text) returns boolean
  language plpgsql as $$
  begin
    delete from cron.jobs where name = p_name;
    if not found then raise exception 'could not find valid entry for job %', p_name; end if;
    return true;
  end;
  $$;
`);

// «s»: perfil que ya existía antes de aplicar, verificado, disponible y sin
// ninguna actividad desde hace 30 días. Sin siembra, la primera pasada le
// preguntaría (y 2 h después lo apagaría).
await su(`insert into auth.users values ($1, 's@x.test')`, [U.s]);
await su(`insert into public.profiles values ($1, 's@x.test', 'driver')`, [U.s]);
await su(`insert into public.driver_profiles (created_date, email, status, is_available)
          values (now() - interval '30 days', 's@x.test', 'verified', true)`);

const sql = readFileSync(MIG, 'utf8');
await db.exec(sql);
const seed1 = (await su(`select last_active_at, now() - last_active_at < interval '1 minute' as fresh from public.driver_profiles where email = 's@x.test'`)).rows[0];
await db.exec(sql);
check('la migración se aplica dos veces sin error', true);
const seed2 = (await su(`select last_active_at from public.driver_profiles where email = 's@x.test'`)).rows[0];
check('siembra: el perfil que ya existía arranca con last_active_at = ahora', seed1?.fresh === true, seed1);
check('siembra: reaplicar no la mueve', String(seed1?.last_active_at) === String(seed2?.last_active_at), { seed1, seed2 });
const job = (await su(`select schedule, command from cron.jobs where name = 'check-idle-drivers'`)).rows[0];
check('job horario programado', job?.schedule === '20 * * * *' && job.command.includes('check_idle_drivers'), job);

// Hora fija de prueba: hoy a las 12:00 de España. Todo se mide desde T.
const T = (await su(`select ((date_trunc('day', now() at time zone 'Europe/Madrid') + interval '12 hours') at time zone 'Europe/Madrid') as t`)).rows[0].t;
const at = async (offset) => (await su(`select $1::timestamptz + $2::interval as t`, [T, offset])).rows[0].t;
const run = async (offset = '0 hours') => (await su(`select public.check_idle_drivers($1) as r`, [await at(offset)])).rows[0].r;
const prof = async (email) =>
  (await su(`select is_available, idle_asked_at, idle_off_at, last_active_at from public.driver_profiles where email = $1`, [email])).rows[0];
const calls = async () => (await su(`select mode from public.push_calls order by id`)).rows.map(r => r.mode);

const old = await at('-30 days');
for (const [k, email] of Object.entries({ a: 'a@x.test', b: 'b@x.test', c: 'c@x.test', d: 'd@x.test', e: 'e@x.test', f: 'f@x.test', admin: 'admin@x.test' })) {
  await su(`insert into auth.users values ($1, $2)`, [U[k], email]);
  await su(`insert into public.profiles values ($1, $2, $3)`, [U[k], email, k === 'admin' ? 'admin' : 'driver']);
}
for (const [k, email] of Object.entries({ g: 'g@x.test', h: 'h@x.test', i: 'i@x.test' })) {
  await su(`insert into auth.users values ($1, $2)`, [U[k], email]);
  await su(`insert into public.profiles values ($1, $2, 'driver')`, [U[k], email]);
}
for (const k of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']) {
  await su(`insert into public.driver_profiles (created_date, created_by_id, email, status, is_available)
            values ($1, $2, $3, $4, true)`, [old, U.admin, `${k}@x.test`, k === 'e' ? 'pending_verification' : 'verified']);
}
// b: app vieja que se abrió hace 3 h (re-registra su token push).
await su(`insert into public.push_tokens (user_id, token, updated_date) values ($1, 'tok-b', $2)`, [U.b, await at('-3 hours')]);
// a: token viejo (hace 3 días).
await su(`insert into public.push_tokens (user_id, token, updated_date) values ($1, 'tok-a', $2)`, [U.a, await at('-3 days')]);
// c: posición enviada hace 1 h.
await su(`update public.driver_profiles set location_updated_at = $1 where email = 'c@x.test'`, [await at('-1 hour')]);
// d: servicio en marcha (sin otra actividad reciente).
await su(`insert into public.transport_requests (driver_id, status, accepted_at, phase_changed_at) values ($1, 'in_transit', $2, $2)`, [U.d, await at('-2 days')]);
// f: aceptó un pedido hace 5 h.
await su(`insert into public.transport_requests (driver_id, status, accepted_at) values ($1, 'accepted', $2)`, [U.f, await at('-5 hours')]);
// g: escribió en un chat hace 2 h (app vieja abierta).
await su(`insert into public.chat_messages (sender_id, created_date) values ($1, $2)`, [U.g, await at('-2 hours')]);
// h: descartó una oferta hace 4 h.
await su(`insert into public.driver_dismissals (driver_id, request_id, created_date) values ($1, gen_random_uuid(), $2)`, [U.h, await at('-4 hours')]);
// i: hizo una contraoferta hace 6 h.
await su(`insert into public.price_offers (driver_id, created_date, updated_date) values ($1, $2, $2)`, [U.i, await at('-6 hours')]);

// ---------- de madrugada no hace nada ----------
const night = await run('-9 hours'); // 03:00
check('de madrugada no pregunta ni apaga', night?.skipped && !(await prof('a@x.test')).idle_asked_at, night);

// ---------- primera pasada: solo se pregunta a «a» ----------
const r1 = await run();
check('pregunta solo al inactivo verificado sin servicio en marcha', r1.asked === 1 && r1.off === 0, r1);
check('a: marcado (idle_asked_at) y sigue disponible', !!(await prof('a@x.test')).idle_asked_at && (await prof('a@x.test')).is_available);
check('b (app vieja, token re-registrado hace 3 h): no se le pregunta', !(await prof('b@x.test')).idle_asked_at);
check('c (posición hace 1 h): no se le pregunta', !(await prof('c@x.test')).idle_asked_at);
check('d (servicio en marcha): no se le pregunta', !(await prof('d@x.test')).idle_asked_at);
check('e (no verificado): no se le pregunta', !(await prof('e@x.test')).idle_asked_at);
check('f (aceptó un pedido hace 5 h): no se le pregunta', !(await prof('f@x.test')).idle_asked_at);
check('g (mensaje de chat hace 2 h): no se le pregunta', !(await prof('g@x.test')).idle_asked_at);
check('h (descartó una oferta hace 4 h): no se le pregunta', !(await prof('h@x.test')).idle_asked_at);
check('i (contraoferta hace 6 h): no se le pregunta', !(await prof('i@x.test')).idle_asked_at);
check('s (ya existía al aplicar, sembrado): la primera pasada no le pregunta', !(await prof('s@x.test')).idle_asked_at);
check('un push driver_idle_check', JSON.stringify(await calls()) === '["driver_idle_check"]', await calls());

// ---------- una hora después: ni se repite la pregunta ni se apaga ----------
const r2 = await run('1 hour');
check('1 h después: ni repite ni apaga', r2.asked === 0 && r2.off === 0 && (await calls()).length === 1, r2);

// ---------- dos horas después sin actividad: no disponible ----------
const r3 = await run('2 hours');
const a3 = await prof('a@x.test');
check('2 h después sin actividad: no disponible', r3.off === 1 && a3.is_available === false && !!a3.idle_off_at && !a3.idle_asked_at, r3);
check('push driver_idle_off', (await calls()).at(-1) === 'driver_idle_off', await calls());
const r3b = await run('3 hours');
check('ya no disponible: no se le vuelve a preguntar ni a apagar', r3b.asked === 0 && r3b.off === 0, r3b);

// ---------- la app nueva marca actividad (touch) y eso responde a la pregunta ----------
await su(`update public.driver_profiles set is_available = true, idle_asked_at = $1, last_active_at = null where email = 'a@x.test'`, [await at('-1 hour')]);
await as(U.a, `select public.touch_driver_activity()`);
const a4 = await prof('a@x.test');
check('touch: marca last_active_at y borra la pregunta', !!a4.last_active_at && !a4.idle_asked_at, a4);
check('touch: no toca otros perfiles', !(await prof('b@x.test')).last_active_at);
// El admin creó los perfiles (created_by_id = admin): su touch NO debe marcarlos.
await as(U.admin, `select public.touch_driver_activity()`);
check('touch del admin no marca a los conductores que dio de alta', !(await prof('c@x.test')).last_active_at);
const eAnon = await errorOf(as(null, `select public.touch_driver_activity()`));
check('anon no puede llamar a touch', eAnon !== null, eAnon);
const eJob = await errorOf(as(U.a, `select public.check_idle_drivers()`));
check('un usuario no puede lanzar el job', eJob !== null, eJob);
const eAct = await errorOf(as(U.a, `select public.driver_last_activity(d) from public.driver_profiles d limit 1`));
check('un usuario no puede llamar a driver_last_activity', eAct !== null, eAct);

// ---------- responde a tiempo (actividad tras la pregunta): no se apaga ----------
await su(`update public.driver_profiles set is_available = true, idle_asked_at = $1, last_active_at = $2 where email = 'a@x.test'`,
  [await at('-3 hours'), await at('-1 hour')]);
const r5 = await run();
const a5 = await prof('a@x.test');
check('respondió tras la pregunta: sigue disponible y sin marca', r5.off === 0 && a5.is_available === true && !a5.idle_asked_at, { r5, a5 });

// ---------- servicio en marcha con pregunta pendiente: no se apaga ----------
await su(`update public.driver_profiles set idle_asked_at = $1 where email = 'd@x.test'`, [await at('-3 hours')]);
const r6 = await run();
check('con servicio en marcha no se apaga aunque tenga la marca', (await prof('d@x.test')).is_available === true, r6);

// ---------- un usuario no escribe a mano las marcas ----------
const c0 = await prof('c@x.test');
await as(U.c, `update public.driver_profiles
                  set last_active_at = '2099-01-01', idle_asked_at = now(), idle_off_at = now()
                where email = 'c@x.test'`);
const c1 = await prof('c@x.test');
check('un usuario no puede escribir last_active_at / idle_asked_at / idle_off_at',
  String(c1.last_active_at) === String(c0.last_active_at) && !c1.idle_asked_at && !c1.idle_off_at, { c0, c1 });

// ---------- interruptor: ponerse «disponible» es actividad ----------
// «a» fue apagado por inactividad hace 1 h, sin actividad en 3 días; vuelve a
// ponerse disponible desde una app VIEJA (update directo de is_available).
const offAt = await at('-1 hour');
await su(`update public.driver_profiles
             set is_available = false, idle_asked_at = $1, idle_off_at = $1, last_active_at = $2
           where email = 'a@x.test'`, [offAt, await at('-3 days')]);
await as(U.a, `update public.driver_profiles set is_available = true where email = 'a@x.test'`);
const s1 = (await su(`select is_available, idle_asked_at, idle_off_at,
                             now() - last_active_at < interval '1 minute' as fresh
                        from public.driver_profiles where email = 'a@x.test'`)).rows[0];
check('interruptor a «disponible»: last_active_at = ahora y sin pregunta pendiente',
  s1.is_available === true && s1.fresh === true && !s1.idle_asked_at, s1);
check('interruptor a «disponible»: idle_off_at se conserva (histórico)', String(s1.idle_off_at) === String(new Date(offAt)), s1);
await run();
check('tras el interruptor, la siguiente pasada no le pregunta ni le apaga',
  (await prof('a@x.test')).is_available === true && !(await prof('a@x.test')).idle_asked_at);
// Seguir «disponible» (true → true) no es ponerse disponible: no marca nada.
await su(`update public.driver_profiles set last_active_at = $1 where email = 'a@x.test'`, [await at('-2 days')]);
const before = (await prof('a@x.test')).last_active_at;
await as(U.a, `update public.driver_profiles set is_available = true where email = 'a@x.test'`);
check('true → true no cuenta como ponerse disponible', String((await prof('a@x.test')).last_active_at) === String(before));
// El servidor (postgres) sí puede escribir las marcas.
await su(`update public.driver_profiles set idle_asked_at = $1 where email = 'a@x.test'`, [await at('-1 hour')]);
check('el servidor sí puede escribir las marcas', !!(await prof('a@x.test')).idle_asked_at);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
