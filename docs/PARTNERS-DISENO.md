# ClicyVoy Partners (comerciales) — diseño

Decisiones de negocio (Luis, 15-nov-2026): cualquiera puede ser comercial (también
conductores y clientes); la cartera es para siempre; 5 % del precio en el primer
servicio entregado de cada cliente y 2 % en los siguientes (sin propina),
porcentajes editables por el admin; efectivo cuenta igual; toda comisión espera
15 días desde la entrega antes de poder cobrarse; cobro mínimo 20 €, una
solicitud al mes; el admin aprueba y paga por transferencia; el comercial solo ve
nombre de pila y nº de servicios de sus clientes.

## Base de datos — migración `0028_partners.sql` (construida, sin aplicar)
(La 0027 es `stripe_connect`, ya aplicada en producción aunque no esté en esta rama.)
Puramente aditiva: no recrea ni borra nada de la 0001–0027. Prueba sin
Postgres: `supabase/tests/partners.test.mjs` (PGlite; instrucciones en su cabecera).

Tablas (RLS activado, **solo lectura** por políticas; toda escritura por RPC
security definer o trigger; anon sin ningún permiso):

- `partners`: id, user_id (unique, FK auth.users **on delete set null**), slug
  (unique, `^[a-z0-9-]{3,30}$`), display_name, status ('active' | 'blocked'),
  payout_holder, payout_iban, created/updated_date. Select: el propio user o
  staff. **user_id NULL = inactivo** en todas las funciones.
- `partner_referrals`: client_user_id (PK, FK auth.users on delete cascade),
  partner_id, source, created_date. Select: solo staff.
- `partner_commissions`: id, partner_id, request_id (unique, FK pedido on delete
  set null), client_user_id (FK on delete set null), driver_id, payment_method,
  kind ('first' | 'repeat'), base_amount, rate_pct, amount, status
  ('pending' | 'held' | 'requested' | 'paid' | 'reversed'), available_at,
  generated_at, payout_id, flags text[]. Select: staff.
  **"Disponible" no se guarda**: status 'pending' y available_at <= now().
  'held' = retenida para el admin (nunca cobrable hasta que la libere).
  flags: same_driver, cash, order_undelivered, order_deleted.
- `partner_payouts`: id, partner_id, amount, status ('requested' | 'paid' |
  'rejected'), requested_at, resolved_at, resolved_by (on delete set null),
  note, holder, iban (copia). Select: el propio comercial o staff. Índice único
  parcial: como mucho una 'requested' por comercial.
- `app_settings.partner_program` (solo si falta): `{enabled: true, first_pct: 5,
  repeat_pct: 2, hold_days: 15, min_payout: 20, payout_interval_days: 30,
  claim_window_days: 30, hold_same_driver_cash: true}`. El admin lo edita
  directamente (política de escritura de admin existente). Si la fila falta,
  el programa cuenta como apagado.

Reglas construidas:

- Comisión (trigger `zz_partner_commission`, AFTER UPDATE OF status): al pasar a
  'delivered' con programa encendido, cliente atribuido y comercial activo →
  crea la comisión; si existía 'reversed' la revive recalculada; en otro estado
  no la toca. 'first' si el cliente no tiene otra comisión viva. base =
  coalesce(final_price, estimated_price) − línea `pending_cancellation` (nunca
  negativa; propina fuera); amount = round(base × pct / 100, 2); si da 0, nada.
  available_at = now() del servidor + hold_days. Conductor = el propio
  comercial → flag same_driver; si además es efectivo (y hold_same_driver_cash)
  → 'held'. Al dejar de estar entregado: pending/held → 'reversed';
  requested/paid → se deja y flag order_undelivered. Todo dentro de un bloque
  con exception: un fallo deja un WARNING y **nunca bloquea la entrega**.
- Borrado de un pedido por el admin (trigger `zz_partner_commission_on_delete`,
  BEFORE DELETE): pending/held → 'reversed'; requested/paid → flag
  order_deleted. La comisión se conserva sin pedido.
- RPC del comercial: `partner_activate(nombre, slug)` (uno por usuario, palabras
  reservadas), `partner_update_payout_data(titular, iban)` (ES + 22 cifras o
  forma genérica), `partner_claim_referral(slug)` (motivos: disabled,
  unknown_code —también si el comercial está bloqueado o sin usuario—,
  already_referred, own_link, has_orders, not_new; repetir con el mismo
  comercial devuelve ok), `partner_public(slug)` (anon: solo nombre de pila y
  activo), `partner_dashboard()`, `partner_clients()` (nombre de pila, sin ids
  ni contacto), `partner_commission_list(límite)`, `partner_request_payout()`
  (bloquea al comercial; exige activo, IBAN, ninguna abierta, 30 días desde la
  última pedida/pagada —las rechazadas no cuentan— y ≥ mínimo; mueve
  exactamente las comisiones sumadas).
- RPC del admin (comprueban `is_admin()` dentro): `partner_admin_list`,
  `partner_admin_payouts(estado)`, `partner_admin_resolve_payout(id, 'paid' |
  'rejected', nota)` (al rechazar, las de pedidos que ya no están entregados se
  anulan en vez de volver a pendientes), `partner_admin_set_status`,
  `partner_admin_release_commission(id, 'release' | 'reverse')` (reverse solo
  de pending/held), `partner_admin_commissions(comercial | null)`.
- Borrado de cuenta: el cliente sale de la cartera (cascade) y sus comisiones se
  conservan sin cliente; el comercial borrado queda sin usuario (inactivo).
- Hueco conocido: una comisión anulada por el admin revive si el pedido se
  "desentrega" y se vuelve a entregar (la regla de revivir no distingue quién
  la anuló).

## Web
- `/comercial/[slug]` público: guarda el código (cookie de primera parte 90 días
  + localStorage, es funcional, no publicidad) y lleva a la portada/registro con
  un aviso "Te invita X". `?ref=slug` en cualquier URL hace lo mismo (proxy.js).
- Tras iniciar sesión (AuthContext): si hay código guardado, llamar
  `partner_claim_referral` una vez y borrar el código.
- `(app)/partner`: activar perfil; panel (ganancias, disponible, pendiente,
  gráfica, cartera, comisiones, enlace + QR + WhatsApp, datos de cobro,
  solicitar cobro, historial). Entrada en los menús de cliente y conductor.
- `(app)/admin/partners`: comerciales, cartera y totales, solicitudes de cobro
  (aprobar/rechazar, CSV), porcentajes y reglas, bloquear comercial.
- Términos y privacidad: apartado del programa (borrador para revisar).
- robots: `/partner` privado; `/comercial/` no indexable.

## Móvil (parte 2)
Campo "código de invitación" en completar-perfil, fila "Gana con ClicyVoy" en
los perfiles y pantallas del comercial.

## Fuera de esta parte
Pago automático por Stripe; iOS; pedidos de invitado (hoy cerrados a anónimos).
