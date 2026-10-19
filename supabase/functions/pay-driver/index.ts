// Edge Function: pay-driver
// Paga al conductor, por Stripe Connect, lo que le corresponde de un servicio
// pagado con tarjeta: (100 − comisión) % del importe REALMENTE cobrado, y el
// 100 % de la propina con tarjeta si la hay.
//
// La llaman, sin bloquear nada, la web y la app justo después de marcar el
// servicio como entregado; y el staff desde Finanzas («Pagar por Stripe»).
// Autoriza: el conductor asignado al pedido (solo servicios entregados en las
// últimas 24 h, ver DRIVER_WINDOW_HOURS) o el staff (cualquiera).
//
// Reglas de dinero (lo más importante: NUNCA pagar dos veces):
//  · Solo pedidos 'delivered', con tarjeta, pagados y sin driver_transfer_id.
//  · El importe sale del PaymentIntent de Stripe (amount_received menos lo
//    reembolsado), no de la BD; la comisión, de app_settings en el servidor.
//  · Idempotency-Key fija por pedido/propina, y antes de transferir se busca
//    en Stripe si ya existe una transferencia de ese pedido (por si se guardó
//    en Stripe pero no en la BD): si existe, se reutiliza y no se crea otra.
//  · source_transaction = el cargo del cliente: Stripe solo mueve el dinero
//    cuando ese cobro está disponible, nunca adelanta saldo de la plataforma.
// Si el conductor no tiene la cuenta conectada y activa, devuelve
// { ok:false, reason:'driver_not_connected' } sin error: se paga a mano.
import { createClient } from "jsr:@supabase/supabase-js@2";

// deno-lint-ignore no-explicit-any
type Db = any;

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

// Ventana en la que el PROPIO conductor puede disparar su pago (ver abajo).
const DRIVER_WINDOW_HOURS = 24;

// deno-lint-ignore no-explicit-any
type StripeResult = { ok: boolean; data: any };

async function stripe(
  key: string,
  method: "GET" | "POST",
  path: string,
  params?: URLSearchParams,
  idempotencyKey?: string,
): Promise<StripeResult> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`https://api.stripe.com/v1/${path}`, { method, headers, body: params });
  return { ok: res.ok, data: await res.json() };
}

async function callerIsStaff(jwt: string): Promise<boolean> {
  const asCaller = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } },
    auth: { persistSession: false },
  });
  const { data, error } = await asCaller.rpc("is_staff");
  if (error) {
    console.error("is_staff error:", error.message);
    return false;
  }
  return data === true;
}

/**
 * Perfil de conductor de un usuario — MISMO criterio que fetchMyDriverProfile
 * (src/lib/driverProfile.js y mobile/lib/driverProfile.js): primero por email
 * de login (fila más antigua) y, solo como respaldo, por created_by_id
 * descartando filas con el email de otra persona. Copiado en cada función
 * porque se despliegan como un único fichero (scripts/deploy-function.mjs).
 */
async function findDriverProfile(admin: Db, userId: string) {
  const cols = "id, email, stripe_account_id";
  const { data: u } = await admin.auth.admin.getUserById(userId);
  const email = String(u?.user?.email || "").trim().toLowerCase();
  if (email) {
    const pattern = email.replace(/([\\%_])/g, "\\$1");
    const { data: byEmail } = await admin
      .from("driver_profiles")
      .select(cols)
      .ilike("email", pattern)
      .order("created_date", { ascending: true })
      .limit(1);
    if (byEmail?.[0]) return byEmail[0];
  }
  const { data: prof } = await admin.from("profiles").select("role").eq("id", userId).maybeSingle();
  const isStaff = prof?.role === "admin" || prof?.role === "staff";
  const { data: own } = await admin
    .from("driver_profiles")
    .select(cols)
    .eq("created_by_id", userId)
    .order("created_date", { ascending: true });
  // deno-lint-ignore no-explicit-any
  return (own || []).find((p: any) => (p.email ? p.email.trim().toLowerCase() === email : !isStaff)) || null;
}

// API v2 de Stripe: cabecera Stripe-Version OBLIGATORIA («All API requests to
// the API /v2 namespace must include the Stripe-Version header»,
// https://docs.stripe.com/api-v2-overview.md). Versión tomada de los ejemplos de
// https://docs.stripe.com/api/v2/core/accounts/retrieve.md.
const STRIPE_V2_VERSION = "2026-09-30.endive";

