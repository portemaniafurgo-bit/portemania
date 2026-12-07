-- ============================================================
-- 0037 — Mapa de inicio con conductores disponibles (posición aproximada)
--
-- El inicio del cliente en la app enseña un mapa con furgonetas = conductores
-- disponibles y «N conductores disponibles». La RLS de driver_profiles no deja
-- a un cliente leer conductores y NO se abre: esta función devuelve solo lo
-- imprescindible y ya difuminado.
--
-- Migración ADITIVA: una función nueva. No toca tablas ni políticas.
--
-- public_available_drivers() → jsonb
--   { "total": N, "points": [ { "lat": …, "lng": … }, … ] }
--   · total: número REAL de conductores verificados, disponibles y sin
--     documentación caducada (tengan o no posición reciente).
--   · points: como mucho 5, solo de esos conductores con posición de las
--     últimas 2 h. Sin id, sin nombre, sin hora de la posición.
--   · Cada punto va desplazado entre 150 y 250 m en una dirección «al azar»
--     pero ESTABLE por conductor y por hora (hash del id + la hora): recargar
--     no lo mueve ni permite promediar varias lecturas de la misma hora. Se
--     redondea a 4 decimales (~10 m).
--   · Qué 5 salen y en qué orden también lo decide ese hash (no la distancia
--     ni la antigüedad, que delatarían algo).
--   · Sin parámetros: con unas coordenadas de entrada se podría triangular.
--   Límite conocido: un conductor PARADO muchas horas en el mismo sitio (su
--   casa) cambia de desplazamiento cada hora; promediando muchas horas se
--   acercaría a su posición real. Por eso solo cuenta la posición de las
--   últimas 2 h, que solo se escribe durante un servicio.
--
-- security definer + search_path fijo; ejecutable por anon y authenticated
-- (es para el inicio, también sin sesión).
--
-- APLICAR: como postgres, el fichero entero.
--
-- Rollback:
--   begin;
--   drop function if exists public.public_available_drivers();
--   commit;
--   (La app nueva oculta el mapa si la función no existe.)
-- ============================================================

begin;
set local lock_timeout = '3s';

create or replace function public.public_available_drivers()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with disponibles as (
    select d.id, d.current_lat, d.current_lng, d.location_updated_at
      from public.driver_profiles d
     where d.status = 'verified'
       and d.is_available
       and not coalesce(d.docs_expired, false)
  ),
  con_posicion as (
    select x.*,
           -- Dos números estables por conductor y hora a partir del hash.
           ('x' || substr(h.hash, 1, 8))::bit(32)::bigint as h1,
           ('x' || substr(h.hash, 9, 8))::bit(32)::bigint as h2,
           h.hash
      from disponibles x
      cross join lateral (
        select md5(x.id::text || '|' || to_char(date_trunc('hour', now()), 'YYYY-MM-DD"T"HH24')) as hash
      ) h
     where x.current_lat is not null
       and x.current_lng is not null
       and x.location_updated_at > now() - interval '2 hours'
  ),
  elegidos as (
    select hash,
           current_lat,
           current_lng,
           radians(h1 % 360) as ang,
           150 + (h2 % 101) as metros
      from con_posicion
     order by hash
     limit 5
  )
  select jsonb_build_object(
    'total', (select count(*) from disponibles),
    'points', coalesce((
      select jsonb_agg(
               jsonb_build_object(
                 'lat', round((current_lat + metros * cos(ang) / 111320.0)::numeric, 4),
                 'lng', round((current_lng + metros * sin(ang) / (111320.0 * cos(radians(current_lat))))::numeric, 4)
               )
               order by hash
             )
        from elegidos
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.public_available_drivers() from public;
grant execute on function public.public_available_drivers() to anon, authenticated;

commit;
