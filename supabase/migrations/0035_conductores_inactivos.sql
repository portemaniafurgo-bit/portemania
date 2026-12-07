-- ============================================================
-- 0035 — Conductores «disponibles» que llevan 24 h sin actividad
--
-- Petición: «a los conductores que llevan 24 h sin actividad, preguntarles y
-- pasarlos a no disponible». Un conductor que se deja el interruptor en
-- «Disponible» y no abre la app hace que el cliente crea que hay furgonetas
-- cuando no las hay, y que los avisos de pedido nuevo se pierdan.
--
-- Migración ADITIVA: tres columnas nuevas en driver_profiles, cuatro funciones
-- nuevas y un job de pg_cron nuevo. No redefine nada existente.
--
-- Regla (job horario «check-idle-drivers», solo de 8:00 a 21:59 de España
-- para no escribir de madrugada):
--   1. Conductor verificado, «disponible», sin servicio EN MARCHA
--      (in_transit / picked_up) y sin actividad en 24 h → se le marca
--      (idle_asked_at = ahora) y recibe UNA vez el push «¿Sigues disponible?
--      Abre ClicyVoy para seguir recibiendo pedidos».
--   2. Si 2 h después (o más, si cae fuera de horario) sigue sin actividad →
--      pasa a «no disponible» (idle_off_at = ahora) con el push «Te hemos
--      puesto como no disponible; actívate cuando quieras».
--   3. Cualquier actividad posterior a la pregunta borra la marca: la próxima
--      vez se vuelve a preguntar desde cero.
--
-- ¿Qué es «actividad»? (driver_last_activity) lo más reciente de:
--   · last_active_at: la app NUEVA lo marca al abrirse y al volver a primer
--     plano (RPC touch_driver_activity, como mucho una escritura cada 5 min);
--   · location_updated_at: posición enviada durante un servicio;
--   · push_tokens.updated_date: TODAS las versiones de la app, incluidas las
--     que ya están en la calle (ff852ab, 53cf304), re-registran el token al
--     arrancar, así que abrir la app vieja en frío también cuenta;
--   · aceptar un pedido o cambiar de fase (accepted_at, phase_changed_at,
--     delivery_time de sus pedidos);
--   · el alta del perfil (created_date), para no tratar como «inactivo desde
--     siempre» a quien no tiene nada de lo anterior.
--   Límite conocido con la app VIEJA: volver a la app que estaba en segundo
--   plano (sin cerrarla) no escribe nada; si a ese conductor lo pasan a «no
--   disponible», se vuelve a activar con el interruptor.
--
-- Los avisos van por notify_push (0015) a send-push con dos modos nuevos
-- (driver_idle_check, driver_idle_off). send-push no recibe destinatarios:
-- busca en la BD a quién le toca (marca puesta hace menos de 50 min), como
-- el aviso de documentación a punto de caducar.
--
-- APLICAR: como postgres, el fichero entero (lleva su transacción y su
-- «set local lock_timeout = '3s'»). ANTES: desplegar send-push con los modos
-- nuevos (si no, los avisos no salen, pero el cambio a «no disponible» sí).
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   do $$ begin perform cron.unschedule('check-idle-drivers'); exception when others then null; end $$;
--   drop function if exists public.check_idle_drivers(timestamptz);
--   drop function if exists public.touch_driver_activity();
--   drop function if exists public.driver_last_activity(public.driver_profiles);
--   drop function if exists public.driver_has_live_job(public.driver_profiles);
--   alter table public.driver_profiles
--     drop column if exists last_active_at,
--     drop column if exists idle_asked_at,
--     drop column if exists idle_off_at;
--   commit;
--   (La app nueva llama a touch_driver_activity sin esperar respuesta: si no
--   existe, falla en silencio.)
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Columnas
-- ------------------------------------------------------------
alter table public.driver_profiles
  add column if not exists last_active_at timestamptz,
  add column if not exists idle_asked_at timestamptz,
  add column if not exists idle_off_at timestamptz;

comment on column public.driver_profiles.last_active_at is
  'Última vez que el conductor abrió la app (o la trajo a primer plano). La escribe touch_driver_activity (0035).';
comment on column public.driver_profiles.idle_asked_at is
  'Marca del aviso «¿Sigues disponible?» tras 24 h sin actividad (0035). NULL = no se le ha preguntado o ya respondió.';
comment on column public.driver_profiles.idle_off_at is
  'Cuándo el job de inactividad lo pasó a «no disponible» (0035).';

