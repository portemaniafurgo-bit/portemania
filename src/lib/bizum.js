"use client";

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/entities";
import { bizumToPlatform } from "@/lib/commission";

/**
 * Ajuste del Bizum (migración 0036, `app_settings.bizum`):
 *   { phone: "…", bizum_to_platform_since: null | ISO }
 * Nulo / sin ajuste = regla antigua (Bizum al conductor). El número NO va en
 * el código: sale de este ajuste, editable en Ajustes del admin.
 * (Equivalente móvil: `mobile/lib/bizum.js`.)
 */
export const EMPTY_BIZUM = { phone: "", bizum_to_platform_since: null };

export async function fetchBizum() {
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", "bizum").maybeSingle();
  if (error) throw error;
  return { ...EMPTY_BIZUM, ...(data?.value || {}) };
}

/** Ajuste vivo; si una lectura falla, react-query conserva el último bueno. */
export function useBizum() {
  const { data } = useQuery({ queryKey: ["bizum-settings"], queryFn: fetchBizum, staleTime: 60_000 });
  return data || EMPTY_BIZUM;
}

/** Textos del Bizum para un pedido concreto (cliente y conductor). */
export function bizumInfo(order, bizum) {
  const toPlatform = bizumToPlatform(order, bizum);
  const phone = bizum?.phone || "";
  // Misma referencia que el recibo del cliente (8 primeros caracteres del id).
  const ref = order?.id ? String(order.id).slice(0, 8).toUpperCase() : "";
  return {
    toPlatform,
    phone,
    ref,
    clientLine: toPlatform
      ? `Paga por Bizum al ${phone || "número de ClicyVoy"} indicando la referencia del pedido${ref ? ` (${ref})` : ""}.`
      : "Bizum al conductor · antes, durante o al final",
    driverLine: "El cliente paga por Bizum a ClicyVoy: no cobres en mano.",
  };
}

/** ¿Los pedidos NUEVOS con Bizum se pagan a ClicyVoy? (para el asistente). */
export function bizumToPlatformNow(bizum) {
  return bizumToPlatform({ payment_method: "bizum", created_date: new Date().toISOString() }, bizum);
}
