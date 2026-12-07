-- ============================================================
-- 0038 — Datos fiscales del titular de ClicyVoy en recibo y justificante
--
-- Los datos del titular (nombre, NIF, dirección) NO van en el código: ajuste
-- nuevo en app_settings, clave 'issuer', VACÍO por defecto y editable en
-- Ajustes del admin. Si está relleno sale en el recibo de la app, en el correo
-- del recibo (send-receipt) y en el correo de «entregado» (send-email); vacío,
-- todo sigue como hoy. Las FACTURAS las emite cada conductor autónomo y no
-- cambian.
--
-- Migración ADITIVA: una fila de ajuste, una política RESTRICTIVA nueva y una
-- función nueva. No toca la política existente.
--
-- Privacidad: la lectura de app_settings es pública (0001, «using (true)»,
-- para las tarifas). El NIF y la dirección no deben verse antes de pedir, así
-- que esta clave queda cerrada con una política restrictiva: solo el staff
-- la lee directamente. El cliente y el conductor de un pedido la reciben por
-- order_issuer(pedido), que comprueba que el pedido es suyo. Las Edge
-- Functions usan la clave de servicio y no pasan por la RLS.
--
--   app_settings 'issuer' = { "name": "", "tax_id": "", "address": "" }
--
-- APLICAR: como postgres, el fichero entero.
--
-- Rollback:
--   begin;
--   set local lock_timeout = '3s';
--   drop function if exists public.order_issuer(uuid);
--   drop policy if exists app_settings_issuer_private on public.app_settings;
--   delete from public.app_settings where key = 'issuer';
--   commit;
-- ============================================================

begin;
set local lock_timeout = '3s';

insert into public.app_settings (key, value)
values ('issuer', '{"name": "", "tax_id": "", "address": ""}'::jsonb)
on conflict (key) do nothing;

drop policy if exists app_settings_issuer_private on public.app_settings;
create policy app_settings_issuer_private on public.app_settings
  as restrictive
  for select
  using (key <> 'issuer' or public.is_staff());

/**
 * Datos del titular para el recibo de UN pedido: solo su cliente, su
 * conductor o el staff. Devuelve NULL si el ajuste está vacío (= como hoy).
 */
create or replace function public.order_issuer(p_request_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v jsonb;
begin
  if v_uid is null then return null; end if;
  if not exists (
    select 1 from public.transport_requests r
     where r.id = p_request_id
       and (r.created_by_id = v_uid or r.driver_id = v_uid or public.is_staff())
  ) then
    return null;
  end if;

  select value into v from public.app_settings where key = 'issuer';
  if v is null
     or (coalesce(trim(v ->> 'name'), '') = ''
         and coalesce(trim(v ->> 'tax_id'), '') = ''
         and coalesce(trim(v ->> 'address'), '') = '') then
    return null;
  end if;
  return jsonb_build_object(
    'name', coalesce(trim(v ->> 'name'), ''),
    'tax_id', coalesce(trim(v ->> 'tax_id'), ''),
    'address', coalesce(trim(v ->> 'address'), '')
  );
end;
$$;

revoke all on function public.order_issuer(uuid) from public, anon;
grant execute on function public.order_issuer(uuid) to authenticated;

commit;
