-- ============================================================
-- 0037 — Mapa de inicio con conductores disponibles (posición aproximada)
--
-- El inicio del cliente en la app enseña un mapa con furgonetas = conductores
-- disponibles y «N conductores disponibles». La RLS de driver_profiles no deja
-- a un cliente leer conductores y NO se abre: esta función devuelve solo lo
-- imprescindible y ya difuminado.
--
-- Migración ADITIVA salvo un punto: una tabla privada nueva (private_secrets),
-- una función nueva (public_available_drivers) y get_public_drivers()
-- REDEFINIDA solo en el id que devuelve (ver 3). No toca otras tablas ni
-- políticas.
--
-- 1. private_secrets: valores que solo usa el servidor. RLS activa y SIN
--    políticas, y sin permisos para anon/authenticated: nadie la lee desde la
--    web ni la app. Las funciones security definer de abajo sí (las ejecuta su
--    dueño). Se guarda una «sal» aleatoria generada al aplicar (map_salt); si
--    ya existe no se toca (aplicar dos veces no la cambia).
--
-- 2. public_available_drivers() → jsonb
--   { "total": N, "points": [ { "lat": …, "lng": … }, … ] }
--   · total: número REAL de conductores verificados, disponibles y sin
--     documentación caducada (tengan o no posición reciente).
--   · points: como mucho 5, solo de esos conductores con posición de las
--     últimas 2 h. Sin id, sin nombre, sin hora de la posición.
--   · Cada punto va desplazado entre 150 y 250 m en una dirección «al azar»
--     pero ESTABLE por conductor y por hora (hash del id + la sal + la hora):
--     recargar no lo mueve ni permite promediar varias lecturas de la misma
--     hora. Sin la sal (que no sale del servidor) no se puede recalcular el
--     desplazamiento aunque se conozca el id del conductor. Se redondea a 4
--     decimales (~10 m).
--   · Qué 5 salen y en qué orden también lo decide ese hash (no la distancia
--     ni la antigüedad, que delatarían algo).
--   · Sin parámetros: con unas coordenadas de entrada se podría triangular.
--   Límite conocido: un conductor PARADO muchas horas en el mismo sitio (su
--   casa) cambia de desplazamiento cada hora; promediando muchas horas se
--   acercaría a su posición real. Por eso solo cuenta la posición de las
--   últimas 2 h, que solo se escribe durante un servicio.
--
-- 3. get_public_drivers() (mapa de la portada web, 0001): devolvía el id REAL
--    del perfil. Ahora devuelve un identificador opaco y estable
--    (md5(id + sal) en forma de uuid). La web (la publicada, 53cf304, y la
--    actual) solo lo usa como clave de la lista de marcadores
--    (DriversMapSectionInner.jsx, key={d.id}); no consulta nada con él. Resto
--    de la función IGUAL que en la 0001 (misma firma, mismas columnas, misma
--    posición redondeada), que es su versión vigente: ninguna otra migración
--    la redefine.
--
-- security definer + search_path fijo; ejecutables por anon y authenticated
-- (son para el inicio y la portada, también sin sesión).
--
-- APLICAR: como postgres, el fichero entero.
--
-- Rollback:
--   begin;
--   drop function if exists public.public_available_drivers();
--   -- get_public_drivers(): volver a ejecutar su bloque de la 0001
--   -- («create or replace function public.get_public_drivers()» … «grant
--   -- execute …») ANTES de borrar la tabla, que la versión nueva usa.
--   drop table if exists public.private_secrets;
--   commit;
--   (La app nueva oculta el mapa si la función no existe.)
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Secretos del servidor
-- ------------------------------------------------------------
create table if not exists public.private_secrets (
  key text primary key,
  value text not null
);

comment on table public.private_secrets is
  'Valores solo del servidor (0037). RLS sin políticas y sin permisos para anon/authenticated: solo la leen funciones security definer.';

alter table public.private_secrets enable row level security;
revoke all on table public.private_secrets from public, anon, authenticated;

-- 64 caracteres hexadecimales aleatorios (dos uuid v4 sin guiones).
insert into public.private_secrets (key, value)
values ('map_salt', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

-- ------------------------------------------------------------
-- 2. Mapa de inicio de la app
-- ------------------------------------------------------------
create or replace function public.public_available_drivers()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with sal as (
    select coalesce((select s.value from public.private_secrets s where s.key = 'map_salt'), '') as v
  ),
  disponibles as (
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
      cross join sal
      cross join lateral (
        select md5(x.id::text || '|' || sal.v || '|' || to_char(date_trunc('hour', now()), 'YYYY-MM-DD"T"HH24')) as hash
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

-- ------------------------------------------------------------
-- 3. Portada web: id opaco en get_public_drivers()
-- ------------------------------------------------------------
-- Copia ÍNTEGRA de la 0001 salvo la columna id.
create or replace function public.get_public_drivers()
returns table (id uuid, name text, vehicle_type text, lat double precision, lng double precision)
language sql stable security definer
set search_path = public
as $$
  select
    md5(dp.id::text || coalesce((select s.value from public.private_secrets s where s.key = 'map_salt'), ''))::uuid as id,
    split_part(coalesce(nullif(trim(dp.full_name), ''), 'Conductor'), ' ', 1) as name,
    dp.vehicle_type,
    case
      when dp.current_lat between 38.955 and 39.020 and dp.current_lng between -1.895 and -1.820
        then round(dp.current_lat::numeric, 3)::double precision
      else 38.975 + ((('x' || substr(md5(dp.id::text), 1, 8))::bit(32)::bigint & 2147483647) % 40)::double precision / 1000.0
    end as lat,
    case
      when dp.current_lat between 38.955 and 39.020 and dp.current_lng between -1.895 and -1.820
        then round(dp.current_lng::numeric, 3)::double precision
      else -1.882 + ((('x' || substr(md5(dp.id::text), 9, 8))::bit(32)::bigint & 2147483647) % 55)::double precision / 1000.0
    end as lng
  from public.driver_profiles dp
  where dp.status = 'verified'
    and coalesce(dp.is_available, true)
$$;

revoke all on function public.get_public_drivers() from public;
grant execute on function public.get_public_drivers() to anon, authenticated;

commit;
