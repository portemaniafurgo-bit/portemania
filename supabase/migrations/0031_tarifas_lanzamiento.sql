-- ============================================================
-- 0031 — Tarifas de lanzamiento (Renato, nov-2026)
--
-- Solo DATOS: mezcla en app_settings.tariffs las seis claves que cambian.
-- No redefine compute_quote ni ningún trigger: compute_quote (0026) lee estas
-- claves en vivo, así que el precio que se cobra cambia en cuanto se aplica.
--
--   clave          antes   ahora
--   porte_base       40      49   ("portes desde 49 €")
--   porte_help       12      15
--   tienda_base      30      40   (compra en tienda: a pie de calle, sube solo
--                                  con ascensor, hasta 3 productos)
--   pkg_light      4.99    7.99
--   pkg_medium     7.99    9.99
--   pkg_heavy      9.99   11.99
--
-- Sin cambios: porte_floor 7, porte_item 3, mudanza_*, pkg_villarrobledo,
-- commission_pct, card_discount_*, phase_gap_minutes y cualquier otra clave
-- que haya en el JSON (la mezcla `||` solo pisa las seis de arriba).
--
-- Idempotente: aplicarla dos veces deja el mismo resultado.
--
-- ANTES DE APLICAR: un pedido abierto sin precio pactado (final_price null)
-- que se pague con tarjeta DESPUÉS de aplicar esto se cobra recalculando
-- compute_quote en ese momento (create-payment-intent), o sea, con la tarifa
-- NUEVA aunque se creara y se enseñara con la vieja. La forma de pago se puede
-- cambiar mientras el pedido está abierto (0029), así que cuenta CUALQUIER
-- forma de pago. Pedidos expuestos:
--   select id, service_type, payment_method, estimated_price, status, scheduled_at
--     from public.transport_requests
--    where status not in ('delivered', 'cancelled')
--      and coalesce(payment_status, 'pending') <> 'paid'
--      and final_price is null;
--
-- Rollback (valores anteriores):
--   update public.app_settings
--      set value = value || '{"porte_base": 40, "porte_help": 12,
--                             "tienda_base": 30, "pkg_light": 4.99,
--                             "pkg_medium": 7.99, "pkg_heavy": 9.99}'::jsonb,
--          updated_date = now()
--    where key = 'tariffs';
-- ============================================================

begin;
set local lock_timeout = '3s';

do $$
begin
  update public.app_settings
     set value = coalesce(value, '{}'::jsonb) || '{
           "porte_base": 49,
           "porte_help": 15,
           "tienda_base": 40,
           "pkg_light": 7.99,
           "pkg_medium": 9.99,
           "pkg_heavy": 11.99
         }'::jsonb,
         updated_date = now()
   where key = 'tariffs';

  -- Sin fila de tarifas no hay nada que mezclar: mejor fallar que dejar el
  -- servidor cobrando con los valores de respaldo escritos en compute_quote.
  if not found then
    raise exception '0031: no existe app_settings.tariffs';
  end if;
end;
$$;

commit;
