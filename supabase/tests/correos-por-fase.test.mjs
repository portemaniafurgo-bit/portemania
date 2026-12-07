// ============================================================
// Prueba de la migración 0032_correos_por_fase.sql sin Postgres, con PGlite
// (Postgres en WebAssembly, en memoria). No envía ningún correo.
//
// Monta un esquema MÍNIMO (transport_requests con las columnas que mira el
// trigger, roles anon/authenticated/service_role como en Supabase, un
// esquema cron de mentira y una public.notify_email FALSA que apunta cada
// llamada en una tabla en vez de llamar a la Edge Function), aplica el
// fichero 0032 REAL sin tocarlo y comprueba:
//   - que se puede aplicar dos veces sin error y programa el reintento;
//   - una petición de correo por cambio de fase, con el modo correcto;
//   - ninguna en cambios que no son de fase (llegada a la recogida, cancelación
//     del cliente, actualizaciones sin cambio de estado);
//   - la propuesta de fecha del conductor (sexto correo), una por propuesta;
//   - que funciona con la sesión de un conductor (authenticated), aunque
//     notify_email esté revocada para él (trigger SECURITY DEFINER);
//   - que si notify_email revienta, el cambio de fase se guarda igual;
//   - claim_phase_email (lo que hace send-email): un solo ganador por
//     (pedido, fase, ronda); nunca una fase anterior tras una posterior del
//     mismo conductor ni tras «entregado»; retoma una reclamación atascada;
//   - retry_phase_emails: vuelve a pedir lo atascado si el pedido sigue en un
//     estado compatible, como mucho 3 intentos;
//   - la RLS de order_phase_emails: aunque authenticated tuviera permisos
//     sobre la tabla (como da Supabase por defecto), no lee ni escribe nada;
//     service_role sí.
//
// Cómo ejecutarlo: igual que partners.test.mjs (PGLITE_DIR=<carpeta con
// @electric-sql/pglite> node supabase/tests/correos-por-fase.test.mjs).
// ============================================================

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const MIG_0032 = path.join(here, '..', 'migrations', '0032_correos_por_fase.sql');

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

const D1 = '00000000-0000-0000-0000-0000000000d1';
const D2 = '00000000-0000-0000-0000-0000000000d2';
const CLIENT = '00000000-0000-0000-0000-0000000000c1';

await db.exec(`
  create role anon nologin;
  create role authenticated nologin;
  -- En Supabase service_role salta la RLS.
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  -- Como Supabase: lo que se cree en public queda concedido a los tres roles
  -- (la migración tiene que quitárselo a anon/authenticated ella misma).
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;

  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    status text not null default 'pending',
    driver_id uuid,
    driver_name text,
    accepted_at timestamptz,
    arrived_pickup_at timestamptz,
    driver_cancel_at timestamptz,
    agreed_start_at timestamptz,
    agreed_start_status text
  );

  -- notify_email FALSA: como la de 0026 (security definer y revocada para
  -- authenticated), pero apunta la llamada en vez de usar pg_net.
  create table public.email_calls (
    id serial primary key,
    mode text not null,
    order_id uuid
  );
  create function public.notify_email(p_mode text, p_order_id uuid default null)
  returns void language plpgsql security definer set search_path = public as $$
  begin
    insert into public.email_calls (mode, order_id) values (p_mode, p_order_id);
  end;
  $$;
  revoke all on function public.notify_email(text, uuid) from public, anon, authenticated;

  -- pg_cron de mentira: apunta los jobs programados.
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

  grant select, update on public.transport_requests to authenticated;
`);

const sql = readFileSync(MIG_0032, 'utf8');
await db.exec(sql);
// Idempotente: segunda pasada sin error.
await db.exec(sql);
check('La migración se aplica dos veces sin error', true);
const jobs = (await db.query(`select schedule, command from cron.jobs where name = 'retry-phase-emails'`)).rows;
check(
  'Programa el reintento cada 10 minutos (una sola vez)',
  jobs.length === 1 && jobs[0].schedule === '*/10 * * * *' && jobs[0].command.includes('retry_phase_emails'),
  jobs,
);

const newOrder = async (status = 'pending') =>
  (await db.query(
    `insert into public.transport_requests (created_by_id, status) values ($1, $2) returning id`,
    [CLIENT, status],
  )).rows[0].id;

