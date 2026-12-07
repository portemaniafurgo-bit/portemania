-- ============================================================
-- 0033 — La comisión se guarda en cada pedido
--
-- Migración ADITIVA: una columna nueva, tres funciones nuevas y un trigger
-- nuevo. No redefine ninguna función ni trigger existente.
--
-- Por qué: hasta hoy commission_pct (clave de app_settings.tariffs) se leía EN
-- VIVO al pintar ganancias, historial y liquidaciones. Al subir la comisión
-- (15 → 30) se recalculaban al 30 % las ganancias pasadas de los conductores y
-- las liquidaciones ya cerradas. A partir de aquí cada pedido guarda el
-- porcentaje con el que se trabajó y las pantallas usan ese
-- (commission_pct del pedido ?? el vigente).
--
-- Regla del sello (trigger zz_seal_order_commission, BEFORE INSERT OR UPDATE):
--   · Cuando el pedido pasa a tener conductor o cambia de conductor (aceptar
--     directo, accept_price_offer, accept_at_client_price, reasignación del
--     admin...) se sella el porcentaje VIGENTE en ese momento.
--   · Si el conductor suelta el pedido (vuelve a pendientes sin conductor) se
--     limpia; el siguiente que lo acepte sella el vigente entonces.
--   · Al pasar a 'delivered' sin conductor (caso raro del panel), se sella el
--     vigente si no lo tenía.
--   · Un pedido que YA estaba 'delivered' con comisión no se vuelve a sellar
--     aunque el admin cambie el conductor (reasignación de un entregado): se
--     conserva la que tenía (solo el servidor puede fijar otra a mano).
--   · Nadie desde la app ni la web (cliente, conductor, ni staff) puede
--     escribir la columna: en cualquier otro cambio se conserva el valor que
--     tenía. Solo el servidor (postgres / service_role) puede fijarlo a mano
--     sin cambiar de conductor (lo usa el relleno de abajo).
--   · Al crear un pedido desde la app no se acepta ningún valor: nace sin
--     comisión (o con la vigente si se crea ya con conductor).
--   · Si tariffs no tiene commission_pct, se deja NULL (las pantallas caen en
--     el vigente) en vez de escribir un número a mano.
--
-- Orden de triggers BEFORE UPDATE (alfabético): set_updated_date <
-- trg_protect_order_core_fields (0029) < trg_protect_order_payment_fields <
-- trg_stamp_final_price < zz_seal_order_commission < zz_stamp_delivered_at.
-- Corre DESPUÉS de la 0029: cuando un tercero acepta, la 0029 reconstruye la
-- fila desde OLD con solo status/driver_id/driver_name/accepted_at, y aquí se
-- sella sobre el driver_id ya validado. La 0029 no hace falta tocarla: este
-- trigger pisa la columna siempre que el que escribe no es el servidor.
--
-- Además (bloque 4): offer_drivers_public(p_request_id) devuelve al DUEÑO del
-- pedido solo los datos públicos (nombre de pila, foto, valoración, número de
-- servicios) de los conductores con una contraoferta VIVA en ese pedido. La
-- RLS de driver_profiles (0003) no deja al cliente leer un conductor que aún
-- no tiene asignado y no se abre: esta función devuelve solo esas columnas.
--
-- RELLENO: los pedidos que ya tienen conductor o están entregados quedan con
-- la comisión VIGENTE al aplicar (se lee de tariffs). Solo los que no la
-- tienen (aplicarla dos veces no re-sella). El relleno solo escribe
-- commission_pct: no dispara los triggers «after update of status / driver_id
-- / client_rating» (avisos, correos de fase 0032, comisiones de comerciales
-- 0028, valoraciones). set_updated_date se desactiva SOLO durante el relleno
-- y dentro de la misma transacción: si no, todas las filas quedarían con
-- updated_date = hoy, y la página de Finanzas del admin usa updated_date como
-- fecha de entrega cuando falta delivery_time (movería entregas antiguas a
-- «esta semana»). Realtime sí emitirá un cambio por fila rellenada (las
-- pantallas abiertas recargan; no hay avisos ni correos).
--
-- APLICAR: como postgres, el fichero entero. Lleva su transacción y su
-- «set local lock_timeout = '3s'»: si la tabla está ocupada, falla a los 3 s
-- sin dejar nada a medias y se reintenta.
--
-- ORDEN DE DESPLIEGUE: esta migración ANTES de publicar la web y la
-- actualización de la app que leen commission_pct (sus consultas piden la
-- columna y fallarían sin ella), y el cambio de porcentaje en Ajustes SOLO
-- cuando la app nueva esté en los móviles.
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   drop trigger if exists zz_seal_order_commission on public.transport_requests;
--   drop function if exists public.zz_seal_order_commission();
--   drop function if exists public.current_commission_pct();
--   drop function if exists public.offer_drivers_public(uuid);
--   alter table public.transport_requests drop column if exists commission_pct;
--   commit;
--   (Antes de quitar la columna, publicar una web/app que no la pida.)
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Columna
-- ------------------------------------------------------------
alter table public.transport_requests
  add column if not exists commission_pct numeric;

comment on column public.transport_requests.commission_pct is
  'Comisión de ClicyVoy (%) con la que se trabajó este pedido. La sella el trigger zz_seal_order_commission al asignar conductor (0033). NULL = sin conductor: se usa la vigente de app_settings.tariffs.';

