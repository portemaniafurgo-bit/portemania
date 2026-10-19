# Cobros automáticos del conductor con Stripe Connect

Escrito el 19/10/2026. Migración `0027_stripe_connect.sql` y funciones
`stripe-connect-onboarding`, `stripe-connect-status` y `pay-driver` (más cambios
en `create-payment-intent` y `confirm-tip`). **Nada de esto está desplegado
todavía**: ver «Cómo se despliega».

---

## Qué cambia

- El cliente **paga igual que hoy**: con tarjeta, a la cuenta de Stripe de
  ClicyVoy, y puede pagar antes de que haya conductor.
- El conductor puede **conectar su cuenta bancaria** desde *Ganancias* (web y
  app). Lo hace en una pantalla de Stripe: ClicyVoy no ve su DNI ni su IBAN.
- Cuando el conductor marca un servicio **pagado con tarjeta** como entregado,
  ClicyVoy le **transfiere su parte automáticamente** (hoy el 85 %). Las
  **propinas con tarjeta** se le transfieren enteras en cuanto el cliente las da.
- En **Finanzas** el admin ve qué conductor tiene Stripe activo, qué servicios
  con tarjeta están **«Pagados automáticamente»** y cuáles siguen **«Pendientes
  de pagar a mano»**. El neto a liquidar **ya no incluye** lo que Stripe pagó.
- **El efectivo y el Bizum no cambian**: el conductor sigue debiendo la comisión
  y se liquida como siempre.
- Si el conductor **no ha conectado** su cuenta (o Stripe aún la revisa), no
  pasa nada: el servicio queda pendiente y se le paga a mano como hasta ahora.

## Cómo funciona por dentro

Modelo de Stripe **«cargos y transferencias separados»** (no *destination
charges*, porque el cliente puede pagar antes de que exista conductor):

1. **Cobro** (`create-payment-intent`, sin cambios de importe ni de clave de
   idempotencia): el PaymentIntent lleva ahora `transfer_group = order_<id>`.
2. **Alta del conductor** (`stripe-connect-onboarding`): crea la cuenta con la
   **API Accounts v2** (`POST /v2/core/accounts`; Stripe ya rechaza crear
   cuentas con v1): configuración `recipient` con la capacidad
   `stripe_balance.stripe_transfers`, panel `express`, comisiones y pérdidas a
   cargo de la plataforma (`application`), España, particular. El enlace de alta
   es un Account Link v2 (`POST /v2/core/account_links`, `account_onboarding`).
   Todas las llamadas v2 llevan `Stripe-Version: 2026-09-30.endive` y cuerpo
   JSON. Las URLs de vuelta solo pueden ser `clicyvoy.es`,
   `www.clicyvoy.es`, `clicyvoy.vercel.app`, `PUBLIC_SITE_URL` (secreto
   opcional), `localhost:3000` con claves de prueba, o el esquema de la app
   `clicyvoy://`.
3. **Estado** (`stripe-connect-status`): lee la cuenta v2
   (`GET /v2/core/accounts/{id}` con `include` de `configuration.recipient` y
   `requirements`) y guarda si puede recibir dinero (capacidad
   `stripe_transfers` activa y, si Stripe la informa, `payouts` activa) y si ya
   no le falta nada por rellenar. Con `dashboard: true`, y solo para el propio
   conductor, da el enlace a su panel Express (sigue siendo
   `/v1/accounts/{id}/login_links`, que acepta cuentas v2). Sin webhooks: se
   consulta al volver de Stripe y al abrir *Ganancias*.
4. **Pago** (`pay-driver`): para un pedido **entregado, con tarjeta, pagado y sin
   transferencia previa**, con el conductor **activo en Stripe**:
   - importe = lo **realmente cobrado** según Stripe (`amount_received` menos lo
     reembolsado) × (100 − comisión) / 100, redondeado al céntimo; la comisión se
     lee de *Ajustes → tarifas* en el servidor;
   - el estado de la cuenta se comprueba igual que en el punto 3 (v2);
   - transferencia **v1** (`POST /v1/transfers`, `destination` = el `acct_` de la
     cuenta v2: la capacidad `stripe_transfers` existe justo para recibir
     `/v1/transfers`) con `source_transaction` = el cargo del cliente (Stripe la
     ejecuta cuando ese dinero está disponible, nunca adelanta saldo),
     `Idempotency-Key = transfer_order_<id>`;
   - se guarda `driver_transfer_id`, `driver_transfer_amount`,
     `driver_transferred_at` en el pedido.
   - Propina: el 100 % del cargo de propina, clave `transfer_tip_<pi>`, y se
     guarda `tip_transfer_id` / `tip_transfer_amount` / `tip_transferred_at`.
5. **Cuándo se llama `pay-driver`**: la web y la app, en segundo plano, justo
   después de marcar entregado (si falla, no bloquea la entrega); `confirm-tip`
   transfiere la propina en el momento; y el staff con **«Pagar por Stripe»** en
   Finanzas.

