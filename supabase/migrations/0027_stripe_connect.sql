-- ============================================================
-- 0027 — Cobros automáticos del conductor con Stripe Connect
--
-- Modelo "cargos y transferencias separados": el cliente sigue pagando a la
-- cuenta de Stripe de la plataforma exactamente igual que hasta ahora (puede
-- pagar antes de que haya conductor). Al entregar, la función pay-driver
-- transfiere la parte del conductor a SU cuenta Express de Stripe.
--
-- 1) driver_profiles: la cuenta Express del conductor y su estado.
-- 2) transport_requests: la transferencia del servicio y la de la propina.
--    driver_transfer_id es lo que evita PAGAR DOS VECES: con él relleno, el
--    panel de finanzas ya no cuenta ese servicio como pendiente de pagar a mano.
-- 3) Ninguna de estas columnas la puede escribir un cliente, un conductor ni
--    el staff desde el navegador: solo el servidor (service role de las Edge
--    Functions stripe-connect-*, pay-driver y confirm-tip). Se amplían los
--    triggers de la 0007 (UPDATE) y se añaden los de INSERT.
--
-- Todo aditivo. No toca precios, compute_quote ni el flujo de efectivo.
-- ============================================================

-- ---------- 1) driver_profiles ----------
alter table public.driver_profiles
  add column if not exists stripe_account_id text unique,
  add column if not exists stripe_payouts_enabled boolean not null default false,
  add column if not exists stripe_details_submitted boolean not null default false;

comment on column public.driver_profiles.stripe_account_id is
  'Cuenta Express de Stripe Connect del conductor (acct_…). La crea la función stripe-connect-onboarding.';
comment on column public.driver_profiles.stripe_payouts_enabled is
  'Stripe permite enviarle transferencias (payouts_enabled y capacidad transfers activa). La refrescan stripe-connect-status y pay-driver.';
comment on column public.driver_profiles.stripe_details_submitted is
  'El conductor terminó el alta en Stripe (aunque Stripe aún pueda estar revisándola).';

-- ---------- 2) transport_requests ----------
alter table public.transport_requests
  add column if not exists driver_transfer_id text,
  add column if not exists driver_transfer_amount numeric,
  add column if not exists driver_transferred_at timestamptz,
  add column if not exists tip_payment_intent_id text,
  add column if not exists tip_transfer_id text,
  add column if not exists tip_transfer_amount numeric,
  add column if not exists tip_transferred_at timestamptz,
  add column if not exists delivered_stamped_at timestamptz;

comment on column public.transport_requests.driver_transfer_id is
  'Transferencia de Stripe (tr_…) con la parte del conductor de un pago con tarjeta. Si está relleno, ese servicio YA está pagado al conductor: no se liquida a mano.';
comment on column public.transport_requests.driver_transfer_amount is
  'Euros transferidos al conductor por el servicio (importe cobrado × (100 − comisión) %).';
comment on column public.transport_requests.tip_payment_intent_id is
  'Cargo de Stripe de la propina (pi_…). Lo guarda confirm-tip tras verificarlo.';
comment on column public.transport_requests.delivered_stamped_at is
  'Momento en que el pedido pasó a entregado POR PRIMERA VEZ, sellado por el servidor (trigger). delivery_time lo escribe el conductor y no sirve para decidir pagos: pay-driver solo deja al conductor disparar su pago en las 24 h siguientes a este sello.';
comment on column public.transport_requests.tip_transfer_id is
  'Transferencia de Stripe (tr_…) de la propina al conductor (100 %).';

create index if not exists transport_requests_driver_transfer_idx
  on public.transport_requests (driver_id)
  where payment_method = 'card' and driver_transfer_id is null;

