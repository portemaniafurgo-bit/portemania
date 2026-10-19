// Edge Function: stripe-connect-onboarding
// Alta del conductor en Stripe Connect (cuenta Express) para cobrar sus
// servicios con tarjeta de forma automática. Solo para el propio conductor.
//
//  1) Si aún no tiene cuenta, la crea con la API Accounts v2 (Stripe ya no
//     deja crear cuentas con v1): configuración "recipient" con la capacidad
//     stripe_balance.stripe_transfers, panel Express, comisiones y pérdidas a
//     cargo de la plataforma. Idempotency-Key por usuario: dos pulsaciones no
//     crean dos cuentas.
//  2) Crea un Account Link v2 (account_onboarding, configuración recipient):
//     la pantalla de Stripe donde el conductor mete su DNI y su IBAN.
//     ClicyVoy nunca ve esos datos.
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

// API v2 de Stripe: cuerpo JSON y cabecera Stripe-Version OBLIGATORIA
// («All API requests to the API /v2 namespace must include the Stripe-Version
// header», https://docs.stripe.com/api-v2-overview.md). Versión tomada de los
// ejemplos de https://docs.stripe.com/api/v2/core/accounts/create.md.
const STRIPE_V2_VERSION = "2026-09-30.endive";

async function stripeV2(key: string, path: string, body: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
    "Stripe-Version": STRIPE_V2_VERSION,
    "Content-Type": "application/json",
  };
  // En v2, misma clave = misma operación durante 30 días (api-v2-overview.md#idempotency).
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const res = await fetch(`https://api.stripe.com/v2/${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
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
    // POST /v2/core/accounts — https://docs.stripe.com/api/v2/core/accounts/create.md
    //  · configuration.recipient: «Utilize this configuration if the Account will
    //    not be the Merchant of Record, like with Separate Charges & Transfers».
    //  · dashboard "express" exige fees_collector y losses_collector =
    //    "application" (error account_controller_express_dash_without_application_losses_or_fees).
    //  · identity.entity_type "individual": «An individual that is not
    //    registered as a business» (el conductor autónomo, como el
    //    business_type=individual que usábamos en v1).
    const email = profile.email || user.email;
    const account: Record<string, unknown> = {
      dashboard: "express",
      identity: { country: "es", entity_type: "individual" },
      configuration: {
        recipient: {
          capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
        },
      },
      defaults: {
        currency: "eur",
        locales: ["es-ES"],
        responsibilities: { fees_collector: "application", losses_collector: "application" },
      },
      metadata: { user_id: user.id, driver_profile_id: profile.id },
    };
    if (email) account.contact_email = email;

    // Clave distinta de la del intento v1 (otra API) para no mezclar repeticiones.
    const created = await stripeV2(stripeKey, "core/accounts", account, `connect_account_v2_${user.id}`);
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

  // POST /v2/core/account_links — https://docs.stripe.com/api/v2/core/account-links/create.md
  // OJO: NO se manda use_case.account_onboarding.configurations. En la versión
  // 2026-09-30.endive la lista de parámetros solo trae refresh_url, return_url
  // y collection_options; "configurations": ["recipient"] aparece únicamente
  // en la RESPUESTA de ejemplo (la toma de la cuenta). Si Stripe respondiera
  // configs_must_match_to_use_account_links, añadir ese campo aquí.
  const link = await stripeV2(stripeKey, "core/account_links", {
    account: accountId,
    use_case: {
      type: "account_onboarding",
      account_onboarding: {
        refresh_url: body.refresh_url,
        return_url: body.return_url,
      },
    },
  });
  if (!link.ok) {
    console.error("stripe account_links error:", link.data?.error?.message);
    return json({ error: link.data?.error?.message || "Error de Stripe" }, 502);
  }

  return json({ url: link.data.url });
});
