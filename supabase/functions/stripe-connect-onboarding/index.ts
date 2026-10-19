// Edge Function: stripe-connect-onboarding
// Alta del conductor en Stripe Connect (cuenta Express) para cobrar sus
// servicios con tarjeta de forma automática. Solo para el propio conductor.
//
//  1) Si aún no tiene cuenta, la crea (ES, particular, solo "transfers") con
//     Idempotency-Key por usuario: dos pulsaciones no crean dos cuentas.
//  2) Crea un Account Link (account_onboarding): la pantalla de Stripe donde
//     el conductor mete su DNI y su IBAN. ClicyVoy nunca ve esos datos.
//
// Las URLs de vuelta las manda el cliente (web o app), pero solo se aceptan
// las de nuestra lista: así nadie puede usar esta función para mandar al
// conductor a una web ajena con un enlace de Stripe de apariencia legítima.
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

// Esquema de enlaces profundos de la app (mobile/app.json → expo.scheme).
const APP_SCHEME = "clicyvoy:";

function allowedOrigins(isTestKey: boolean): Set<string> {
  const origins = new Set<string>([
    "https://clicyvoy.vercel.app",
    "https://clicyvoy.es",
    "https://www.clicyvoy.es",
  ]);
  const site = Deno.env.get("PUBLIC_SITE_URL");
  if (site) {
    try {
      origins.add(new URL(site).origin);
    } catch {
      console.error("PUBLIC_SITE_URL no es una URL válida");
    }
  }
  // Pruebas en local, solo con claves de prueba (Stripe no acepta http en live).
  if (isTestKey) {
    origins.add("http://localhost:3000");
    origins.add("http://127.0.0.1:3000");
  }
  return origins;
}

function isAllowedUrl(raw: unknown, isTestKey: boolean): raw is string {
  if (typeof raw !== "string" || raw.length > 500) return false;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol === APP_SCHEME) return true;
  return allowedOrigins(isTestKey).has(u.origin);
}

/**
 * Perfil de conductor de un usuario — MISMO criterio que fetchMyDriverProfile
 * (src/lib/driverProfile.js y mobile/lib/driverProfile.js): primero por email
 * de login (fila más antigua) y, solo como respaldo, por created_by_id
 * descartando filas con el email de otra persona (perfiles que un admin creó
 * para terceros). Copiado en cada función porque se despliegan como un único
 * fichero (scripts/deploy-function.mjs).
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

async function stripe(
  key: string,
  method: "GET" | "POST",
  path: string,
  params?: URLSearchParams,
  idempotencyKey?: string,
) {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`https://api.stripe.com/v1/${path}`, { method, headers, body: params });
  const data = await res.json();
  return { ok: res.ok, data };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const stripeKey = Deno.env.get("STRIPE_SECRET_KEY");
  if (!stripeKey) return json({ error: "not_configured" }, 200);
  const isTestKey = stripeKey.startsWith("sk_test_") || stripeKey.startsWith("rk_test_");

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
  const jwt = (req.headers.get("Authorization") ?? "").replace("Bearer ", "");
  const { data: caller } = await admin.auth.getUser(jwt);
  if (!caller?.user) return json({ error: "No autenticado" }, 401);
  const user = caller.user;

  let body: { return_url?: string; refresh_url?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  if (!isAllowedUrl(body.return_url, isTestKey) || !isAllowedUrl(body.refresh_url, isTestKey)) {
    return json({ error: "URL de vuelta no permitida" }, 400);
  }

  const profile = await findDriverProfile(admin, user.id);
  if (!profile) return json({ error: "Solo los conductores pueden conectar una cuenta de cobro" }, 403);

  let accountId: string | null = profile.stripe_account_id;
  if (!accountId) {
    const params = new URLSearchParams({
      type: "express",
      country: "ES",
      business_type: "individual",
      "capabilities[transfers][requested]": "true",
      "metadata[user_id]": user.id,
      "metadata[driver_profile_id]": profile.id,
    });
    const email = profile.email || user.email;
    if (email) params.set("email", email);

    const created = await stripe(stripeKey, "POST", "accounts", params, `connect_account_${user.id}`);
    if (!created.ok) {
      console.error("stripe accounts error:", created.data?.error?.message);
      return json({ error: created.data?.error?.message || "Error de Stripe" }, 502);
    }
    accountId = created.data.id as string;

    // Solo se guarda si nadie lo guardó antes (dos pulsaciones a la vez): la
    // Idempotency-Key ya hace que ambas reciban la MISMA cuenta.
    const { error: upError } = await admin
      .from("driver_profiles")
      .update({ stripe_account_id: accountId })
      .eq("id", profile.id)
      .is("stripe_account_id", null);
    if (upError) {
      console.error("no se pudo guardar stripe_account_id:", upError.message);
      return json({ error: "No se pudo guardar la cuenta de cobro" }, 500);
    }
    const { data: saved } = await admin
      .from("driver_profiles")
      .select("stripe_account_id")
      .eq("id", profile.id)
      .single();
    if (saved?.stripe_account_id) accountId = saved.stripe_account_id;
  }

  const link = await stripe(
    stripeKey,
    "POST",
    "account_links",
    new URLSearchParams({
      account: accountId!,
      type: "account_onboarding",
      refresh_url: body.refresh_url!,
      return_url: body.return_url!,
    }),
  );
  if (!link.ok) {
    console.error("stripe account_links error:", link.data?.error?.message);
    return json({ error: link.data?.error?.message || "Error de Stripe" }, 502);
  }

  return json({ url: link.data.url });
});