const callsFor = async (id) =>
  (await db.query('select mode from public.email_calls where order_id = $1 order by id', [id])).rows.map((r) => r.mode);

// ---------- Ciclo completo ----------
const o1 = await newOrder();
check('Crear el pedido no pide correo de fase', (await callsFor(o1)).length === 0);

await db.query(
  `update public.transport_requests set status = 'accepted', driver_id = $2, driver_name = 'Carlos Pérez', accepted_at = now() where id = $1`,
  [o1, D1],
);
check('pending → accepted con conductor: phase_accepted', JSON.stringify(await callsFor(o1)) === '["phase_accepted"]', await callsFor(o1));

await db.query(`update public.transport_requests set status = 'in_transit' where id = $1`, [o1]);
await db.query(`update public.transport_requests set arrived_pickup_at = now() where id = $1`, [o1]);
await db.query(`update public.transport_requests set status = status where id = $1`, [o1]);
await db.query(`update public.transport_requests set status = 'picked_up' where id = $1`, [o1]);
await db.query(`update public.transport_requests set status = 'delivered' where id = $1`, [o1]);
check(
  'Ciclo completo: un correo por fase y ninguno por «he llegado» ni por guardar el mismo estado',
  JSON.stringify(await callsFor(o1)) === '["phase_accepted","phase_in_transit","phase_picked_up","phase_delivered"]',
  await callsFor(o1),
);

// ---------- Cancelación del conductor y reasignación ----------
const o2 = await newOrder();
await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o2, D1]);
await db.query(
  `update public.transport_requests set status = 'pending', driver_id = null, driver_name = null, accepted_at = null, driver_cancel_at = now() where id = $1`,
  [o2],
);
await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o2, D2]);
check(
  'Conductor cancela y otro acepta: cancelado + nuevo «conductor asignado»',
  JSON.stringify(await callsFor(o2)) === '["phase_accepted","phase_driver_cancelled","phase_accepted"]',
  await callsFor(o2),
);

// Panel: cambia de conductor sin cambiar el estado → nuevo «conductor asignado».
await db.query(`update public.transport_requests set driver_id = $2 where id = $1`, [o2, D1]);
check(
  'Reasignación desde el panel (accepted → accepted, otro conductor): phase_accepted',
  (await callsFor(o2)).at(-1) === 'phase_accepted' && (await callsFor(o2)).length === 4,
  await callsFor(o2),
);

// ---------- Propuesta de fecha del conductor (sexto correo) ----------
const o7 = await newOrder();
await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o7, D1]);
await db.query(
  `update public.transport_requests set agreed_start_at = '2030-01-10 10:00+00', agreed_start_status = 'proposed' where id = $1`,
  [o7],
);
check('El conductor propone fecha: phase_date_proposed', (await callsFor(o7)).at(-1) === 'phase_date_proposed', await callsFor(o7));
await db.query(`update public.transport_requests set agreed_start_status = 'confirmed' where id = $1`, [o7]);
check('El cliente la acepta: sin correo', (await callsFor(o7)).length === 2, await callsFor(o7));
await db.query(
  `update public.transport_requests set agreed_start_at = '2030-01-11 10:00+00', agreed_start_status = 'proposed' where id = $1`,
  [o7],
);
await db.query(
  `update public.transport_requests set agreed_start_at = '2030-01-12 10:00+00' where id = $1`,
  [o7],
);
check(
  'Nueva propuesta y cambio de hora de la propuesta: un correo cada una',
  JSON.stringify(await callsFor(o7)) === '["phase_accepted","phase_date_proposed","phase_date_proposed","phase_date_proposed"]',
  await callsFor(o7),
);
await db.query(`update public.transport_requests set agreed_start_status = 'rejected' where id = $1`, [o7]);
check('El cliente la rechaza: sin correo', (await callsFor(o7)).length === 4, await callsFor(o7));

// ---------- Cancelaciones que NO son del conductor ----------
const o3 = await newOrder();
await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o3, D1]);
await db.query(`update public.transport_requests set status = 'cancelled' where id = $1`, [o3]);
check('Cancelación del cliente/panel (cancelled): sin correo de fase', JSON.stringify(await callsFor(o3)) === '["phase_accepted"]', await callsFor(o3));

