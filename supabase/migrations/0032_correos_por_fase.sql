-- ============================================================
-- 0032 — Correo al cliente en cada fase del servicio
--
-- Migración ADITIVA: una tabla nueva, funciones nuevas, un trigger nuevo y un
-- job de pg_cron nuevo. No sustituye ninguna función ni trigger existente y
-- no toca datos.
--
-- Por qué: el cliente que pide desde la WEB y no tiene la app no recibe los
-- avisos push, y hasta hoy ningún correo le contaba cómo iba su servicio. A
-- partir de aquí recibe un correo breve en cada fase:
--
--   phase_accepted          conductor asignado (nombre de pila y, si el
--                           servicio es programado, la fecha)
--   phase_in_transit        el conductor va hacia la recogida
--   phase_picked_up         carga recogida, va hacia la entrega
--   phase_delivered         entregado, con el justificante del servicio
--   phase_driver_cancelled  el conductor ha cancelado, se busca otro
--   phase_date_proposed     el conductor propone otra fecha/hora (tras
--                           aceptar); el cliente la acepta o rechaza en su
--                           pedido
--
-- Un solo punto de disparo, en el SERVIDOR: el trigger salta con cualquier
-- cambio de estado (o propuesta de fecha), venga de la web del conductor, de
-- las apps Android ya instaladas, de un RPC (advance_job_phase,
-- accept_price_offer, set_agreed_start...) o del panel. Nadie tiene que llamar
-- a nada.
--
-- El trigger solo PIDE el correo (pg_net es asíncrono: encola la llamada y
-- sigue). Quién lo recibe, qué dice y si de verdad toca lo decide la Edge
-- Function send-email (modos phase_*), que vuelve a leer el pedido. Esos modos
-- exigen la cabecera «Authorization: Bearer <service role>», que es la que
-- manda public.notify_email (0026) con el secreto service_role_key de Vault:
-- desde fuera nadie puede pedir un correo de fase.
--
-- UN correo por fase: send-email «reclama» (pedido, fase, ronda) con la
-- función claim_phase_email. Si ya está reclamado y no está atascado, no
-- envía. La «ronda» distingue conductores: si el conductor A cancela y lo
-- acepta B, el cliente recibe otra vez «conductor asignado» con el nombre de B.
-- En la propuesta de fecha la ronda es conductor + fecha propuesta: una
-- propuesta, un correo. (No hay identificador de propuesta: si el conductor
-- vuelve a proponer EXACTAMENTE la misma hora tras un rechazo, no se repite.)
--
-- ORDEN: si las fases van muy rápidas (acepta y sale en el mismo minuto) las
-- llamadas pueden llegar desordenadas. claim_phase_email nunca deja enviar
-- una fase ANTERIOR si ya se reclamó una POSTERIOR del mismo conductor (misma
-- ronda), ni ninguna de las tres primeras si ya se reclamó «entregado».
--
-- REINTENTO: si el envío falla (Resend caído, la función se corta...), la
-- fila se queda sin sent_at. Cada 10 minutos, el job retry-phase-emails
-- (pg_cron, que ya usa el proyecto desde la 0012) vuelve a pedir los correos
-- reclamados hace más de 5 minutos y no enviados, si el pedido sigue en un
-- estado compatible, con un máximo de 3 intentos en total (columna attempts).
-- LÍMITE: si la llamada de pg_net no llega NUNCA a send-email (proyecto caído
-- en ese momento, secretos de Vault mal puestos), no queda fila y no hay
-- reintento: ese correo se pierde.
--
-- El cambio de fase NUNCA falla por el correo: la llamada va dentro de un
-- bloque que se traga cualquier error (y notify_email ya no hace nada si
-- faltan los secretos de Vault).
--
-- REQUISITOS: los de 0015/0026 (pg_net, pg_cron y los secretos project_url y
-- service_role_key en Vault) y la función public.notify_email de 0026. El
-- secreto service_role_key de Vault debe ser EXACTAMENTE la clave
-- SUPABASE_SERVICE_ROLE_KEY que ve la Edge Function: si no, todos los
-- correos de fase responden 401 y no sale ninguno (sin romper nada más).
-- Desplegar ANTES la versión nueva de send-email (con los modos phase_*):
-- con la antigua, las llamadas responderían «falta to/subject/body» y no se
-- enviaría nada (no se rompe nada, pero no hay correo).
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   do $r$ begin perform cron.unschedule('retry-phase-emails'); exception when others then null; end $r$;
--   drop trigger if exists zz_notify_phase_email on public.transport_requests;
--   drop function if exists public.zz_notify_phase_email();
--   drop function if exists public.retry_phase_emails();
--   drop function if exists public.claim_phase_email(uuid, text, text);
--   drop function if exists public.phase_email_rank(text);
--   drop table if exists public.order_phase_emails;
--   commit;
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Registro de correos de fase ya enviados (o en envío)
-- ------------------------------------------------------------
create table if not exists public.order_phase_emails (
  request_id uuid not null references public.transport_requests (id) on delete cascade,
  phase text not null,
  -- Distingue rondas de un mismo pedido (conductor y aceptación, conductor y
  -- fecha propuesta, o la marca de la cancelación). '' cuando la fase solo
  -- puede ocurrir una vez (entregado).
  round text not null default '',
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  -- Intentos de envío (el primero cuenta). El reintento para en 3.
  attempts integer not null default 1,
  primary key (request_id, phase, round)
);

