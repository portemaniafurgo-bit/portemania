import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { bizumToPlatform } from "./commission";

/**
 * Ajuste del Bizum (migración 0036, `app_settings.bizum`):
 *   { phone: "…", bizum_to_platform_since: null | ISO }
 * Nulo / sin ajuste = regla antigua (Bizum al conductor). El número NO va en
 * el código: sale de este ajuste, editable en Ajustes del admin (web).
 * Si la lectura falla se usa la última copia buena (memoria o teléfono).
 * (Equivalente web: `src/lib/bizum.js`.)
 */
export const EMPTY_BIZUM = { phone: "", bizum_to_platform_since: null };
const STORAGE_KEY = "clicyvoy.bizum.v1";
let cache = null;
let cachedAt = 0;
const FRESH_MS = 60 * 1000;

async function lastGood() {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw) {
      cache = { ...EMPTY_BIZUM, ...JSON.parse(raw) };
      return cache;
    }
  } catch {}
  return EMPTY_BIZUM;
}

let inflight = null;

export function fetchBizum({ force = false } = {}) {
  if (cache && !force) return Promise.resolve(cache);
  // Varias pantallas a la vez comparten la misma lectura.
  if (!inflight) inflight = readBizum().finally(() => (inflight = null));
  return inflight;
}

async function readBizum() {
  try {
    const { data, error } = await supabase.from("app_settings").select("value").eq("key", "bizum").maybeSingle();
    if (error) return lastGood();
    cache = { ...EMPTY_BIZUM, ...(data?.value || {}) };
    cachedAt = Date.now();
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(cache)).catch(() => {});
    return cache;
  } catch {
    return lastGood();
  }
}

/** Ajuste vivo para las pantallas (se relee al montar si tiene más de 1 min:
 *  así una lista de tarjetas no lanza una consulta por tarjeta). */
export function useBizum() {
  const [bizum, setBizum] = useState(cache || EMPTY_BIZUM);
  useEffect(() => {
    let alive = true;
    fetchBizum({ force: Date.now() - cachedAt > FRESH_MS }).then(v => alive && setBizum(v)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return bizum;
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
      : null,
    driverLine: "El cliente paga por Bizum a ClicyVoy: no cobres en mano.",
  };
}

/** ¿Los pedidos NUEVOS con Bizum se pagan a ClicyVoy? (para el formulario de pedir). */
export function bizumToPlatformNow(bizum) {
  return bizumToPlatform({ payment_method: "bizum", created_date: new Date().toISOString() }, bizum);
}

/** Nombre de la opción Bizum en los selectores de pago (pedidos nuevos). */
export function bizumOption(bizum) {
  return bizumToPlatformNow(bizum)
    ? {
        label: "Bizum a ClicyVoy",
        hint: `Al ${bizum?.phone || "número de ClicyVoy"}, indicando la referencia del pedido. Nada en mano al conductor.`,
      }
    : { label: "Bizum al conductor", hint: "Se lo envías a su móvil: antes, durante o al terminar, como acordéis." };
}
