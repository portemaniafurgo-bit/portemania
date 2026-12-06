// ============================================================
// Prueba de la migración 0032_correos_por_fase.sql sin Postgres, con PGlite
// (Postgres en WebAssembly, en memoria). No envía ningún correo.
//
// Monta un esquema MÍNIMO (transport_requests con las columnas que mira el
// trigger y una public.notify_email FALSA que apunta cada llamada en una
// tabla en vez de llamar a la Edge Function), aplica el fichero 0032 REAL sin
// tocarlo y comprueba:
//   - que se puede aplicar dos veces sin error;
//   - una petición de correo por cambio de fase, con el modo correcto;
//   - ninguna en cambios que no son de fase (llegada a la recogida, cancelación
//     del cliente, actualizaciones sin cambio de estado);
//   - que funciona con la sesión de un conductor (authenticated), aunque
//     notify_email esté revocada para él (trigger SECURITY DEFINER);
//   - que si notify_email revienta, el cambio de fase se guarda igual;
//   - la «reclamación» de order_phase_emails que hace send-email: un solo
//     ganador por (pedido, fase, ronda), y se puede volver a reclamar tras
//     liberarla;
//   - que anon/authenticated no pueden leer ni escribir ese registro.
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

  create table public.transport_requests (
    id uuid primary key default gen_random_uuid(),
    created_by_id uuid,
    status text not null default 'pending',
    driver_id uuid,
    driver_name text,
    accepted_at timestamptz,
    arrived_pickup_at timestamptz,
    driver_cancel_at timestamptz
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

  grant usage on schema public to anon, authenticated;
  grant select, update on public.transport_requests to authenticated;
`);

const sql = readFileSync(MIG_0032, 'utf8');
await db.exec(sql);
// Idempotente: segunda pasada sin error.
await db.exec(sql);
check('La migración se aplica dos veces sin error', true);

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
await db.exec('set role authenticated');
let roleError = null;
try {
  await db.query(`update public.transport_requests set status = 'accepted', driver_id = $2, accepted_at = now() where id = $1`, [o5, D1]);
} catch (e) {
  roleError = e.message;
}
let directCall = null;
try {
  await db.query(`select public.notify_email('phase_accepted', $1)`, [o5]);
} catch (e) {
  directCall = e.message;
}
let ledgerRead = null;
try {
  await db.query('select * from public.order_phase_emails');
} catch (e) {
  ledgerRead = e.message;
}
let ledgerWrite = null;
try {
  await db.query(`insert into public.order_phase_emails (request_id, phase) values ($1, 'phase_accepted')`, [o5]);
} catch (e) {
  ledgerWrite = e.message;
}
await db.exec('reset role');
check('El conductor (authenticated) puede cambiar la fase', roleError === null, roleError);
check('…y el correo se pide aunque notify_email esté revocada para él (SECURITY DEFINER)', JSON.stringify(await callsFor(o5)) === '["phase_accepted"]', await callsFor(o5));
check('authenticated no puede llamar a notify_email a mano', directCall !== null);
check('authenticated no puede leer order_phase_emails', ledgerRead !== null);
check('authenticated no puede escribir en order_phase_emails', ledgerWrite !== null);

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

// ---------- Reclamación de send-email (service role) ----------
const claim = async (round) => {
  try {
    await db.query(
      `insert into public.order_phase_emails (request_id, phase, round) values ($1, 'phase_delivered', $2)`,
      [o1, round],
    );
    return 'ok';
  } catch (e) {
    return e.code || e.message;
  }
};
const c1 = await claim('');
const c2 = await claim('');
check('Primera reclamación de (pedido, fase, ronda) gana', c1 === 'ok', c1);
check('Segunda reclamación choca con 23505 (send-email se calla)', c2 === '23505', c2);
await db.query(`delete from public.order_phase_emails where request_id = $1 and phase = 'phase_delivered' and round = ''`, [o1]);
const c3 = await claim('');
check('Tras liberar (fallo de envío) se puede volver a reclamar', c3 === 'ok', c3);
const c4 = await claim(`${D2}|otra-aceptacion`);
check('Otra ronda (otro conductor) es otra reclamación', c4 === 'ok', c4);

// Borrar el pedido borra su registro (on delete cascade).
await db.query('delete from public.transport_requests where id = $1', [o1]);
const left = (await db.query('select count(*)::int as n from public.order_phase_emails where request_id = $1', [o1])).rows[0].n;
check('Al borrar el pedido se borra su registro de correos', left === 0, left);

console.log(`\n${ok} OK, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
