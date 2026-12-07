-- ============================================================
-- 0036 — El Bizum se paga a ClicyVoy, no al conductor
--
-- Petición del dueño: el cliente que elige Bizum lo paga al número de
-- ClicyVoy (644 30 33 84) indicando la referencia del pedido, y ClicyVoy paga
-- luego al conductor su parte, igual que con tarjeta.
--
-- Migración ADITIVA: un ajuste nuevo en app_settings (clave 'bizum'), una
-- función nueva y la redefinición de confirm_payment_collected (0025),
-- copiada ÍNTEGRA y con un único cambio.
--
--   app_settings 'bizum' = {
--     "phone": "644 30 33 84",            -- número al que se hace el Bizum
--     "bizum_to_platform_since": null     -- fecha de activación (ISO)
--   }
--   · bizum_to_platform_since NULO = regla antigua (Bizum al conductor, que
--     cobra en mano y debe la comisión). Así se aplica la migración sin
--     cambiar nada; el admin lo activa desde Ajustes cuando la app nueva
--     esté en los móviles.
--   · Con fecha: los pedidos CREADOS desde esa fecha con Bizum cuentan como
--     tarjeta en la liquidación (ClicyVoy debe al conductor su neto). Los
--     anteriores siguen con la regla antigua: las liquidaciones pasadas no
--     cambian.
--   · Editable en Ajustes del admin (la política app_settings_write de la 0001
--     ya deja escribir solo al admin; la lectura es pública, como tariffs: el
--     número se enseña al cliente al elegir Bizum).
--
-- «Bizum recibido»: lo marca el admin poniendo payment_status = 'paid' en el
-- pedido (la 0007/0027 ya se lo permiten al staff). Hasta entonces el pedido
-- sale como «Bizum pendiente de confirmar».
--
-- confirm_payment_collected: el conductor ya NO puede marcar cobrado un Bizum
-- que va a ClicyVoy (lo confirmaría sin haberlo recibido él). Error claro; las
-- apps viejas lo enseñan como «No se pudo…». Con el ajuste nulo no cambia nada.
--
-- APLICAR: como postgres, el fichero entero (transacción y lock_timeout).
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   -- volver a crear confirm_payment_collected tal cual está en la 0025
--   --   (sección 1), y después:
--   drop function if exists public.bizum_to_platform(public.transport_requests);
--   delete from public.app_settings where key = 'bizum';
--   commit;
--   (Antes de borrar el ajuste, publicar una web/app que no lo lea; si no, el
--   Bizum vuelve a leerse como «al conductor», que es la regla antigua.)
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Ajuste (semilla). Si ya existe no se toca.
-- ------------------------------------------------------------
insert into public.app_settings (key, value)
values ('bizum', '{"phone": "644 30 33 84", "bizum_to_platform_since": null}'::jsonb)
on conflict (key) do nothing;

-- ------------------------------------------------------------
-- 2. ¿Este pedido paga el Bizum a ClicyVoy?
-- ------------------------------------------------------------
create or replace function public.bizum_to_platform(req public.transport_requests)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_raw text;
  v_since timestamptz;
begin
  if coalesce(req.payment_method, '') <> 'bizum' then return false; end if;
  select value ->> 'bizum_to_platform_since' into v_raw
    from public.app_settings where key = 'bizum';
  if v_raw is null or trim(v_raw) = '' then return false; end if;
  begin
    v_since := v_raw::timestamptz;
  exception when others then
    return false; -- fecha ilegible: regla antigua
  end;
  return req.created_date >= v_since;
end;
$$;

revoke all on function public.bizum_to_platform(public.transport_requests) from public, anon;
grant execute on function public.bizum_to_platform(public.transport_requests) to authenticated;

-- ------------------------------------------------------------
-- 3. confirm_payment_collected (0025) — único cambio: Bizum a ClicyVoy
-- ------------------------------------------------------------
/**
 * El conductor confirma que ha cobrado en mano (efectivo o Bizum).
 *
 * Solo el conductor del servicio, solo métodos que se cobran en mano (la
 * tarjeta la confirma Stripe) y solo con el trabajo en la entrega o ya
 * entregado: confirmar un cobro antes de llegar no tiene sentido.
 * (0036) Un Bizum que se paga a ClicyVoy lo confirma la empresa, no él.
 */
create or replace function public.confirm_payment_collected(p_request_id uuid)
returns transport_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  req transport_requests%rowtype;
begin
  select * into req from transport_requests where id = p_request_id;
  if req.id is null then raise exception 'Servicio no encontrado'; end if;
  if req.driver_id is distinct from auth.uid() then raise exception 'Este servicio no es tuyo'; end if;
  if coalesce(req.payment_method, 'card') not in ('cash', 'bizum') then
    raise exception 'El pago con tarjeta lo confirma la pasarela, no el conductor';
  end if;
  if public.bizum_to_platform(req) then
    raise exception 'Este Bizum se paga a ClicyVoy: lo confirma la empresa al recibirlo. No cobres nada en mano.';
  end if;
  if req.status <> 'delivered' and (req.status <> 'picked_up' or req.arrived_dropoff_at is null) then
    raise exception 'Confirma el cobro al llegar a la entrega o al terminar';
  end if;

  update transport_requests
     set payment_status = 'paid'
   where id = p_request_id
  returning * into req;
  return req;
end;
$$;

revoke all on function public.confirm_payment_collected(uuid) from public, anon;
grant execute on function public.confirm_payment_collected(uuid) to authenticated;

commit;
