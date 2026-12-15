-- ============================================================
-- 0039 — Arreglos de servidor de la revisión completa (15-dic-2026)
--
-- Autorizado por Luis el 15-dic-2026. Todo es aditivo o sustituye funciones
-- (create or replace): no borra datos.
--
--   1) push_tokens.prefs: los interruptores de avisos del móvil se guardan
--      también en el servidor y send-push los respeta con la app cerrada.
--   2) claim_push_token: en un móvil compartido, el token pasa a la cuenta que
--      acaba de entrar (antes la RLS lo impedía y los avisos de la cuenta
--      anterior seguían llegando a ese móvil).
--   3) order_client_billing: el conductor asignado puede leer los datos
--      fiscales del cliente de SU pedido para la factura (la RLS de profiles
--      solo deja leer el propio).
--   4) delete_own_account: un cliente con un pedido en marcha no puede borrar
--      la cuenta; sus pedidos aún sin conductor se cancelan.
--   5) Caducidad de documentos: docs_expired se recalcula en cada cambio (no
--      solo a las 05:00 UTC) y cambiar a mano una fecha de caducidad pasa por
--      revisión, igual que subir un documento nuevo.
-- ============================================================

-- ------------------------------------------------------------
-- 1. Preferencias de avisos por dispositivo
-- ------------------------------------------------------------
alter table public.push_tokens
  add column if not exists prefs jsonb not null default '{}'::jsonb;

comment on column public.push_tokens.prefs is
  'Interruptores de avisos de ese móvil: {"status":bool,"offers":bool,"news":bool}. Sin clave = encendido. Los respeta send-push.';

