// Edge Function: confirm-tip
// Registra la propina SOLO tras verificar en Stripe que el cargo existe, está
// pagado y corresponde a este pedido — espejo exacto de confirm-payment: el
// móvil nunca escribe importes, y un client_secret inventado no cuela.
import { createClient } from "jsr:@supabase/supabase-js@2";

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

  let body: { order_id?: string; payment_intent_id?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (!body.order_id || !body.payment_intent_id) {
    return json({ error: "order_id y payment_intent_id son obligatorios" }, 400);
  }

  const { data: order } = await admin
    .from("transport_requests")
    .select("id, created_by_id, driver_id, tip_payment_intent_id")
    .eq("id", body.order_id)
    .single();
  if (!order) return json({ error: "Pedido no encontrado" }, 404);
  if (order.created_by_id !== caller.user.id) return json({ error: "No es tu pedido" }, 403);

  // El cargo REAL, contado por Stripe — no por el móvil.
  const res = await fetch(
    `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(body.payment_intent_id)}`,
    { headers: { Authorization: `Bearer ${stripeKey}` } },
  );
  const intent = await res.json();
  if (!res.ok) return json({ error: "No se pudo verificar el cargo" }, 502);

  if (
    intent.status !== "succeeded" ||
    intent.metadata?.order_id !== order.id ||
    intent.metadata?.kind !== "tip"
  ) {
    return json({ error: "El cargo no corresponde a una propina de este pedido" }, 400);
  }

  const tipEur = intent.amount_received / 100;
  const { error: updateError } = await admin
    .from("transport_requests")
    .update({ tip_amount: tipEur, tip_payment_intent_id: intent.id })
    .eq("id", order.id);
  if (updateError) return json({ error: "Cobrada pero no registrada; contacta con ClicyVoy" }, 500);

  // Stripe Connect: la propina (100 % del conductor) se le transfiere ya, si
  // tiene la cuenta de cobro activa. Nunca rompe la respuesta al cliente: si
  // falla, queda para pay-driver (botón de Finanzas) o para pagarla a mano.
  // Solo en la PRIMERA confirmación: si el cliente repite la llamada días
  // después, la propina pudo pagarse ya a mano y no se transfiere otra vez.
  if (!order.tip_payment_intent_id) {
    try {
      await transferTipToDriver(stripeKey, admin, order.id, order.driver_id, intent);
    } catch (e) {
      console.error("confirm-tip: transferencia de la propina:", (e as Error).message);
    }
  }

  return json({ ok: true, tip_amount: tipEur });
});

/**
 * Transfiere la propina al conductor. Es la MISMA lógica de propinas que
 * pay-driver (misma Idempotency-Key, misma búsqueda previa por transfer_group),
 * copiada aquí porque cada función se despliega como un único fichero
 * (scripts/deploy-function.mjs). Si se cambia una, cambiar la otra.
 */
// deno-lint-ignore no-explicit-any
async function transferTipToDriver(stripeKey: string, admin: any, orderId: string, driverId: string | null, intent: any) {
  if (!driverId) return;
  const auth = { Authorization: `Bearer ${stripeKey}` };

  const { data: fresh } = await admin
    .from("transport_requests")
    .select("status, tip_transfer_id")
    .eq("id", orderId)
    .single();
  if (!fresh || fresh.status !== "delivered" || fresh.tip_transfer_id) return;

  // Perfil del conductor: mismo criterio que fetchMyDriverProfile y que
  // pay-driver (email de login primero; respaldo por created_by_id).
  const { data: u } = await admin.auth.admin.getUserById(driverId);
  const email = String(u?.user?.email || "").trim().toLowerCase();
  // deno-lint-ignore no-explicit-any
  let profile: any = null;
  if (email) {
    const { data: byEmail } = await admin
      .from("driver_profiles")
      .select("id, email, stripe_account_id")
      .ilike("email", email.replace(/([\\%_])/g, "\\$1"))
      .order("created_date", { ascending: true })
      .limit(1);
    profile = byEmail?.[0] || null;
  }
  if (!profile) {
    const { data: prof } = await admin.from("profiles").select("role").eq("id", driverId).maybeSingle();
    const isStaff = prof?.role === "admin" || prof?.role === "staff";
    const { data: own } = await admin
      .from("driver_profiles")
      .select("id, email, stripe_account_id")
      .eq("created_by_id", driverId)
      .order("created_date", { ascending: true });
    // deno-lint-ignore no-explicit-any
    profile = (own || []).find((p: any) => (p.email ? p.email.trim().toLowerCase() === email : !isStaff)) || null;
  }
  const accountId = profile?.stripe_account_id;
  if (!accountId) return; // sin cuenta conectada: se paga a mano

  const acctRes = await fetch(`https://api.stripe.com/v1/accounts/${encodeURIComponent(accountId)}`, { headers: auth });
  const acct = await acctRes.json();
  if (!acctRes.ok) throw new Error(acct?.error?.message || "stripe accounts error");
  if (!(acct.payouts_enabled === true && acct.capabilities?.transfers === "active")) return;

  // Cargo de la propina con lo reembolsado descontado.
  const piRes = await fetch(
    `https://api.stripe.com/v1/payment_intents/${encodeURIComponent(intent.id)}?expand[]=latest_charge`,
    { headers: auth },
  );
  const pi = await piRes.json();
  if (!piRes.ok) throw new Error(pi?.error?.message || "stripe payment_intents error");
  const charge = pi.latest_charge;
  const cents = Number(pi.amount_received || 0) - Number(charge?.amount_refunded || 0);
  if (!charge?.id || !(cents > 0) || pi.currency !== "eur") return;

  const group = `order_${orderId}`;
  const listRes = await fetch(
    `https://api.stripe.com/v1/transfers?transfer_group=${encodeURIComponent(group)}&limit=100`,
    { headers: auth },
  );
  const list = await listRes.json();
  if (!listRes.ok) throw new Error(list?.error?.message || "stripe transfers list error");
  // deno-lint-ignore no-explicit-any
  let transfer = (list.data || []).find((t: any) =>
    !t.reversed && t.metadata?.kind === "tip" && t.metadata?.payment_intent === intent.id
  );

  if (!transfer) {
    const res = await fetch("https://api.stripe.com/v1/transfers", {
      method: "POST",
      headers: {
        ...auth,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `transfer_tip_${intent.id}`,
      },
      body: new URLSearchParams({
        amount: String(cents),
        currency: "eur",
        destination: accountId,
        transfer_group: group,
        source_transaction: charge.id,
        "metadata[order_id]": orderId,
        "metadata[kind]": "tip",
        "metadata[payment_intent]": intent.id,
        description: `ClicyVoy propina ${String(orderId).slice(0, 8)}`,
      }),
    });
    transfer = await res.json();
    if (!res.ok) throw new Error(transfer?.error?.message || "stripe transfer error");
  }

  const { error } = await admin
    .from("transport_requests")
    .update({
      tip_transfer_id: transfer.id,
      tip_transfer_amount: transfer.amount / 100,
      tip_transferred_at: new Date().toISOString(),
    })
    .eq("id", orderId)
    .is("tip_transfer_id", null);
  if (error) console.error("propina transferida pero no guardada:", orderId, transfer.id, error.message);
}