-- ------------------------------------------------------------
-- 2. Actividad
-- ------------------------------------------------------------
create or replace function public.driver_last_activity(d public.driver_profiles)
returns timestamptz
language sql
stable
security definer
set search_path = public
as $$
  select greatest(
    d.last_active_at,
    d.location_updated_at,
    d.created_date,
    (select max(t.updated_date)
       from public.push_tokens t
       join public.profiles p on p.id = t.user_id
      where d.email is not null and lower(p.email) = lower(d.email)),
    (select max(greatest(r.accepted_at, r.phase_changed_at, r.delivery_time))
       from public.transport_requests r
       join public.profiles p on p.id = r.driver_id
      where d.email is not null and lower(p.email) = lower(d.email))
  );
$$;

create or replace function public.driver_has_live_job(d public.driver_profiles)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
      from public.transport_requests r
      join public.profiles p on p.id = r.driver_id
     where d.email is not null
       and lower(p.email) = lower(d.email)
       and r.status in ('in_transit', 'picked_up')
  );
$$;

revoke all on function public.driver_last_activity(public.driver_profiles) from public, anon, authenticated;
revoke all on function public.driver_has_live_job(public.driver_profiles) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. La app marca actividad al abrirse
-- ------------------------------------------------------------
-- El perfil se busca por el email de la cuenta (created_by_id no es de fiar:
-- los perfiles dados de alta por el admin llevan el id del admin). Como mucho
-- una escritura cada 5 minutos, salvo que haya una pregunta pendiente (abrir
-- la app ES la respuesta y se borra la marca al momento).
create or replace function public.touch_driver_activity()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then return; end if;
  select email into v_email from auth.users where id = v_uid;
  if v_email is null then return; end if;

  update public.driver_profiles d
     set last_active_at = now(),
         idle_asked_at = null
   where lower(d.email) = lower(v_email)
     and (d.last_active_at is null
          or d.last_active_at < now() - interval '5 minutes'
          or d.idle_asked_at is not null);
end;
$$;

revoke all on function public.touch_driver_activity() from public, anon;
grant execute on function public.touch_driver_activity() to authenticated;

-- ------------------------------------------------------------
-- 4. Job horario
-- ------------------------------------------------------------
-- p_now solo existe para poder probarla a una hora fija (el cron la llama sin
-- argumentos); nadie salvo postgres puede ejecutarla.
create or replace function public.check_idle_drivers(p_now timestamptz default now())
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := coalesce(p_now, now());
  v_hour int := extract(hour from (coalesce(p_now, now()) at time zone 'Europe/Madrid'))::int;
  v_asked int := 0;
  v_off int := 0;
begin
  -- De madrugada no se pregunta ni se apaga a nadie.
  if v_hour < 8 or v_hour >= 22 then
    return jsonb_build_object('skipped', 'fuera de horario');
  end if;

  -- a) Respondió (hubo actividad después de preguntarle): se borra la marca.
  update public.driver_profiles d
     set idle_asked_at = null
   where d.idle_asked_at is not null
     and public.driver_last_activity(d) > d.idle_asked_at;

  -- b) Preguntado hace 2 h o más y sin actividad desde entonces: no disponible.
  with apagados as (
    update public.driver_profiles d
       set is_available = false,
           idle_off_at = v_now,
           idle_asked_at = null
     where d.is_available
       and d.idle_asked_at is not null
       and d.idle_asked_at <= v_now - interval '2 hours'
       and not public.driver_has_live_job(d)
    returning 1
  )
  select count(*) into v_off from apagados;

  -- c) Disponible, verificado y 24 h sin actividad: se le pregunta (una vez).
  with preguntados as (
    update public.driver_profiles d
       set idle_asked_at = v_now
     where d.is_available
       and d.status = 'verified'
       and d.idle_asked_at is null
       and coalesce(public.driver_last_activity(d), '-infinity'::timestamptz) < v_now - interval '24 hours'
       and not public.driver_has_live_job(d)
    returning 1
  )
  select count(*) into v_asked from preguntados;

  if v_asked > 0 then perform public.notify_push('driver_idle_check'); end if;
  if v_off > 0 then perform public.notify_push('driver_idle_off'); end if;

  return jsonb_build_object('asked', v_asked, 'off', v_off);
end;
$$;

revoke all on function public.check_idle_drivers(timestamptz) from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('check-idle-drivers');
exception when others then null;
end $$;

-- A los :20 de cada hora, para no coincidir con wake-drivers (en punto).
select cron.schedule(
  'check-idle-drivers',
  '20 * * * *',
  $$ select public.check_idle_drivers() $$
);

commit;