// Volver a pendientes sin marca de cancelación del conductor (p. ej. el panel
// suelta el pedido): no es «el conductor ha cancelado».
const o4 = await newOrder();
await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o4, D1]);
await db.query(`update public.transport_requests set status = 'pending', driver_id = null where id = $1`, [o4]);
check('Soltar el pedido sin driver_cancel_at: sin correo de cancelación', JSON.stringify(await callsFor(o4)) === '["phase_accepted"]', await callsFor(o4));

// ---------- Con la sesión del conductor (authenticated) ----------
const o5 = await newOrder();
// Una fila del registro, metida como superusuario, para ver si authenticated la lee.
await db.query(`insert into public.order_phase_emails (request_id, phase) values ($1, 'phase_delivered')`, [o5]);

const asAuthenticated = async (fn) => {
  await db.exec('set role authenticated');
  try {
    return await fn();
  } catch (e) {
    return { error: e.message };
  } finally {
    await db.exec('reset role');
  }
};

const roleError = (await asAuthenticated(() =>
  db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o5, D1])
)).error;
const directCall = (await asAuthenticated(() => db.query(`select public.notify_email('phase_accepted', $1)`, [o5]))).error;
const claimCall = (await asAuthenticated(() => db.query(`select public.claim_phase_email($1, 'phase_accepted', 'x')`, [o5]))).error;
const retryCall = (await asAuthenticated(() => db.query(`select public.retry_phase_emails()`))).error;
const ledgerRead = (await asAuthenticated(() => db.query('select * from public.order_phase_emails'))).error;
const ledgerWrite = (await asAuthenticated(() =>
  db.query(`insert into public.order_phase_emails (request_id, phase) values ($1, 'phase_accepted')`, [o5])
)).error;
check('El conductor (authenticated) puede cambiar la fase', roleError === undefined, roleError);
check('…y el correo se pide aunque notify_email esté revocada para él (SECURITY DEFINER)', JSON.stringify(await callsFor(o5)) === '["phase_accepted"]', await callsFor(o5));
check('authenticated no puede llamar a notify_email a mano', !!directCall, directCall);
check('authenticated no puede llamar a claim_phase_email', !!claimCall, claimCall);
check('authenticated no puede llamar a retry_phase_emails', !!retryCall, retryCall);
check('La migración le quita a authenticated el permiso de leer order_phase_emails', !!ledgerRead, ledgerRead);
check('…y el de escribir', !!ledgerWrite, ledgerWrite);

// Aunque alguien le devolviera los permisos (o Supabase se los diera por
// defecto), la RLS sin políticas no deja ver ni tocar nada.
await db.exec('grant select, insert, update, delete on public.order_phase_emails to authenticated');
const rlsRead = await asAuthenticated(() => db.query('select count(*)::int as n from public.order_phase_emails'));
const rlsInsert = (await asAuthenticated(() =>
  db.query(`insert into public.order_phase_emails (request_id, phase) values ($1, 'phase_accepted')`, [o5])
)).error;
const rlsUpdate = await asAuthenticated(() => db.query(`update public.order_phase_emails set sent_at = now()`));
const rlsDelete = await asAuthenticated(() => db.query(`delete from public.order_phase_emails`));
check('Con permisos, RLS: authenticated lee 0 filas', rlsRead.rows?.[0]?.n === 0, rlsRead);
check('Con permisos, RLS: authenticated no puede insertar', !!rlsInsert, rlsInsert);
check('Con permisos, RLS: su UPDATE no toca ninguna fila', rlsUpdate.affectedRows === 0, rlsUpdate);
check('Con permisos, RLS: su DELETE no borra ninguna fila', rlsDelete.affectedRows === 0, rlsDelete);
const stillThere = (await db.query(`select count(*)::int as n from public.order_phase_emails where request_id = $1`, [o5])).rows[0].n;
check('…y la fila sigue ahí, sin tocar', stillThere === 1, stillThere);
await db.exec('revoke all on public.order_phase_emails from authenticated');

// service_role (la Edge Function) sí puede.
await db.exec('set role service_role');
let srError = null;
let srClaim = null;
try {
  srClaim = (await db.query(`select public.claim_phase_email($1, 'phase_date_proposed', 'sr-test') as r`, [o5])).rows[0].r;
  await db.query(`update public.order_phase_emails set sent_at = now() where request_id = $1 and round = 'sr-test'`, [o5]);
  await db.query(`select * from public.order_phase_emails where request_id = $1`, [o5]);
} catch (e) {
  srError = e.message;
}
await db.exec('reset role');
check('service_role reclama, marca enviado y lee el registro', srError === null && srClaim === 'claimed', { srError, srClaim });

