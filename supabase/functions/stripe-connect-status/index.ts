// Edge Function: stripe-connect-status
// Estado de la cuenta de cobro (Stripe Connect Express) de un conductor.
// Lo pide el propio conductor al volver de Stripe, o el staff para cualquier
// conductor (body.driver_user_id). Consulta la cuenta en Stripe —la fuente de
// verdad, sin webhooks— y guarda en driver_profiles:
//   · stripe_payouts_enabled   = payouts_enabled && capabilities.transfers === 'active'
//   · stripe_details_submitted = details_submitted
// Con body.dashboard = true y SOLO para el propio conductor, devuelve además
// un enlace de un solo uso a su panel Express de Stripe (pagos, IBAN…).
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

// is_staff() de la BD (migración 0001), evaluado con la sesión del llamante:
// la misma regla que usan todas las políticas RLS, sin copiarla aquí.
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
// deno-lint-ignore no-explicit-any
async function findDriverProfile(admin: any, userId: string) {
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

  let body: { driver_user_id?: string; dashboard?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    // Cuerpo vacío: estado del propio conductor.
  }

  const driverUserId = body.driver_user_id || caller.user.id;
  const isSelf = driverUserId === caller.user.id;
  if (!isSelf && !(await callerIsStaff(jwt))) return json({ error: "No autorizado" }, 403);

  const profile = await findDriverProfile(admin, driverUserId);
  if (!profile) return json({ error: "No es un conductor" }, 404);

  if (!profile.stripe_account_id) {
    return json({ connected: false, details_submitted: false, payouts_enabled: false });
  }

  const res = await fetch(
    `https://api.stripe.com/v1/accounts/${encodeURIComponent(profile.stripe_account_id)}`,
    { headers: { Authorization: `Bearer ${stripeKey}` } },
  );
  const account = await res.json();
  if (!res.ok) {
    console.error("stripe accounts error:", account?.error?.message);
    return json({ error: "No se pudo consultar Stripe" }, 502);
  }

  const payoutsEnabled = account.payouts_enabled === true && account.capabilities?.transfers === "active";
  const detailsSubmitted = account.details_submitted === true;

  const { error: upError } = await admin
    .from("driver_profiles")
    .update({ stripe_payouts_enabled: payoutsEnabled, stripe_details_submitted: detailsSubmitted })
    .eq("id", profile.id);
  if (upError) console.error("no se pudo guardar el estado de Stripe:", upError.message);

  let dashboardUrl: string | null = null;
  // El enlace al panel abre la cuenta del conductor SIN contraseña: solo para él.
  if (body.dashboard === true && isSelf && detailsSubmitted) {
    const link = await fetch(
      `https://api.stripe.com/v1/accounts/${encodeURIComponent(profile.stripe_account_id)}/login_links`,
      { method: "POST", headers: { Authorization: `Bearer ${stripeKey}` } },
    );
    const data = await link.json();
    if (link.ok) dashboardUrl = data.url;
    else console.error("stripe login_links error:", data?.error?.message);
  }

  return json({
    connected: true,
    details_submitted: detailsSubmitted,
    payouts_enabled: payoutsEnabled,
    dashboard_url: dashboardUrl,
  });
});
