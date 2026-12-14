-- ============================================================
-- 0039 — Seguimiento compartido con la fase real del servicio
--
-- El conductor tiene seis pasos (0021) pero el pedido solo tres estados en
-- marcha; «He llegado a recogida», «Iniciar viaje a destino» y «He llegado a
-- entrega» son marcas de tiempo (arrived_pickup_at, to_destination_at,
-- arrived_dropoff_at). track_by_token (0018) solo devolvía `status`, así que
-- quien recibe la carga nunca leía «ha llegado con la carga».
--
-- Cambio: mismas claves que la 0018 (hay apps en la calle que las leen) MÁS
-- las tres marcas. Siguen sin salir teléfonos, precios ni datos del cliente:
-- las marcas solo dicen en qué paso va el conductor.
-- ============================================================

/**
 * Vista pública del seguimiento. La usa la página compartida SIN sesión, así
 * que devuelve lo mínimo y nada más.
 */
create or replace function public.track_by_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  req transport_requests%rowtype;
  prof driver_profiles%rowtype;
begin
  if p_token is null or length(p_token) < 12 then return null; end if;

  select * into req from transport_requests where share_token = p_token;
  if req.id is null then return null; end if;

  -- Terminado o cancelado: el enlace deja de enseñar posiciones.
  if req.status not in ('accepted', 'in_transit', 'picked_up') then
    return jsonb_build_object('status', req.status, 'finished', true);
  end if;

  select d.* into prof from driver_profiles d
   where d.created_by_id = req.driver_id
   order by d.created_date limit 1;

  return jsonb_build_object(
    'status', req.status,
    'finished', false,
    'service_type', req.service_type,
    -- Solo el nombre de pila: quien recibe no necesita el apellido del conductor.
    'driver_name', split_part(coalesce(req.driver_name, prof.full_name, 'Conductor'), ' ', 1),
    'driver_lat', prof.current_lat,
    'driver_lng', prof.current_lng,
    'location_updated_at', prof.location_updated_at,
    'destination_address', req.destination_address,
    'destination_lat', req.destination_lat,
    'destination_lng', req.destination_lng,
    -- Fases intermedias del conductor (ver clientPhase en src/lib/phases.js).
    'arrived_pickup_at', req.arrived_pickup_at,
    'to_destination_at', req.to_destination_at,
    'arrived_dropoff_at', req.arrived_dropoff_at
  );
end;
$$;

comment on function public.track_by_token(text) is
  'Seguimiento público por token (sin sesión): estado, fase del conductor (marcas de llegada/salida), nombre de pila, posición y destino. Nada de teléfonos, precios ni datos del cliente.';

-- track_by_token SÍ es para anónimos: ese es su motivo de existir.
grant execute on function public.track_by_token(text) to anon, authenticated;