-- Si la tabla ya existía de una versión anterior de esta migración (sin la
-- columna), «create table if not exists» no la añade.
alter table public.order_phase_emails add column if not exists attempts integer not null default 1;

comment on table public.order_phase_emails is
  'Correos de fase enviados al cliente (0032). La Edge Function send-email reclama aquí cada (pedido, fase, ronda) con claim_phase_email antes de enviar: un correo por fase como máximo. Solo service role.';

-- Solo la Edge Function (service role) la usa: RLS activa y sin políticas.
alter table public.order_phase_emails enable row level security;
revoke all on table public.order_phase_emails from public, anon, authenticated;
grant select, insert, update, delete on table public.order_phase_emails to service_role;

-- ------------------------------------------------------------
-- 2. Orden de las fases del conductor
-- ------------------------------------------------------------
/** Posición de una fase dentro del viaje (0 = fuera del orden). */
create or replace function public.phase_email_rank(p_phase text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_phase
    when 'phase_accepted' then 1
    when 'phase_in_transit' then 2
    when 'phase_picked_up' then 3
    when 'phase_delivered' then 4
    else 0
  end;
$$;

revoke all on function public.phase_email_rank(text) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Reclamar un correo (lo llama send-email con service role)
-- ------------------------------------------------------------
/**
 * Devuelve:
 *   'claimed'    → este llamante envía (fila nueva o fila atascada retomada)
 *   'duplicate'  → ya enviado, o lo está enviando otro ahora mismo
 *   'superseded' → ya se reclamó una fase POSTERIOR del mismo conductor (o
 *                  «entregado»): mandar esta ahora sería desordenar
 * Todo dentro de una transacción con un cerrojo por pedido: dos llamadas
 * simultáneas del mismo pedido no se cuelan entre la comprobación y el INSERT.
 */
create or replace function public.claim_phase_email(
  p_request_id uuid,
  p_phase text,
  p_round text
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rank integer := public.phase_email_rank(p_phase);
  v_row public.order_phase_emails%rowtype;
begin
  if p_request_id is null or p_phase is null then
    return 'duplicate';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('order_phase_emails:' || p_request_id::text, 0));

  -- Orden: accepted < in_transit < picked_up, por conductor (ronda), y
  -- cualquiera de ellas < delivered.
  if v_rank between 1 and 3 and exists (
    select 1 from public.order_phase_emails e
     where e.request_id = p_request_id
       and (
         e.phase = 'phase_delivered'
         or (e.round = coalesce(p_round, '') and public.phase_email_rank(e.phase) > v_rank)
       )
  ) then
    return 'superseded';
  end if;

  insert into public.order_phase_emails (request_id, phase, round)
  values (p_request_id, p_phase, coalesce(p_round, ''))
  on conflict do nothing;
  if found then
    return 'claimed';
  end if;

  -- Ya existía. Si está enviada, o reclamada hace menos de 5 minutos (otro
  -- envío en curso), no se toca. Si se quedó atascada sin enviar, se retoma.
  select * into v_row
    from public.order_phase_emails
   where request_id = p_request_id and phase = p_phase and round = coalesce(p_round, '')
   for update;
  if v_row.sent_at is not null or v_row.claimed_at > now() - interval '5 minutes' then
    return 'duplicate';
  end if;
  update public.order_phase_emails
     set claimed_at = now()
   where request_id = p_request_id and phase = p_phase and round = coalesce(p_round, '');
  return 'claimed';
end;
$$;

revoke all on function public.claim_phase_email(uuid, text, text) from public, anon, authenticated;
grant execute on function public.claim_phase_email(uuid, text, text) to service_role;

-- ------------------------------------------------------------
-- 4. Disparador: cambio de fase → pedir el correo
-- ------------------------------------------------------------
-- SECURITY DEFINER: notify_email está revocada para authenticated (0026) y el
-- cambio de fase lo hace el conductor con su sesión.
create or replace function public.zz_notify_phase_email()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mode text;
begin
  -- El modo lleva la fase: la función se ejecuta segundos después y no debe
  -- deducirla del estado de ese momento.
  if new.status = 'accepted'
     and new.driver_id is not null
     and (old.status is distinct from 'accepted' or old.driver_id is distinct from new.driver_id) then
    -- Aceptado (por el conductor, por contraoferta o asignado desde el panel).
    v_mode := 'phase_accepted';
  elsif new.status = 'in_transit' and old.status is distinct from 'in_transit' then
    v_mode := 'phase_in_transit';
  elsif new.status = 'picked_up' and old.status is distinct from 'picked_up' then
    v_mode := 'phase_picked_up';
  elsif new.status = 'delivered' and old.status is distinct from 'delivered' then
    v_mode := 'phase_delivered';
  elsif new.status = 'pending'
     and old.driver_id is not null
     and new.driver_id is null
     and new.driver_cancel_at is not null
     and new.driver_cancel_at is distinct from old.driver_cancel_at then
    -- Cancelación del CONDUCTOR (web y app): el pedido vuelve a pendientes sin
    -- conductor y con la marca driver_cancel_at. Las cancelaciones del
    -- cliente o del panel (status 'cancelled') no mandan este correo.
    v_mode := 'phase_driver_cancelled';
  elsif new.agreed_start_status = 'proposed'
     and new.driver_id is not null
     and new.agreed_start_at is not null
     and (old.agreed_start_status is distinct from 'proposed'
          or old.agreed_start_at is distinct from new.agreed_start_at) then
    -- El conductor propone (o cambia) la fecha: set_agreed_start (0026).
    v_mode := 'phase_date_proposed';
  end if;

  if v_mode is not null then
    begin
      perform public.notify_email(v_mode, new.id);
    exception when others then
      -- El correo no puede tumbar ni retrasar el cambio de fase.
      raise warning 'zz_notify_phase_email: % (%)', sqlerrm, v_mode;
    end;
  end if;
  return new;
end;
$$;

revoke all on function public.zz_notify_phase_email() from public, anon, authenticated;

-- «create or replace» (Postgres 14+): no hace falta borrar antes, así que no
-- toma el bloqueo de un «drop trigger» y nunca hay un momento sin él.
create or replace trigger zz_notify_phase_email
  after update of status, driver_id, agreed_start_status, agreed_start_at on public.transport_requests
  for each row execute function public.zz_notify_phase_email();

-- ------------------------------------------------------------
-- 5. Reintento (pg_cron, cada 10 minutos)
-- ------------------------------------------------------------
/**
 * Vuelve a pedir los correos reclamados hace más de 5 minutos y no enviados,
 * si el pedido sigue en un estado compatible con la fase y con el mismo
 * conductor. Suma el intento ANTES de pedirlo: así se para en 3 aunque
 * send-email no llegue a contestar. La fila no se borra (perdería la cuenta);
 * send-email la retoma porque está atascada (claim_phase_email).
 * Devuelve cuántos correos ha vuelto a pedir.
 */
create or replace function public.retry_phase_emails()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select e.request_id, e.phase, e.round
      from public.order_phase_emails e
      join public.transport_requests t on t.id = e.request_id
     where e.sent_at is null
       and e.claimed_at < now() - interval '5 minutes'
       and e.attempts < 3
       and case e.phase
         when 'phase_accepted' then
           t.status in ('accepted', 'in_transit', 'picked_up')
           and t.driver_id::text = split_part(e.round, '|', 1)
         when 'phase_in_transit' then
           t.status in ('in_transit', 'picked_up', 'delivered')
           and t.driver_id::text = split_part(e.round, '|', 1)
         when 'phase_picked_up' then
           t.status in ('picked_up', 'delivered')
           and t.driver_id::text = split_part(e.round, '|', 1)
         when 'phase_delivered' then t.status = 'delivered'
         when 'phase_driver_cancelled' then
           t.status in ('pending', 'scheduled') and t.driver_id is null
         when 'phase_date_proposed' then
           t.status = 'accepted' and t.agreed_start_status = 'proposed'
           and t.driver_id::text = split_part(e.round, '|', 1)
         else false
       end
     order by e.claimed_at
     limit 50
     for update of e skip locked
  loop
    update public.order_phase_emails
       set attempts = attempts + 1
     where request_id = r.request_id and phase = r.phase and round = r.round;
    begin
      perform public.notify_email(r.phase, r.request_id);
      n := n + 1;
    exception when others then
      raise warning 'retry_phase_emails: % (%)', sqlerrm, r.phase;
    end;
  end loop;
  return n;
end;
$$;

revoke all on function public.retry_phase_emails() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('retry-phase-emails');
exception when others then null;
end $$;

select cron.schedule(
  'retry-phase-emails',
  '*/10 * * * *',
  $$ select public.retry_phase_emails() $$
);

commit;