-- ------------------------------------------------------------
-- 2. Comisión vigente (lectura de tariffs sin depender de la RLS)
-- ------------------------------------------------------------
create or replace function public.current_commission_pct()
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
           when jsonb_typeof(value -> 'commission_pct') = 'number'
             then (value ->> 'commission_pct')::numeric
           when coalesce(value ->> 'commission_pct', '') ~ '^\s*[0-9]+(\.[0-9]+)?\s*$'
             then trim(value ->> 'commission_pct')::numeric
         end
    from public.app_settings
   where key = 'tariffs'
   limit 1;
$$;

revoke all on function public.current_commission_pct() from public, anon;
grant execute on function public.current_commission_pct() to authenticated, service_role;

-- ------------------------------------------------------------
-- 3. Sello de la comisión
-- ------------------------------------------------------------
create or replace function public.zz_seal_order_commission()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  -- security invoker a propósito: current_user tiene que ser quien escribe.
  v_server boolean := current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
                      or coalesce(auth.role(), '') = 'service_role';
begin
  if tg_op = 'INSERT' then
    if new.driver_id is null then
      if not v_server then
        new.commission_pct := null;
      end if;
    elsif not v_server or new.commission_pct is null then
      new.commission_pct := public.current_commission_pct();
    end if;
    return new;
  end if;

  -- Pedido YA entregado y sellado: el admin puede reasignarlo (corregir quién
  -- lo hizo) pero la comisión con la que se trabajó no cambia ni se limpia.
  if old.status = 'delivered' and old.commission_pct is not null then
    if not v_server or new.commission_pct is null then
      new.commission_pct := old.commission_pct;
    end if;
    return new;
  end if;

  if new.driver_id is distinct from old.driver_id then
    -- Conductor nuevo: el vigente. Conductor que suelta: se limpia.
    if new.driver_id is null then
      new.commission_pct := null;
    else
      new.commission_pct := public.current_commission_pct();
    end if;
    return new;
  end if;

  -- Mismo conductor: nadie de la app/web la cambia.
  if not v_server then
    new.commission_pct := old.commission_pct;
  end if;

  -- Con conductor (o entregándose) y aún sin sello: se sella el vigente.
  if new.commission_pct is null
     and (new.driver_id is not null
          or (new.status = 'delivered' and old.status is distinct from 'delivered')) then
    new.commission_pct := public.current_commission_pct();
  end if;
  return new;
end;
$$;

revoke all on function public.zz_seal_order_commission() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. Relleno (antes de crear el trigger; sin tocar updated_date)
-- ------------------------------------------------------------
alter table public.transport_requests disable trigger set_updated_date;

update public.transport_requests
   set commission_pct = public.current_commission_pct()
 where commission_pct is null
   and (driver_id is not null or status = 'delivered');

alter table public.transport_requests enable trigger set_updated_date;

-- «create or replace» (Postgres 14+): sin el bloqueo de un «drop trigger» y sin
-- un momento en que no exista.
create or replace trigger zz_seal_order_commission
  before insert or update on public.transport_requests
  for each row execute function public.zz_seal_order_commission();

-- ------------------------------------------------------------
-- 5. Perfil público de los conductores que han hecho una oferta
-- ------------------------------------------------------------
-- Solo el dueño del pedido (o el staff), solo contraofertas vivas ('pending')
-- y solo columnas públicas: nombre de pila, foto, valoración y servicios
-- hechos. Nada de apellidos, teléfono, email, matrícula ni documentos. El
-- perfil se busca por el email de la cuenta del conductor (como
-- make_price_offer: created_by_id no es de fiar en perfiles antiguos) y, si
-- no, por created_by_id.
create or replace function public.offer_drivers_public(p_request_id uuid)
returns table (
  offer_id uuid,
  driver_id uuid,
  first_name text,
  photo_url text,
  rating numeric,
  rating_count integer,
  total_trips integer
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'No autenticado';
  end if;
  if not exists (
    select 1 from public.transport_requests r
     where r.id = p_request_id
       and (r.created_by_id = v_uid or public.is_staff())
  ) then
    raise exception 'No es tu pedido';
  end if;

  return query
  select o.id,
         o.driver_id,
         nullif(split_part(trim(coalesce(nullif(trim(dp.full_name), ''), o.driver_name, '')), ' ', 1), ''),
         dp.photo_url,
         coalesce(dp.rating, case when coalesce(dp.rating_count, 0) > 0 then dp.average_rating end),
         coalesce(dp.rating_count, 0),
         coalesce(dp.total_trips, 0)
    from public.price_offers o
    left join lateral (
      select d.full_name, d.photo_url, d.rating, d.rating_count, d.average_rating, d.total_trips
        from public.driver_profiles d
        left join auth.users u on u.id = o.driver_id
       where (u.email is not null and lower(d.email) = lower(u.email))
          or d.created_by_id = o.driver_id
       order by (u.email is not null and lower(d.email) = lower(u.email)) desc, d.created_date
       limit 1
    ) dp on true
   where o.request_id = p_request_id
     and o.status = 'pending';
end;
$$;

revoke all on function public.offer_drivers_public(uuid) from public, anon;
grant execute on function public.offer_drivers_public(uuid) to authenticated;

commit;
