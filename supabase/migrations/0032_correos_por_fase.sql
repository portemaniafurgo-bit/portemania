-- ============================================================
-- 0032 — Correo al cliente en cada fase del servicio
--
-- Migración ADITIVA: una tabla nueva, una función nueva y un trigger nuevo.
-- No sustituye ninguna función ni trigger existente y no toca datos.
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
--
-- Un solo punto de disparo, en el SERVIDOR: el trigger salta con cualquier
-- cambio de estado, venga de la web del conductor, de las apps Android ya
-- instaladas, de un RPC (advance_job_phase, accept_price_offer...) o del
-- panel. Nadie tiene que llamar a nada.
--
-- El trigger solo PIDE el correo (pg_net es asíncrono: encola la llamada y
-- sigue). Quién lo recibe, qué dice y si de verdad toca lo decide la Edge
-- Function send-email (modos phase_*), que vuelve a leer el pedido.
--
-- UN correo por fase: send-email «reclama» la fila (pedido, fase, ronda) en
-- order_phase_emails con un INSERT; si ya existe, no envía. Si el envío falla,
-- borra la fila para que un reintento pueda mandarlo. La «ronda» distingue
-- conductores: si el conductor A cancela y lo acepta B, el cliente recibe
-- otra vez «conductor asignado» con el nombre de B.
--
-- El cambio de fase NUNCA falla por el correo: la llamada va dentro de un
-- bloque que se traga cualquier error (y notify_email ya no hace nada si
-- faltan los secretos de Vault).
--
-- REQUISITOS: los de 0015/0026 (pg_net y los secretos project_url y
-- service_role_key en Vault) y la función public.notify_email de 0026.
-- Desplegar ANTES la versión nueva de send-email (con los modos phase_*):
-- con la antigua, las llamadas responderían «falta to/subject/body» y no se
-- enviaría nada (no se rompe nada, pero no hay correo).
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   drop trigger if exists zz_notify_phase_email on public.transport_requests;
--   drop function if exists public.zz_notify_phase_email();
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
  -- Distingue rondas de un mismo pedido (conductor y aceptación, o la marca de
  -- la cancelación). '' cuando la fase solo puede ocurrir una vez (entregado).
  round text not null default '',
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key (request_id, phase, round)
);

comment on table public.order_phase_emails is
  'Correos de fase enviados al cliente (0032). La Edge Function send-email reclama aquí cada (pedido, fase, ronda) antes de enviar: un correo por fase como máximo. Solo service role.';

-- Solo la Edge Function (service role) la usa: RLS activa y sin políticas.
alter table public.order_phase_emails enable row level security;
revoke all on table public.order_phase_emails from anon, authenticated;

-- ------------------------------------------------------------
-- 2. Disparador: cambio de fase → pedir el correo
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
  after update of status, driver_id on public.transport_requests
  for each row execute function public.zz_notify_phase_email();

commit;
