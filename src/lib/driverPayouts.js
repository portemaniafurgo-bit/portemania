"use client";

import { supabase } from "@/lib/entities";

/**
 * Cobros automáticos del conductor (Stripe Connect). Ver docs/STRIPE-CONNECT.md.
 *
 * Todo lo que mueve dinero o toca Stripe pasa por Edge Functions con la clave
 * secreta; aquí solo se llaman y se interpreta la respuesta.
 */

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
    .catch((err) => console.warn("pay-driver:", err?.message || err));
}

/** Paga ahora (botón de Finanzas). Devuelve la respuesta de pay-driver. */
export async function payDriverNow(orderId) {
  const { data, error } = await supabase.functions.invoke("pay-driver", { body: { order_id: orderId } });
  if (error) throw new Error(error.message || "No se pudo contactar con el servidor");
  if (data?.error) throw new Error(data.error === "not_configured" ? "Stripe no está configurado" : data.error);
  return data;
}

/** Estado de la cuenta de cobro del conductor logueado (o de otro, si eres staff). */
export async function fetchStripeStatus({ dashboard = false, driverUserId } = {}) {
  const body = { dashboard };
  if (driverUserId) body.driver_user_id = driverUserId;
  const { data, error } = await supabase.functions.invoke("stripe-connect-status", { body });
  if (error) throw new Error(error.message || "No se pudo consultar Stripe");
  if (data?.error) throw new Error(data.error === "not_configured" ? "Stripe no está configurado" : data.error);
  return data;
}

/** Enlace de alta en Stripe; al terminar, Stripe devuelve al conductor a `returnUrl`. */
export async function startStripeOnboarding({ returnUrl, refreshUrl }) {
  const { data, error } = await supabase.functions.invoke("stripe-connect-onboarding", {
    body: { return_url: returnUrl, refresh_url: refreshUrl },
  });
  if (error) throw new Error(error.message || "No se pudo abrir Stripe");
  if (data?.error) throw new Error(data.error === "not_configured" ? "Stripe no está configurado" : data.error);
  if (!data?.url) throw new Error("Stripe no devolvió el enlace");
  return data.url;
}

/** Texto corto para el motivo de pay-driver cuando no paga. */
export function payDriverReasonText(reason) {
  switch (reason) {
    case "before_auto_payouts": return "Servicio anterior a los pagos automáticos: se liquida a mano";
    case "driver_not_connected": return "El conductor no tiene los cobros automáticos activos";
    case "not_delivered": return "El servicio aún no está entregado";
    case "not_paid": return "El cliente aún no ha pagado";
    case "refunded": return "El pago se devolvió al cliente";
    case "stripe_error": return "Stripe dio un error; inténtalo más tarde";
    default: return "No se pudo pagar";
  }
}