/**
 * Estado de la cuenta de cobro (Accounts v2), sin webhooks.
 * GET /v2/core/accounts/{id}?include[0]=configuration.recipient&include[1]=requirements
 * (https://docs.stripe.com/api/v2/core/accounts/retrieve.md; en v2 lo que no se
 * pide con include llega a null, y los arrays de include van con índice).
 *  · enabled: configuration.recipient.capabilities.stripe_balance.stripe_transfers.status
 *    === "active" («Enables this Account to receive /v1/transfers into their
 *    Stripe Balance») y, SI Stripe informa
 *    configuration.recipient.capabilities.stripe_balance.payouts, que su status
 *    también sea "active" (el dinero puede salir a su banco). Ese campo es
 *    nullable en el objeto y no se puede pedir al crear la configuración
 *    recipient, así que si viene null no bloquea.
 *  · submitted: v2 no tiene details_submitted. Se da por enviado cuando ninguna
 *    requirements.entries espera al conductor (awaiting_action_from "user") con
 *    minimum_deadline.status "currently_due" o "past_due".
 */
async function fetchAccountV2(
  key: string,
  accountId: string,
): Promise<{ ok: true; enabled: boolean; submitted: boolean } | { ok: false; error: string }> {
  const res = await fetch(
    `https://api.stripe.com/v2/core/accounts/${encodeURIComponent(accountId)}` +
      "?include[0]=configuration.recipient&include[1]=requirements",
    { headers: { Authorization: `Bearer ${key}`, "Stripe-Version": STRIPE_V2_VERSION } },
  );
  const account = await res.json();
  if (!res.ok) return { ok: false, error: account?.error?.message || "stripe v2 accounts error" };
  const balance = account?.configuration?.recipient?.capabilities?.stripe_balance;
  const transfersActive = balance?.stripe_transfers?.status === "active";
  const payoutsOk = balance?.payouts == null || balance.payouts.status === "active";
  // deno-lint-ignore no-explicit-any
  const pendingOnUser = (account?.requirements?.entries || []).some((e: any) =>
    e?.awaiting_action_from === "user" &&
    (e?.minimum_deadline?.status === "currently_due" || e?.minimum_deadline?.status === "past_due")
  );
  return { ok: true, enabled: transfersActive && payoutsOk, submitted: !pendingOnUser };
}

/** Cargo cobrado de un PaymentIntent: importe neto (menos reembolsos) y el id del cargo. */
async function chargedAmount(
  key: string,
  intentId: string,
  orderId: string,
  kind: "order" | "tip",
): Promise<{ cents: number; chargeId: string } | { error: string }> {
  const r = await stripe(
    key,
    "GET",
    `payment_intents/${encodeURIComponent(intentId)}?expand[]=latest_charge`,
  );
  if (!r.ok) return { error: "stripe_error" };
  const intent = r.data;
  if (intent.status !== "succeeded") return { error: "payment_not_succeeded" };
  if (intent.metadata?.order_id !== orderId) return { error: "payment_mismatch" };
  const isTip = intent.metadata?.kind === "tip";
  if ((kind === "tip") !== isTip) return { error: "payment_mismatch" };
  if (intent.currency !== "eur") return { error: "currency_mismatch" };
  const charge = intent.latest_charge;
  if (!charge?.id) return { error: "no_charge" };
  const cents = Number(intent.amount_received || 0) - Number(charge.amount_refunded || 0);
  if (!(cents > 0)) return { error: "refunded" };
  return { cents, chargeId: charge.id };
}

/** Transferencia ya existente en Stripe para este pedido/propina (y no revertida). */
async function existingTransfer(
  key: string,
  group: string,
  match: (t: any) => boolean,
): Promise<any | null> {
  const r = await stripe(key, "GET", `transfers?transfer_group=${encodeURIComponent(group)}&limit=100`);
  if (!r.ok) throw new Error(r.data?.error?.message || "stripe transfers list error");
  return (r.data?.data || []).find((t: any) => !t.reversed && match(t)) || null;
}

type Part = { status: "paid" | "already_paid" | "skipped" | "error"; reason?: string; amount?: number; transfer_id?: string };

