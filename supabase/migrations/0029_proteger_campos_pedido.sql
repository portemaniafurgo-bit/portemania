-- ============================================================
-- 0029 — Los campos clave del pedido solo los cambia quien debe
--
-- Agujero que venía de atrás (independiente de Partners): la política de
-- UPDATE de transport_requests (0003) deja al cliente dueño y al conductor
-- asignado cambiar CUALQUIER columna de su fila salvo las de cobro que ya
-- protegen la 0007/0027. Así, un cliente podía mandar
-- {estimated_price: 1, status: 'delivered'} sobre su propio pedido:
-- trg_stamp_final_price copiaba ese precio a final_price (y la pasarela cobra
-- lo que diga el pedido), o cambiar created_by_id y "regalar" el pedido.
--
-- Este trigger NUEVO (no sustituye a ninguno) corre ANTES de
-- trg_protect_order_payment_fields y trg_stamp_final_price (orden alfabético:
-- trg_protect_order_core… < trg_protect_order_payment… < trg_stamp…). Para
-- quien no es servidor ni staff:
--
--   · Dueño y precio congelados: created_by_id, created_by, estimated_price,
--     price_breakdown y las entradas con las que se calculó el precio al crear
--     el pedido (set_request_price / compute_quote, 0026). Ninguna app las
--     edita después de crear el pedido; el staff sigue pudiendo.
--   · Forma de pago: libre mientras el pedido está abierto; congelada al
--     entregarse o cancelarse.
--   · Conductor: solo puede pasar de nadie a uno mismo (aceptar, siendo
--     conductor verificado y con el pedido pendiente) o de uno mismo a nadie
--     (el conductor cancela y el pedido vuelve a pendientes).
--   · Estado: a 'delivered' solo el conductor asignado y desde 'picked_up'
--     (lo único que hacen la web y la app, en todas sus versiones); salir de
--     'delivered' no se puede. El resto de transiciones, como estaban.
--
-- Un cambio prohibido se deshace en silencio (como la 0007), salvo el estado:
-- ahí se lanza un error claro, porque guardar el estado viejo sin avisar haría
-- creer a la app que el servicio quedó entregado.
--
-- Las RPC security definer (aceptar oferta, cancelar como cliente, fases del
-- conductor, confirmar cobro…) corren como postgres y no pasan por aquí; las
-- Edge Functions usan service_role y tampoco.
-- ============================================================

/**
 * ¿El usuario actual es conductor verificado? Mismo criterio que la política
 * de UPDATE de la 0003 (perfil propio por created_by_id o por email del JWT).
 * security definer para no depender de la RLS de driver_profiles.
 */
create or replace function public.order_actor_is_verified_driver()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.driver_profiles dp
     where (dp.created_by_id = auth.uid() or lower(dp.email) = lower(auth.jwt() ->> 'email'))
       and dp.status = 'verified'
  );
$$;

revoke all on function public.order_actor_is_verified_driver() from public, anon;
grant execute on function public.order_actor_is_verified_driver() to authenticated;

create or replace function public.protect_order_core_fields()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  -- Servidor (backoffice, RPC security definer, Edge Functions) y staff: libre.
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  if public.is_staff() then
    return new;
  end if;

  -- 1) Dueño y precio: nunca desde el navegador.
  new.created_by_id := old.created_by_id;
  new.created_by := old.created_by;
  new.estimated_price := old.estimated_price;
  new.price_breakdown := old.price_breakdown;
  -- Entradas del precio (las que lee compute_quote). Cambiarlas después no
  -- recalcula nada, pero sí falsearía cualquier comparación con el presupuesto.
  new.service_type := old.service_type;
  new.vehicle_type := old.vehicle_type;
  new.needs_help := old.needs_help;
  new.origin_floors := old.origin_floors;
  new.destination_floors := old.destination_floors;
  new.origin_has_lift := old.origin_has_lift;
  new.destination_has_lift := old.destination_has_lift;
  new.origin_zone := old.origin_zone;
  new.destination_zone := old.destination_zone;
  new.extra_hours := old.extra_hours;
  new.items_count := old.items_count;
  new.package_weight := old.package_weight;
  new.stops := old.stops;

  -- 2) Forma de pago: se puede cambiar mientras el pedido está abierto.
  if old.status in ('delivered', 'cancelled') then
    new.payment_method := old.payment_method;
  end if;

  -- 3) Conductor: aceptar (nadie → yo) o soltar (yo → nadie). Nada más.
  if new.driver_id is distinct from old.driver_id then
    if not (
         (old.driver_id is null and v_uid is not null and new.driver_id = v_uid
          and old.status = 'pending' and public.order_actor_is_verified_driver())
      or (old.driver_id is not null and old.driver_id = v_uid and new.driver_id is null)
    ) then
      new.driver_id := old.driver_id;
    end if;
  end if;

  -- 4) Estado.
  if new.status is distinct from old.status then
    if old.status = 'delivered' then
      raise exception 'Este servicio ya está entregado y no se puede cambiar desde la app. Si hay un problema, contacta con ClicyVoy.';
    end if;
    if new.status = 'delivered' then
      if v_uid is null
         or old.driver_id is distinct from v_uid
         or new.driver_id is distinct from v_uid
         or old.status <> 'picked_up' then
        raise exception 'Solo el conductor del servicio puede darlo por entregado, y después de recoger la carga.';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.protect_order_core_fields() from public, anon, authenticated;

drop trigger if exists trg_protect_order_core_fields on public.transport_requests;
create trigger trg_protect_order_core_fields
  before update on public.transport_requests
  for each row execute function public.protect_order_core_fields();
