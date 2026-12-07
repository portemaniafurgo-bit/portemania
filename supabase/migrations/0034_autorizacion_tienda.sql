-- ============================================================
-- 0034 — Compra en tienda: autorización para recoger en nombre del cliente
--
-- Migración ADITIVA: una columna nueva, un trigger nuevo y una política de
-- Storage nueva. No sustituye nada ni toca datos.
--
-- Por qué: en «compra en tienda» (porte_tienda) el conductor recoge una compra
-- que no es suya y la tienda puede pedirle algo que lo justifique. El cliente
-- puede subir (opcional, no bloquea el pedido) el ticket o justificante de
-- compra o una autorización firmada. La app le avisa: «No subas tu DNI ni
-- documentos con datos sensibles».
--
-- Dónde se guarda: en el bucket PRIVADO delivery-proofs (el de las pruebas de
-- entrega, 0010), bajo «<pedido>/autorizacion/<fichero>», y en la columna
-- pickup_authorization la lista de referencias «delivery-proofs://<ruta>».
-- No se usa cargo-photos porque es PÚBLICO: cualquiera con el enlace vería
-- el ticket, y la columna la pueden leer todos los conductores verificados
-- mientras el pedido está pendiente. Con delivery-proofs, la política de
-- lectura que ya existe (0010) solo deja abrir el fichero al dueño del
-- pedido, al conductor ASIGNADO y al staff; un conductor que solo ve el
-- pedido en la bolsa puede leer la ruta pero no abrir el fichero.
-- La subida del bucket (0010) solo la permitía al conductor asignado: aquí se
-- añade UNA política más para que el DUEÑO suba dentro de su propio pedido,
-- solo en compra en tienda, con el pedido abierto y en la carpeta
-- «autorizacion».
--
-- Quién cambia la columna (trigger trg_protect_order_pickup_auth):
--   · El dueño del pedido, mientras está abierto (ni entregado ni
--     cancelado) y solo en compra en tienda; cada entrada debe ser una
--     referencia de SU pedido (delivery-proofs://<pedido>/autorizacion/…),
--     como mucho 5. Si no, error claro.
--   · Servidor y staff: libre.
--   · Nadie más: el cambio se deshace en silencio (como la 0029). La 0029 ya
--     se lo deshace a un conductor que no es el asignado, pero deja al
--     conductor ASIGNADO cambiar cualquier columna que no congela; este
--     trigger se lo impide para esta.
--   · Al crear el pedido desde el navegador, la columna sale vacía: se sube
--     después, desde el pedido (aún no existe la carpeta del pedido).
--
-- Compatibilidad: las apps ya instaladas no conocen la columna; no la mandan
-- al crear ni al actualizar, así que no les afecta.
--
-- APLICAR: una transacción con «set local lock_timeout = '3s'» (añadir la
-- columna y el trigger toman un bloqueo sobre transport_requests: si hay
-- actividad, mejor fallar a los 3 s y reintentar).
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   drop policy if exists "pickup authorization upload" on storage.objects;
--   drop trigger if exists trg_protect_order_pickup_auth on public.transport_requests;
--   drop function if exists public.protect_order_pickup_authorization();
--   alter table public.transport_requests drop column if exists pickup_authorization;
--   commit;
-- ============================================================

begin;
set local lock_timeout = '3s';

-- ------------------------------------------------------------
-- 1. Columna
-- ------------------------------------------------------------
alter table public.transport_requests
  add column if not exists pickup_authorization jsonb default '[]'::jsonb;

comment on column public.transport_requests.pickup_authorization is
  'Compra en tienda (0034): referencias delivery-proofs://<pedido>/autorizacion/<fichero> del ticket o autorización que sube el cliente para que el conductor recoja en su nombre. Solo la cambia el dueño con el pedido abierto; el fichero lo abren dueño, conductor asignado y staff.';

-- ------------------------------------------------------------
-- 2. Quién la cambia
-- ------------------------------------------------------------
create or replace function public.protect_order_pickup_authorization()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_prefix text;
  v_item jsonb;
begin
  -- Servidor (backoffice, RPC security definer, Edge Functions) y staff: libre.
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin')
     or coalesce(auth.role(), '') = 'service_role' then
    return new;
  end if;
  if public.is_staff() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    -- Se sube después de crear el pedido: al crearlo, vacía.
    new.pickup_authorization := '[]'::jsonb;
    return new;
  end if;

  if new.pickup_authorization is not distinct from old.pickup_authorization then
    return new;
  end if;

  -- Solo el dueño. A cualquier otro (también al conductor asignado) se le
  -- deshace en silencio, como hace la 0029 con lo que no le toca.
  if v_uid is null or old.created_by_id is distinct from v_uid then
    new.pickup_authorization := old.pickup_authorization;
    return new;
  end if;

  if coalesce(old.service_type, '') <> 'porte_tienda' then
    raise exception 'La autorización de recogida solo existe en la compra en tienda.';
  end if;
  if old.status in ('delivered', 'cancelled') then
    raise exception 'Este pedido ya está cerrado: no se puede cambiar la autorización.';
  end if;

  if new.pickup_authorization is null then
    new.pickup_authorization := '[]'::jsonb;
  end if;
  if jsonb_typeof(new.pickup_authorization) <> 'array' or jsonb_array_length(new.pickup_authorization) > 5 then
    raise exception 'Puedes subir como mucho 5 archivos de autorización.';
  end if;
  v_prefix := 'delivery-proofs://' || old.id::text || '/autorizacion/';
  for v_item in select value from jsonb_array_elements(new.pickup_authorization) loop
    if jsonb_typeof(v_item) <> 'string'
       or left(v_item #>> '{}', length(v_prefix)) <> v_prefix
       or (v_item #>> '{}') like '%..%' then
      raise exception 'Archivo de autorización no válido.';
    end if;
  end loop;

  return new;
end;
$$;

revoke all on function public.protect_order_pickup_authorization() from public, anon, authenticated;

-- «create or replace» (Postgres 14+): sin el bloqueo de un «drop trigger».
-- Nombre posterior a trg_protect_order_core_fields (0029): corre después.
create or replace trigger trg_protect_order_pickup_auth
  before insert or update on public.transport_requests
  for each row execute function public.protect_order_pickup_authorization();

-- ------------------------------------------------------------
-- 3. Subida: el dueño, a la carpeta «autorizacion» de su pedido
-- ------------------------------------------------------------
-- La lectura ya la cubre «delivery proofs read» (0010): dueño, conductor
-- asignado y staff. No se añade borrado: quitar un archivo de la lista basta
-- para que el conductor deje de verlo en la app (el fichero queda privado).
drop policy if exists "pickup authorization upload" on storage.objects;
create policy "pickup authorization upload" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'delivery-proofs'
    and (storage.foldername(name))[2] = 'autorizacion'
    and exists (
      select 1 from public.transport_requests tr
      -- Comparación en texto, como en la 0010: castear la carpeta a uuid haría
      -- fallar la política entera con un nombre inesperado.
      where tr.id::text = (storage.foldername(name))[1]
        and tr.created_by_id = auth.uid()
        and tr.service_type = 'porte_tienda'
        and tr.status not in ('delivered', 'cancelled')
    )
  );

commit;