async function payOrderPart(
  key: string,
  admin: Db,
  order: any,
  destination: string,
  commissionPct: number,
): Promise<Part> {
  if (order.driver_transfer_id) return { status: "already_paid", transfer_id: order.driver_transfer_id };
  if (order.payment_method !== "card") return { status: "skipped", reason: "not_card" };
  if (order.payment_status !== "paid") return { status: "skipped", reason: "not_paid" };
  if (!order.stripe_session_id) return { status: "skipped", reason: "no_payment_intent" };

  const charged = await chargedAmount(key, order.stripe_session_id, order.id, "order");
  if ("error" in charged) return { status: "error", reason: charged.error };

  const cents = Math.round((charged.cents * (100 - commissionPct)) / 100);
  if (!(cents > 0)) return { status: "skipped", reason: "zero_amount" };

  const group = `order_${order.id}`;
  let transfer = await existingTransfer(
    key,
    group,
    (t) => t.metadata?.order_id === order.id && t.metadata?.kind === "order",
  );
  // Las transferencias siguen en v1 con destination = el acct_ de la cuenta v2:
  // la capacidad recipient stripe_balance.stripe_transfers «Enables this
  // Account to receive /v1/transfers into their Stripe Balance»
  // (https://docs.stripe.com/api/v2/core/accounts/create.md?query=configuration),
  // y «you can still pass the ID of a v2 Account to an Accounts v1 API endpoint»
  // (https://docs.stripe.com/connect/accounts-v2.md).
  if (!transfer) {
    const r = await stripe(
      key,
      "POST",
      "transfers",
      new URLSearchParams({
        amount: String(cents),
        currency: "eur",
        destination,
        transfer_group: group,
        source_transaction: charged.chargeId,
        "metadata[order_id]": order.id,
        "metadata[kind]": "order",
        "metadata[commission_pct]": String(commissionPct),
        description: `ClicyVoy servicio ${String(order.id).slice(0, 8)}`,
      }),
      `transfer_order_${order.id}`,
    );
    if (!r.ok) {
      console.error("stripe transfer error (order):", r.data?.error?.message);
      return { status: "error", reason: "stripe_error" };
    }
    transfer = r.data;
  }

  // Condicionado a que siga vacío: si otra llamada lo guardó a la vez, no se pisa.
  const { error } = await admin
    .from("transport_requests")
    .update({
      driver_transfer_id: transfer.id,
      driver_transfer_amount: transfer.amount / 100,
      driver_transferred_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .is("driver_transfer_id", null);
  if (error) {
    // La transferencia está hecha en Stripe; la próxima llamada la encontrará
    // por transfer_group y la guardará sin crear otra.
    console.error("transferencia hecha pero no guardada:", order.id, transfer.id, error.message);
  }
  return { status: "paid", amount: transfer.amount / 100, transfer_id: transfer.id };
}

async function payTipPart(
  key: string,
  admin: Db,
  order: any,
  destination: string,
): Promise<Part> {
  if (order.tip_transfer_id) return { status: "already_paid", transfer_id: order.tip_transfer_id };
  if (!order.tip_payment_intent_id) return { status: "skipped", reason: "no_card_tip" };

  const charged = await chargedAmount(key, order.tip_payment_intent_id, order.id, "tip");
  if ("error" in charged) return { status: "error", reason: charged.error };

  const group = `order_${order.id}`;
  let transfer = await existingTransfer(
    key,
    group,
    (t) => t.metadata?.kind === "tip" && t.metadata?.payment_intent === order.tip_payment_intent_id,
  );
  if (!transfer) {
    const r = await stripe(
      key,
      "POST",
      "transfers",
      new URLSearchParams({
        amount: String(charged.cents),
        currency: "eur",
        destination,
        transfer_group: group,
        source_transaction: charged.chargeId,
        "metadata[order_id]": order.id,
        "metadata[kind]": "tip",
        "metadata[payment_intent]": order.tip_payment_intent_id,
        description: `ClicyVoy propina ${String(order.id).slice(0, 8)}`,
      }),
      `transfer_tip_${order.tip_payment_intent_id}`,
    );
    if (!r.ok) {
      console.error("stripe transfer error (tip):", r.data?.error?.message);
      return { status: "error", reason: "stripe_error" };
    }
    transfer = r.data;
  }

  const { error } = await admin
    .from("transport_requests")
    .update({
      tip_transfer_id: transfer.id,
      tip_transfer_amount: transfer.amount / 100,
      tip_transferred_at: new Date().toISOString(),
    })
    .eq("id", order.id)
    .is("tip_transfer_id", null);
  if (error) console.error("propina transferida pero no guardada:", order.id, transfer.id, error.message);
  return { status: "paid", amount: transfer.amount / 100, transfer_id: transfer.id };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) return json({ error: "not_configured" }, 200);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
  const { data: caller } = await admin.auth.getUser(jwt);
  if (!caller?.user) return json({ error: "No autenticado" }, 401);

  let body: { order_id?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (!body.order_id) return json({ error: "order_id requerido" }, 400);

  const { data: order } = await admin
    .from("transport_requests")
    .select(
      "id, status, driver_id, delivered_stamped_at, payment_method, payment_status, stripe_session_id, driver_transfer_id, tip_payment_intent_id, tip_transfer_id",
    )
    .eq("id", body.order_id)
    .single();
  if (!order) return json({ error: "Pedido no encontrado" }, 404);
  const isStaff = await callerIsStaff(jwt);
  if (order.driver_id !== caller.user.id && !isStaff) {
    return json({ error: "No autorizado" }, 403);
  }
  if (order.status !== "delivered") return json({ ok: false, reason: "not_delivered" });
  if (!order.driver_id) return json({ ok: false, reason: "no_driver" });

  // Servicios entregados ANTES de activar los pagos automáticos (sin el sello
  // de la 0027): pudieron liquidarse ya a mano. Nunca se pagan por Stripe, ni
  // siquiera desde Finanzas, para no pagar dos veces.
  if (!order.delivered_stamped_at) return json({ ok: false, reason: "before_auto_payouts" });

  // El conductor solo puede disparar el pago de un servicio RECIÉN entregado
  // (la llamada automática llega segundos después). Lo antiguo pudo pagarse ya
  // a mano en una liquidación: pagarlo ahora por Stripe sería pagar dos veces.
  // Para lo antiguo está el botón del staff en Finanzas, que decide a sabiendas.
  // Se mide con delivered_stamped_at (lo sella un trigger de la 0027 y nadie
  // lo puede reescribir), no con delivery_time, que escribe el propio conductor.
  if (!isStaff) {
    const deliveredAt = order.delivered_stamped_at ? new Date(order.delivered_stamped_at).getTime() : NaN;
    if (!Number.isFinite(deliveredAt) || Date.now() - deliveredAt > DRIVER_WINDOW_HOURS * 3600_000) {
      return json({ ok: false, reason: "too_old_for_driver" });
    }
  }

  const orderDue =
    !order.driver_transfer_id &&
    order.payment_method === "card" &&
    order.payment_status === "paid" &&
    !!order.stripe_session_id;
  const tipDue = !order.tip_transfer_id && !!order.tip_payment_intent_id;
  if (!orderDue && !tipDue) {
    return json({
      ok: true,
      nothing_to_pay: true,
      order: order.driver_transfer_id ? { status: "already_paid", transfer_id: order.driver_transfer_id } : { status: "skipped" },
      tip: order.tip_transfer_id ? { status: "already_paid", transfer_id: order.tip_transfer_id } : { status: "skipped" },
    });
  }

  // Cuenta del conductor: se comprueba EN STRIPE, no se fía de la BD.
  const profile = await findDriverProfile(admin, order.driver_id);
  if (!profile?.stripe_account_id) return json({ ok: false, reason: "driver_not_connected" });

  const acct = await fetchAccountV2(stripeKey, profile.stripe_account_id);
  if (!acct.ok) {
    console.error("stripe v2 accounts error:", acct.error);
    return json({ ok: false, reason: "stripe_error" });
  }
  const enabled = acct.enabled;
  await admin
    .from("driver_profiles")
    .update({ stripe_payouts_enabled: enabled, stripe_details_submitted: acct.submitted })
    .eq("id", profile.id);
  if (!enabled) return json({ ok: false, reason: "driver_not_connected" });

  // Comisión vigente, leída en el servidor (Admin → Ajustes → tarifas).
  const { data: setting } = await admin.from("app_settings").select("value").eq("key", "tariffs").maybeSingle();
  const pctRaw = setting?.value?.commission_pct;
  const commissionPct = pctRaw == null ? 15 : Number(pctRaw);
  if (!Number.isFinite(commissionPct) || commissionPct < 0 || commissionPct > 100) {
    console.error("commission_pct no válido:", pctRaw);
    return json({ ok: false, reason: "invalid_commission" });
  }

  let orderPart: Part;
  let tipPart: Part;
  try {
    orderPart = await payOrderPart(stripeKey, admin, order, profile.stripe_account_id, commissionPct);
  } catch (e) {
    console.error("pay-driver order:", (e as Error).message);
    orderPart = { status: "error", reason: "stripe_error" };
  }
  try {
    tipPart = await payTipPart(stripeKey, admin, order, profile.stripe_account_id);
  } catch (e) {
    console.error("pay-driver tip:", (e as Error).message);
    tipPart = { status: "error", reason: "stripe_error" };
  }

  const ok = orderPart.status !== "error" && tipPart.status !== "error";
  return json({ ok, order: orderPart, tip: tipPart });
});