// ---------- Si el correo revienta, la fase se guarda igual ----------
await db.exec(`
  create or replace function public.notify_email(p_mode text, p_order_id uuid default null)
  returns void language plpgsql security definer set search_path = public as $$
  begin
    raise exception 'pg_net caído';
  end;
  $$;
`);
const o6 = await newOrder();
let failError = null;
try {
  await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o6, D1]);
} catch (e) {
  failError = e.message;
}
const st6 = (await db.query('select status from public.transport_requests where id = $1', [o6])).rows[0].status;
check('Con notify_email fallando, el cambio de fase no falla y queda guardado', failError === null && st6 === 'accepted', { failError, st6 });

// notify_email vuelve a apuntar (para el reintento).
await db.exec(`
  create or replace function public.notify_email(p_mode text, p_order_id uuid default null)
  returns void language plpgsql security definer set search_path = public as $$
  begin
    insert into public.email_calls (mode, order_id) values (p_mode, p_order_id);
  end;
  $$;
`);

// ---------- claim_phase_email (send-email, service role) ----------
const claim = async (order, phase, round) =>
  (await db.query(`select public.claim_phase_email($1, $2, $3) as r`, [order, phase, round])).rows[0].r;

const c8 = await newOrder();
const R = `${D1}|2030-01-01T10:00:00+00:00`;
check('Primera reclamación de (pedido, fase, ronda) gana', (await claim(c8, 'phase_accepted', R)) === 'claimed');
check('Segunda reclamación de lo mismo: duplicate (send-email se calla)', (await claim(c8, 'phase_accepted', R)) === 'duplicate');
check('Otra ronda (otro conductor) es otra reclamación', (await claim(c8, 'phase_accepted', `${D2}|otra`)) === 'claimed');

// Orden: fases rápidas que llegan desordenadas.
const c9 = await newOrder();
check('Llega antes «recogido»: se reclama', (await claim(c9, 'phase_picked_up', R)) === 'claimed');
check('«En camino» después de «recogido», mismo conductor: superseded', (await claim(c9, 'phase_in_transit', R)) === 'superseded');
check('«Asignado» después de «recogido», mismo conductor: superseded', (await claim(c9, 'phase_accepted', R)) === 'superseded');
check('«Asignado» de OTRO conductor (otra ronda) sí sale', (await claim(c9, 'phase_accepted', `${D2}|x`)) === 'claimed');
check('La propuesta de fecha no entra en el orden', (await claim(c9, 'phase_date_proposed', `${D1}|fecha`)) === 'claimed');
check('Entregado se reclama aunque haya fases antes', (await claim(c9, 'phase_delivered', '')) === 'claimed');
check('Tras «entregado», ninguna fase del viaje (ni de otra ronda)', (await claim(c9, 'phase_in_transit', `${D2}|x`)) === 'superseded');
const c10 = await newOrder();
check('Orden normal: asignado', (await claim(c10, 'phase_accepted', R)) === 'claimed');
check('Orden normal: en camino', (await claim(c10, 'phase_in_transit', R)) === 'claimed');
check('Orden normal: recogido', (await claim(c10, 'phase_picked_up', R)) === 'claimed');

// Reclamación atascada (sin sent_at, de hace más de 5 min): se retoma.
const c11 = await newOrder();
await claim(c11, 'phase_delivered', '');
check('Atascada hace 1 min: todavía duplicate', (await claim(c11, 'phase_delivered', '')) === 'duplicate');
await db.query(`update public.order_phase_emails set claimed_at = now() - interval '6 minutes' where request_id = $1`, [c11]);
check('Atascada hace 6 min y sin enviar: se retoma (claimed)', (await claim(c11, 'phase_delivered', '')) === 'claimed');
await db.query(`update public.order_phase_emails set sent_at = now(), claimed_at = now() - interval '1 day' where request_id = $1`, [c11]);
check('Enviada (aunque sea vieja): duplicate para siempre', (await claim(c11, 'phase_delivered', '')) === 'duplicate');