### Cómo se evita pagar dos veces

- Con `driver_transfer_id` relleno, `pay-driver` no vuelve a pagar y Finanzas
  saca ese servicio del neto a liquidar a mano.
- Clave de idempotencia fija por pedido y por propina, y antes de crear una
  transferencia se busca en Stripe si ya existe una de ese pedido (por si se
  hizo en Stripe pero no llegó a guardarse): si existe, se reutiliza.
- Nadie puede escribir esas columnas desde la web o la app (ni el staff): solo
  las funciones del servidor. Lo garantizan los triggers de la migración 0027.
- El **conductor** solo puede disparar el pago de servicios entregados en las
  **últimas 24 horas** (la llamada automática llega segundos después de
  entregar). Las 24 h se cuentan desde `delivered_stamped_at`, que sella el
  servidor la primera vez que el pedido pasa a entregado y nadie puede
  reescribir (la hora de entrega visible, `delivery_time`, la escribe el propio
  conductor y no vale para esto). Lo antiguo pudo pagarse ya a mano; para eso
  está el botón del staff.
- La propina se transfiere solo en la **primera** confirmación del cliente.
- ⚠️ La única forma de pagar dos veces es humana: pagar a mano un servicio y
  luego pulsar «Pagar por Stripe» en él. **Si el conductor tiene Stripe activo,
  usa el botón en vez de pagarle a mano.**

## El dinero, con un ejemplo de 50 €

Servicio de **50 €** pagado con tarjeta europea, comisión del **15 %**:

| Concepto | Importe |
|---|---|
| El cliente paga | 50,00 € |
| Comisión de Stripe por el cobro (la paga ClicyVoy; tarjeta UE ≈ 1,5 % + 0,25 €) | ≈ −1,00 € |
| Transferencia al conductor (85 % de 50 €) | −42,50 € |
| Coste de Connect por el pago al banco del conductor (≈ 0,25 % + 0,10 €) | ≈ −0,21 € |
| **Le queda a ClicyVoy** | **≈ 6,29 €** |

Además, Stripe cobra a la plataforma unos **2 € al mes por cada conductor que
reciba dinero ese mes** (cuentas Express activas). Las tarifas son orientativas:
comprobar las vigentes en stripe.com/es/connect/pricing.

Una **propina de 5 €** llega entera al conductor (5,00 €); la comisión de Stripe
de ese cobro (≈ 0,33 €) la paga ClicyVoy.

El conductor recibe el dinero en su banco según el calendario de pagos de su
cuenta de Stripe (por defecto, automático; el primer pago a una cuenta nueva
suele tardar unos días más).

**Devoluciones:** si se devuelve un cobro a un cliente después de haber pagado al
conductor, Stripe **no** recupera solo lo transferido. Hay que hacerlo a mano en
Stripe → *Connect* → la transferencia → **Revertir**. Como plataforma, ClicyVoy
responde de las pérdidas (contracargos incluidos).

## Lo que el dueño tiene que configurar en Stripe

Primero en **modo de prueba**, y luego repetirlo en **modo live**:

1. Stripe → **Connect** → *Empezar*. Tipo de plataforma: **marketplace /
   plataforma**. Cuentas **Express**. Responsable de las comisiones de Stripe y
   de las pérdidas: **la plataforma**.
2. *Configuración → Connect → Marca*: nombre **ClicyVoy**, icono y color (es lo
   que el conductor ve en la pantalla de alta y en su panel).
3. *Configuración → Connect → Países*: que **España** esté permitido.
4. *Configuración → Connect → Panel Express*: dejarlo activado (el botón «Ver mis
   pagos en Stripe» lo abre).
5. No hay que crear webhooks.

## Pasar a claves live

Son los mismos tres sitios de siempre (ver también `docs/PLAY-STORE.md` §9):

| Dónde | Variable | Cambio |
|---|---|---|
| Supabase → Edge Functions → secretos | `STRIPE_SECRET_KEY` | `sk_live_…` |
| Vercel → proyecto de la web | `NEXT_PUBLIC_STRIPE_PUBLIC_KEY` | `pk_live_…` (y redeploy) |
| App móvil | `EXPO_PUBLIC_STRIPE_PUBLIC_KEY` (valor por defecto en `mobile/lib/payments.js`) | `pk_live_…` + **build nueva** |

⚠️ **Las cuentas de conductor creadas en modo prueba no existen en live.** Al
cambiar las claves hay que borrar las de prueba de la base de datos (escritura en
producción: solo con autorización de Luis) y cada conductor vuelve a pulsar
«Conectar mi cuenta bancaria con Stripe»:

```sql
update public.driver_profiles
   set stripe_account_id = null,
       stripe_payouts_enabled = false,
       stripe_details_submitted = false
 where stripe_account_id is not null;
```

Las transferencias de prueba que queden en pedidos de prueba
(`driver_transfer_id`) no afectan a los pedidos reales.

