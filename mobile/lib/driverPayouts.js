import * as WebBrowser from "expo-web-browser";
import { supabase } from "./supabase";

/**
 * Cobros automáticos del conductor (Stripe Connect) — las MISMAS Edge
 * Functions que la web (src/lib/driverPayouts.js). Ver docs/STRIPE-CONNECT.md.
 *
 * Stripe solo vuelve a direcciones web: la app le pasa la página pública
 * /stripe-vuelta de la web, que salta de nuevo a la app con el enlace
 * `clicyvoy://stripe-connect` (esquema de app.json). openAuthSessionAsync se
 * cierra solo al ver ese enlace.
 */
const SITE_URL = process.env.EXPO_PUBLIC_SITE_URL || "https://clicyvoy.es";
const APP_RETURN = "clicyvoy://stripe-connect";

/**
 * Tras marcar un servicio como entregado: pide a pay-driver que transfiera al
 * conductor su parte. SIN esperar y SIN romper nada: si falla (o el conductor
 * no tiene la cuenta conectada), se queda para pagar a mano desde Finanzas.
 */
export function payDriverInBackground(orderId) {
  if (!orderId) return;
  supabase.functions
    .invoke("pay-driver", { body: { order_id: orderId } })
    .then(({ data, error }) => {
      if (error || data?.error) console.warn("pay-driver:", error?.message || data?.error);
    })
    .catch(err => console.warn("pay-driver:", err?.message || err));
}

function errorText(error, data) {
  if (data?.error === "not_configured") return "Los cobros automáticos no están disponibles ahora mismo.";
  return data?.error || error?.message || "No se pudo contactar con Stripe.";
}

/** Estado de la cuenta de cobro. Con `dashboard`, trae el enlace a su panel de Stripe. */
export async function fetchStripeStatus({ dashboard = false } = {}) {
  const { data, error } = await supabase.functions.invoke("stripe-connect-status", { body: { dashboard } });
  if (error || data?.error) throw new Error(errorText(error, data));
  return data;
}

/**
 * Abre el alta de Stripe en el navegador del sistema y espera a que vuelva.
 * Devuelve { expired } (true si el enlace caducó y hay que repetir).
 */
export async function runStripeOnboarding() {
  const { data, error } = await supabase.functions.invoke("stripe-connect-onboarding", {
    body: {
      return_url: `${SITE_URL}/stripe-vuelta`,
      refresh_url: `${SITE_URL}/stripe-vuelta?estado=reintentar`,
    },
  });
  if (error || data?.error || !data?.url) throw new Error(errorText(error, data));
  const result = await WebBrowser.openAuthSessionAsync(data.url, APP_RETURN);
  const expired = result.type === "success" && String(result.url || "").includes("estado=reintentar");
  return { expired };
}

/** Abre el panel Express de Stripe del conductor (pagos recibidos, IBAN). */
export async function openStripeDashboard() {
  const status = await fetchStripeStatus({ dashboard: true });
  if (!status?.dashboard_url) throw new Error("Stripe no dejó abrir tu panel ahora. Inténtalo en un rato.");
  await WebBrowser.openBrowserAsync(status.dashboard_url);
}
