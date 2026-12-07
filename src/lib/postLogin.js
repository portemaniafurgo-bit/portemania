"use client";

import { supabase } from "@/lib/entities";
import { buildRequestHref, hasRequestDraft } from "@/lib/requestIntent";

/** Rol del usuario, o null si no se pudo leer (error, cero filas o
 *  excepción). Cero filas con sesión es que el servidor no aceptó el token:
 *  tampoco es "cliente". */
async function leerRol(userId) {
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle();
    if (error || !data) return null;
    return data.role || "client";
  } catch {
    return null;
  }
}

const NEXT_BASE = "https://interno.invalid";

/**
 * Valida la vuelta tras el login (?next=): SOLO una ruta de esta web. Se
 * resuelve contra un origen ficticio y se rehace con ruta + consulta, así que
 * «//otro.com», «/\otro.com», «https://…» o «javascript:» se descartan (no hay
 * redirección abierta). Las páginas de acceso tampoco valen (bucle).
 * Devuelve la ruta limpia o null.
 */
export function safeNextPath(raw) {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.length > 512) return null;
  if (raw.startsWith("//") || raw.startsWith("/\\")) return null;
  let url;
  try {
    url = new URL(raw, NEXT_BASE);
  } catch {
    return null;
  }
  if (url.origin !== NEXT_BASE) return null;
  const path = url.pathname + url.search;
  if (!path.startsWith("/") || path.startsWith("//") || path.startsWith("/\\")) return null;
  if (/^\/(login|login-clientes|login-conductores|register|bienvenida|forgot-password|reset-password)(\/|\?|$)/.test(path)) {
    return null;
  }
  return path;
}

/** La vuelta pedida en la URL actual (?next=), ya validada, o null. */
export function nextFromLocation() {
  if (typeof window === "undefined") return null;
  return safeNextPath(new URLSearchParams(window.location.search).get("next"));
}

/** Enlace al login de clientes que, tras entrar, vuelve a `path` (si es válida). */
export function loginHrefWithNext(path) {
  const next = safeNextPath(path);
  return next && next !== "/" ? `/login-clientes?next=${encodeURIComponent(next)}` : "/login-clientes";
}

/**
 * Destino tras iniciar sesión según el rol del usuario: un conductor o el
 * admin que entra por el login de clientes no debe caer en el panel de
 * cliente (no tiene enlaces de vuelta a su área). Respeta la furgoneta
 * preseleccionada en la landing (?vehicle=) para los clientes.
 *
 * Si se llegó al login desde una página protegida (p. ej. el enlace «Ver tu
 * pedido» de un correo), se vuelve a ella: es una ruta interna validada y la
 * propia página decide después si esa cuenta puede verla.
 */
export async function destinoTrasLogin(userId) {
  const next = nextFromLocation();
  if (next) return next;
  let role = null;
  if (userId) {
    role = await leerRol(userId);
    // Un fallo puntual no puede mandar a un conductor al panel de cliente:
    // se reintenta una vez antes de rendirse.
    if (!role) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      role = await leerRol(userId);
    }
    // Sin rol legible: /dashboard es el destino neutro (redirige a /driver o
    // /admin en cuanto la sesión carga el rol), no el panel de pedir.
    if (!role) return "/dashboard";
  }
  if (role === "driver") return "/driver";
  if (role === "admin" || role === "staff") return "/admin";
  const searchParams =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search)
      : null;
  return hasRequestDraft(searchParams)
    ? buildRequestHref("/new-request", searchParams)
    : "/dashboard";
}