-- ---------- 3a) UPDATE: se amplían los triggers de la 0007 ----------
-- Mismo patrón que la 0007, con una diferencia a propósito: las columnas de
-- Stripe Connect NI SIQUIERA el staff las cambia a mano (un driver_transfer_id
-- puesto a mano haría que el panel diera por pagado un servicio que no lo está).
create or replace function public.protect_driver_profile_fields()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  -- postgres/service_role: backoffice, Edge Functions y el trigger
  -- sync_driver_rating (SECURITY DEFINER) siguen funcionando.
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  -- Stripe Connect: solo el servidor.
  new.stripe_account_id := old.stripe_account_id;
  new.stripe_payouts_enabled := old.stripe_payouts_enabled;
  new.stripe_details_submitted := old.stripe_details_submitted;
  if public.is_staff() then
    return new;
  end if;
  new.status := old.status;
  new.average_rating := old.average_rating;
  new.total_trips := old.total_trips;
  return new;
end;
$$;

create or replace function public.protect_order_payment_fields()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  -- Stripe Connect: solo el servidor.
  new.driver_transfer_id := old.driver_transfer_id;
  new.driver_transfer_amount := old.driver_transfer_amount;
  new.driver_transferred_at := old.driver_transferred_at;
  new.tip_payment_intent_id := old.tip_payment_intent_id;
  new.tip_transfer_id := old.tip_transfer_id;
  new.tip_transfer_amount := old.tip_transfer_amount;
  new.tip_transferred_at := old.tip_transferred_at;
  new.delivered_stamped_at := old.delivered_stamped_at;
  if public.is_staff() then
    return new;
  end if;
  new.payment_status := old.payment_status;
  new.final_price := old.final_price;
  new.stripe_session_id := old.stripe_session_id;
  return new;
end;
$$;

-- Los triggers de la 0007 ya apuntan a estas funciones; se recrean igual por
-- si la instalación viene de cero.
drop trigger if exists trg_protect_driver_profile_fields on public.driver_profiles;
create trigger trg_protect_driver_profile_fields
  before update on public.driver_profiles
  for each row execute function public.protect_driver_profile_fields();

drop trigger if exists trg_protect_order_payment_fields on public.transport_requests;
create trigger trg_protect_order_payment_fields
  before update on public.transport_requests
  for each row execute function public.protect_order_payment_fields();

-- ---------- 3b) INSERT: nadie nace con una cuenta o una transferencia puesta ----------
create or replace function public.protect_driver_stripe_fields_on_insert()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  new.stripe_account_id := null;
  new.stripe_payouts_enabled := false;
  new.stripe_details_submitted := false;
  return new;
end;
$$;

drop trigger if exists trg_protect_driver_stripe_fields_on_insert on public.driver_profiles;
create trigger trg_protect_driver_stripe_fields_on_insert
  before insert on public.driver_profiles
  for each row execute function public.protect_driver_stripe_fields_on_insert();

create or replace function public.protect_order_transfer_fields_on_insert()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  new.driver_transfer_id := null;
  new.driver_transfer_amount := null;
  new.driver_transferred_at := null;
  new.tip_payment_intent_id := null;
  new.tip_transfer_id := null;
  new.tip_transfer_amount := null;
  new.tip_transferred_at := null;
  new.delivered_stamped_at := null;
  return new;
end;
$$;

drop trigger if exists trg_protect_order_transfer_fields_on_insert on public.transport_requests;
create trigger trg_protect_order_transfer_fields_on_insert
  before insert on public.transport_requests
  for each row execute function public.protect_order_transfer_fields_on_insert();

-- ---------- 4) Sello de entrega del servidor ----------
-- Solo la PRIMERA vez que pasa a entregado (si alguien lo devuelve a otra fase
-- y lo entrega de nuevo, el sello no se renueva). Nombre zz_… para correr
-- DESPUÉS de trg_protect_order_payment_fields (orden alfabético), que ya ha
-- descartado cualquier valor que intentara colar el navegador.
create or replace function public.zz_stamp_delivered_at()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if new.status = 'delivered'
     and old.status is distinct from 'delivered'
     and new.delivered_stamped_at is null then
    new.delivered_stamped_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists zz_stamp_delivered_at on public.transport_requests;
create trigger zz_stamp_delivered_at
  before update on public.transport_requests
  for each row execute function public.zz_stamp_delivered_at();

-- Lectura: no hace falta política nueva. El conductor ya lee su propia fila
-- de driver_profiles (0003) y sus pedidos; el staff lo lee todo.

-- Refresca el caché de esquema de PostgREST
notify pgrst, 'reload schema';