> Escrituras en producción (secretos, variables de Vercel, SQL) **solo con
> autorización explícita de Luis**, con vista previa antes y comprobación por
> lectura después.

## Cómo se despliega

En este orden (la migración ANTES de las funciones: `confirm-tip` y `pay-driver`
usan las columnas nuevas y fallarían sin ellas):

1. Activar Connect en Stripe (modo prueba), ver arriba.
2. Migración:
   ```bash
   SUPABASE_PAT=sbp_xxx node scripts/apply-sql.mjs supabase/migrations/0027_stripe_connect.sql
   ```
3. Funciones (todas con JWT, sin `--public`):
   ```bash
   SUPABASE_PAT=sbp_xxx node scripts/deploy-function.mjs stripe-connect-onboarding
   SUPABASE_PAT=sbp_xxx node scripts/deploy-function.mjs stripe-connect-status
   SUPABASE_PAT=sbp_xxx node scripts/deploy-function.mjs pay-driver
   SUPABASE_PAT=sbp_xxx node scripts/deploy-function.mjs confirm-tip
   SUPABASE_PAT=sbp_xxx node scripts/deploy-function.mjs create-payment-intent
   ```
   Cada función es **un único fichero** (así sube `deploy-function.mjs`): por eso
   la búsqueda del perfil del conductor y la transferencia de propinas están
   copiadas en varias funciones. Si se cambia una, cambiar las otras.
   Verificar el arranque llamando a cada una tras desplegarla.
4. Opcional: secreto `PUBLIC_SITE_URL` en Supabase si la web vive en otro dominio.
5. Web: push a `master` (Vercel despliega solo). Incluye la página pública
   `/stripe-vuelta`, por la que la app vuelve de Stripe.
6. App: solo cambia JavaScript (usa `expo-web-browser`, que ya estaba), así que
   basta una actualización OTA:
   ```bash
   cd mobile
   npx eas-cli@latest update --branch production --message "Cobros automaticos con Stripe"
   ```

## Prueba completa en modo de prueba

- [ ] Con una cuenta de **conductor**, *Ganancias* → «Conectar mi cuenta bancaria
      con Stripe». En la pantalla de Stripe usar sus **datos de prueba** (Stripe
      los ofrece en pantalla: teléfono y código SMS de prueba, IBAN de prueba
      `ES0700120345030000067890`, fecha de nacimiento `01/01/1901`).
- [ ] Al volver, la tarjeta dice **«Cobros automáticos activos»** (si dice
      «Stripe está revisando tus datos», pulsar «Comprobar de nuevo» al rato).
- [ ] «Ver mis pagos en Stripe» abre el panel Express del conductor.
- [ ] Con una cuenta de **cliente**, crear un pedido y pagarlo con la tarjeta
      `4242 4242 4242 4242` (o `4000 0000 0000 0077` para que el dinero esté
      disponible al momento y la transferencia no quede pendiente).
- [ ] El conductor acepta, recorre las fases y marca **entregado**.
- [ ] En Stripe (modo prueba) → *Pagos* → ese pago → aparece la
      **transferencia** al conductor por el 85 %. En *Connect* → la cuenta del
      conductor → su saldo.
- [ ] En **Finanzas** el servicio sale como «Pagado automáticamente · 42,50 €»
      (para 50 €) y el neto a liquidar a mano **no** lo incluye.
- [ ] Pulsar «Pagar por Stripe» en ese servicio no aparece (ya pagado); en otro
      pendiente, pulsarlo dos veces: Stripe muestra **una sola** transferencia.
- [ ] El cliente da una **propina** de 2 €: aparece una transferencia de 2,00 €
      al conductor y Finanzas la marca «Propina pagada por Stripe».
- [ ] Con un conductor **sin** Stripe conectado: entregar un servicio con
      tarjeta → queda «Pendiente de pagar a mano»; el botón avisa «El conductor
      no tiene los cobros automáticos activos».
- [ ] Un servicio en **efectivo**: Finanzas lo trata igual que antes.
- [ ] Repetir el alta y la entrega desde la **app** (Ganancias → Conectar): al
      terminar en Stripe, la app vuelve sola (o con el botón «Volver a la app»).

## Límites conocidos

- Los servicios entregados **antes** de que el conductor conectara Stripe no se
  pagan solos: se liquidan a mano (o el staff pulsa «Pagar por Stripe» si aún no
  se le han pagado). Los entregados antes de aplicar la migración no tienen sello
  de entrega del servidor: solo el staff puede pagarlos por Stripe.
- El identificador de la cuenta Stripe del conductor (`acct_…`) es visible para
  el cliente que tiene asignado a ese conductor (la política de lectura de
  `driver_profiles` es por fila). No es un secreto: sin la clave secreta de
  ClicyVoy no sirve para nada.
- Sin webhooks: si Stripe desactiva una cuenta, se nota en la siguiente consulta
  (al abrir *Ganancias* o al intentar pagar), no al instante.