-- ------------------------------------------------------------
-- 2. Reclamar un token (móvil compartido)
-- ------------------------------------------------------------
create or replace function public.claim_push_token(
  p_token text,
  p_platform text default 'android',
  p_device text default null,
  p_prefs jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then raise exception 'No autenticado'; end if;
  if coalesce(trim(p_token), '') = '' then raise exception 'Token vacío'; end if;
  -- Solo tokens de Expo: nadie puede apuntar a su cuenta un texto cualquiera.
  if p_token !~ '^Expo(nent)?PushToken\[' then raise exception 'Token no válido'; end if;

  insert into public.push_tokens (user_id, token, platform, device_name, prefs)
  values (
    uid,
    p_token,
    case when p_platform in ('android', 'ios') then p_platform else 'android' end,
    p_device,
    coalesce(p_prefs, '{}'::jsonb)
  )
  on conflict (token) do update
     set user_id = excluded.user_id,
         platform = excluded.platform,
         device_name = excluded.device_name,
         prefs = coalesce(p_prefs, public.push_tokens.prefs);
end;
$$;

revoke all on function public.claim_push_token(text, text, text, jsonb) from public;
grant execute on function public.claim_push_token(text, text, text, jsonb) to authenticated;

-- ------------------------------------------------------------
-- 3. Datos fiscales del cliente para la factura del conductor
-- ------------------------------------------------------------
create or replace function public.order_client_billing(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_client uuid;
  v jsonb;
begin
  if v_uid is null then return null; end if;
  select r.created_by_id into v_client
    from public.transport_requests r
   where r.id = p_request_id
     and (r.created_by_id = v_uid or r.driver_id = v_uid or public.is_staff());
  if v_client is null then return null; end if;

  select jsonb_build_object(
           'billing_name', p.billing_name,
           'billing_tax_id', p.billing_tax_id,
           'billing_address', p.billing_address,
           'billing_city', p.billing_city,
           'billing_postal_code', p.billing_postal_code
         )
    into v
    from public.profiles p
   where p.id = v_client;
  return v;
end;
$$;

revoke all on function public.order_client_billing(uuid) from public;
grant execute on function public.order_client_billing(uuid) to authenticated;

-- ------------------------------------------------------------
-- 4. Borrar la cuenta: también se protege al conductor
-- ------------------------------------------------------------
create or replace function public.delete_own_account()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  my_email text;
begin
  if uid is null then
    raise exception 'No autenticado';
  end if;

  select email into my_email from auth.users where id = uid;

  -- Un conductor con un servicio EN CURSO no puede borrarse: dejaría a un
  -- cliente colgado a mitad de porte.
  if exists (
    select 1 from transport_requests
     where driver_id = uid and status in ('accepted', 'in_transit', 'picked_up')
  ) then
    raise exception 'Tienes un servicio en curso: termínalo o cancélalo antes de borrar la cuenta';
  end if;

  -- Lo mismo como CLIENTE (15-dic-2026): borrar la cuenta con un conductor ya
  -- en camino le dejaba sin teléfono ni nadie a quien entregar.
  if exists (
    select 1 from transport_requests
     where created_by_id = uid and status in ('accepted', 'in_transit', 'picked_up')
  ) then
    raise exception 'Tienes un pedido en marcha: espera a que termine o cancélalo antes de borrar la cuenta';
  end if;

  -- Pedidos sin conductor todavía: se cancelan, para que no se sigan
  -- ofreciendo a los conductores pedidos de una cuenta que ya no existe.
  update transport_requests
     set status = 'cancelled'
   where created_by_id = uid and status in ('pending', 'scheduled');

  delete from push_tokens where user_id = uid;

  -- Pedidos como cliente: anonimizar datos personales, conservar el registro.
  update transport_requests
     set client_name = 'Cuenta eliminada',
         client_phone = null,
         recipient_name = null,
         recipient_phone = null,
         notes = null
   where created_by_id = uid;

  -- Mensajes de chat: se conserva el hilo (el otro participante lo tiene) pero
  -- sin contenido ni nombre.
  update chat_messages
     set message = '[mensaje eliminado]',
         image_url = null,
         sender_name = 'Cuenta eliminada'
   where sender_id = uid;

  -- Perfil de conductor: fuera (documentos, matrícula, teléfono...).
  delete from driver_profiles
   where created_by_id = uid
      or (my_email is not null and lower(email) = lower(my_email));

  delete from profiles where id = uid;
  delete from auth.users where id = uid;
end;
$$;

revoke all on function public.delete_own_account() from public;
grant execute on function public.delete_own_account() to authenticated;

-- ------------------------------------------------------------
-- 5. Caducidad de documentos al momento y fechas con revisión
-- ------------------------------------------------------------
create or replace function public.zz_docs_review_on_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  expired boolean;
begin
  -- Caducidad recalculada en CADA cambio (antes solo el job de las 05:00 UTC:
  -- quien renovaba seguía bloqueado hasta el día siguiente). Así tampoco
  -- puede un conductor quitarse la marca a mano.
  expired := coalesce(new.license_expires_at,          'infinity'::date) < current_date
          or coalesce(new.id_document_expires_at,      'infinity'::date) < current_date
          or coalesce(new.insurance_expires_at,        'infinity'::date) < current_date
          or coalesce(new.autonomo_receipt_expires_at, 'infinity'::date) < current_date
          or coalesce(new.censal_document_expires_at,  'infinity'::date) < current_date;
  if expired and not coalesce(old.docs_expired, false) then
    new.is_available := false;
  end if;
  new.docs_expired := expired;

  if auth.uid() is null or public.is_staff() then return new; end if;

  -- Documento nuevo, o fecha de caducidad cambiada a mano: lo revisa el
  -- equipo. Antes bastaba teclear una fecha futura con el seguro vencido para
  -- volver a trabajar sin que nadie lo viera.
  if new.status = 'verified' and (
       new.license_photo_url    is distinct from old.license_photo_url
    or new.id_document_url      is distinct from old.id_document_url
    or new.insurance_url        is distinct from old.insurance_url
    or new.autonomo_receipt_url is distinct from old.autonomo_receipt_url
    or new.censal_document_url  is distinct from old.censal_document_url
    or new.license_expires_at          is distinct from old.license_expires_at
    or new.id_document_expires_at      is distinct from old.id_document_expires_at
    or new.insurance_expires_at        is distinct from old.insurance_expires_at
    or new.autonomo_receipt_expires_at is distinct from old.autonomo_receipt_expires_at
    or new.censal_document_expires_at  is distinct from old.censal_document_expires_at
  ) then
    new.status := 'pending_verification';
  end if;
  return new;
end;
$$;