// ---------- retry_phase_emails (pg_cron) ----------
const r1 = await newOrder();
await db.query(`update public.transport_requests set status = 'picked_up', driver_id = $2, accepted_at = now() where id = $1`, [r1, D1]);
const r2 = await newOrder();
await db.query(`update public.transport_requests set status = 'cancelled' where id = $1`, [r2]);
const r3 = await newOrder();
await db.query(`update public.transport_requests set status = 'picked_up', driver_id = $2, accepted_at = now() where id = $1`, [r3, D2]);
await db.query('delete from public.email_calls');
// r1: «en camino» atascado y el pedido sigue en viaje con el mismo conductor → se repite.
await db.query(`insert into public.order_phase_emails (request_id, phase, round, claimed_at) values ($1, 'phase_in_transit', $2, now() - interval '6 minutes')`, [r1, `${D1}|x`]);
// r2: «asignado» atascado pero el pedido está cancelado → no.
await db.query(`insert into public.order_phase_emails (request_id, phase, round, claimed_at) values ($1, 'phase_accepted', $2, now() - interval '6 minutes')`, [r2, `${D1}|x`]);
// r3: atascado pero de OTRO conductor (D1; ahora lo lleva D2) → no.
await db.query(`insert into public.order_phase_emails (request_id, phase, round, claimed_at) values ($1, 'phase_picked_up', $2, now() - interval '6 minutes')`, [r3, `${D1}|x`]);
// r1: entregado reciente (2 min) → todavía no.
await db.query(`insert into public.order_phase_emails (request_id, phase, round, claimed_at) values ($1, 'phase_picked_up', $2, now() - interval '2 minutes')`, [r1, `${D1}|x`]);

const n1 = (await db.query('select public.retry_phase_emails() as n')).rows[0].n;
const calls1 = (await db.query('select mode, order_id from public.email_calls order by id')).rows;
check(
  'Reintento: solo el atascado >5 min con el pedido compatible y el mismo conductor',
  n1 === 1 && calls1.length === 1 && calls1[0].mode === 'phase_in_transit' && calls1[0].order_id === r1,
  { n1, calls1 },
);
const att1 = (await db.query(`select attempts from public.order_phase_emails where request_id = $1 and phase = 'phase_in_transit'`, [r1])).rows[0].attempts;
check('…y suma el intento (2) sin borrar la fila', att1 === 2, att1);
// send-email no llega a contestar: la fila sigue atascada. Segundo y tercer turno.
await db.query('select public.retry_phase_emails()');
await db.query('select public.retry_phase_emails()');
const att3 = (await db.query(`select attempts from public.order_phase_emails where request_id = $1 and phase = 'phase_in_transit'`, [r1])).rows[0].attempts;
const callsR1 = (await db.query(`select count(*)::int as n from public.email_calls where order_id = $1 and mode = 'phase_in_transit'`, [r1])).rows[0].n;
check('Máximo 3 intentos en total (1 + 2 reintentos)', att3 === 3 && callsR1 === 2, { att3, callsR1 });
await db.query(`update public.order_phase_emails set sent_at = now() where request_id = $1`, [r1]);
await db.query(`update public.order_phase_emails set claimed_at = now() - interval '1 hour' where request_id = $1`, [r1]);
const n2 = (await db.query('select public.retry_phase_emails() as n')).rows[0].n;
check('Lo ya enviado no se reintenta nunca', n2 === 0, n2);

// «Recogido» atascado y el pedido ya entregado por el mismo conductor: se
// reintenta (send-email y claim_phase_email deciden si aún toca).
const r4 = await newOrder();
await db.query(`update public.transport_requests set status = 'delivered', driver_id = $2, accepted_at = now() where id = $1`, [r4, D1]);
await db.query('delete from public.email_calls');
await db.query(`insert into public.order_phase_emails (request_id, phase, round, claimed_at) values ($1, 'phase_picked_up', $2, now() - interval '6 minutes')`, [r4, `${D1}|x`]);
const n4 = (await db.query('select public.retry_phase_emails() as n')).rows[0].n;
check('Reintento de «recogido» con el pedido ya entregado (estado posterior)', n4 === 1, n4);

// Borrar el pedido borra su registro (on delete cascade).
await db.query('delete from public.transport_requests where id = $1', [c8]);
const left = (await db.query('select count(*)::int as n from public.order_phase_emails where request_id = $1', [c8])).rows[0].n;
check('Al borrar el pedido se borra su registro de correos', left === 0, left);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
