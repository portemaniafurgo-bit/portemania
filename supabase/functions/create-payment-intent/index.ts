// Edge Function: create-payment-intent
// Crea el cargo real en Stripe (PaymentIntent) para un pedido del usuario
// autenticado. El cliente lo confirma con stripe.confirmCardPayment.
// El IMPORTE se recalcula en el servidor desde las tarifas (app_settings) —
// nunca se confía en el estimated_price que manda el cliente.
// Requiere el secreto STRIPE_SECRET_KEY; si no está, devuelve not_configured.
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

  let body: { order_id?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (!body.order_id) return json({ error: "order_id requerido" }, 400);

  const { data: order } = await admin
    .from("transport_requests")
    .select("*")
    .eq("id", body.order_id)
    .single();
  if (!order) return json({ error: "Pedido no encontrado" }, 404);
  if (order.created_by_id !== caller.user.id) return json({ error: "No es tu pedido" }, 403);
  if (order.payment_status === "paid") return json({ error: "Ya está pagado" }, 400);
  if (order.status === "cancelled") return json({ error: "El pedido está cancelado" }, 400);

  // Importe a cobrar, en este orden de autoridad:
  //  1) final_price — el PRECIO PACTADO en la negociación (solo lo escriben
  //     las RPCs security definer de la migración 0014 o el staff; el cliente
  //     no puede fijarlo) o corregido por el staff.
  //  2) compute_quote — la MISMA función que fija el precio al crear el pedido
  //     (migración 0010), PERO nunca por encima del estimated_price que el
  //     cliente vio al pedir: si las tarifas suben entre la creación y el
  //     pago, se cobra lo mostrado (min de ambos). Si el estimado falta o no
  //     es válido, se cobra compute_quote como antes.
  let amount: number;
  if (order.final_price != null && Number(order.final_price) > 0) {
    amount = Math.round(Number(order.final_price) * 100);
  } else {
    const { data: quote, error: quoteError } = await admin.rpc("compute_quote", { payload: order });
    if (quoteError) {
      console.error("compute_quote error:", quoteError.message);
      return json({ error: "No se pudo calcular el importe" }, 500);
    }
    amount = Math.round(Number(quote?.total) * 100);
    const shown = order.estimated_price != null ? Math.round(Number(order.estimated_price) * 100) : NaN;
    if (Number.isFinite(shown) && shown > 0 && (!Number.isFinite(amount) || shown < amount)) {
      amount = shown;
    }
  }
  if (!Number.isFinite(amount) || amount < 50) return json({ error: "Importe no válido" }, 400);

  const params = new URLSearchParams({
    amount: String(amount),
    currency: "eur",
    "automatic_payment_methods[enabled]": "true",
    "automatic_payment_methods[allow_redirects]": "never",
    "metadata[order_id]": order.id,
    "metadata[client_name]": order.client_name || "",
    description: `ClicyVoy pedido ${String(order.id).slice(0, 8)}`,
    // Stripe Connect (cargos y transferencias separados): agrupa este cobro con
    // la transferencia al conductor que hará pay-driver al entregar.
    transfer_group: `order_${order.id}`,
  });
  // Idempotencia por pedido E importe: reintentos no duplican cargos, y si
  // el importe cambió (negociación posterior a un intento previo) Stripe
  // no rechaza la clave por parámetros distintos.
  const idempotencyKey = `order_${order.id}_${amount}`;
  const createIntent = (key: string) =>
    fetch("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": key,
      },
      body: params,
    });
  let res = await createIntent(idempotencyKey);
  let intent = await res.json();
  // Transición a Stripe Connect: un intento creado en las 24 h ANTERIORES al
  // despliegue (misma clave, sin transfer_group) hace que Stripe rechace la
  // clave con un 400 por parámetros distintos. Solo en ese caso se reintenta
  // UNA vez con una clave hermana (el intento viejo nunca se confirmó: no hay
  // doble cargo). Un 409 (la misma clave en curso, doble pulsación) NO se
  // reintenta: ahí sí podría haber dos cargos.
  if (res.status === 400 && intent?.error?.type === "idempotency_error") {
    res = await createIntent(`${idempotencyKey}_tg`);
    intent = await res.json();
  }
  if (!res.ok) {
    console.error("stripe error:", intent?.error?.message);
    return json({ error: intent?.error?.message || "Error de Stripe" }, 502);
  }

  return json({ client_secret: intent.client_secret, intent_id: intent.id, amount });
});
