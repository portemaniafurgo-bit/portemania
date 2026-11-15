"use client";

import { supabase } from "@/lib/entities";
import { SITE_URL } from "@/lib/blog";
import { format } from "date-fns";
import { es } from "date-fns/locale";

/**
 * Acceso a ClicyVoy Partners (comerciales) desde el navegador.
 *
 * Todo pasa por las funciones de la base de datos (migración 0028); las
 * tablas son de solo lectura. Las funciones responden {ok:false, reason} cuando
 * rechazan algo: el texto para la persona sale SIEMPRE de reasonMessage().
 * Las del admin lanzan un error si quien llama no es admin.
 */

export const PROGRAM_KEY = "partner_program";
export const SLUG_RE = /^[a-z0-9-]{3,30}$/;

// ------------------------------------------------------------
// Textos
// ------------------------------------------------------------

export function formatEuro(value) {
  const n = Number(value) || 0;
  return n.toLocaleString("es-ES", { style: "currency", currency: "EUR" });
}

export function formatDate(value, pattern = "d MMM yyyy") {
  if (!value) return "—";
  try {
    // "AAAA-MM-DD" (fecha sin hora): se lee como ese día en hora local, no
    // como medianoche UTC (que en otro huso caería el día anterior).
    const date =
      typeof value === "string" && /^d{4}-d{2}-d{2}$/.test(value)
        ? new Date(`${value}T12:00:00`)
        : new Date(value);
    return format(date, pattern, { locale: es });
  } catch {
    return "—";
  }
}

export function formatPct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return `${n.toLocaleString("es-ES", { maximumFractionDigits: 2 })} %`;
}

/** Enlace público del comercial (siempre el dominio real, no el de pruebas). */
export function partnerLink(slug) {
  return `${SITE_URL}/comercial/${slug}`;
}

/** "clicyvoy.es/comercial/<slug>" para enseñar en pantalla. */
export function partnerLinkLabel(slug) {
  return `${SITE_URL.replace(/^https?:\/\//, "")}/comercial/${slug || "tu-nombre"}`;
}

/** Propuesta de nombre de enlace a partir del nombre público. */
export function slugify(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30)
    .replace(/-+$/g, "");
}

/** Texto en español para cada motivo de rechazo de las funciones. */
export function reasonMessage(reason, extra = {}) {
  switch (reason) {
    case "not_authenticated":
      return "Tu sesión ha caducado. Vuelve a entrar e inténtalo de nuevo.";
    case "disabled":
      return "El programa de comerciales no está disponible ahora mismo.";
    case "already_partner":
      return "Ya tienes un perfil de comercial.";
    case "bad_name":
      return "Escribe un nombre de entre 2 y 60 caracteres.";
    case "bad_slug":
      return "El nombre del enlace solo puede llevar minúsculas, números y guiones (de 3 a 30).";
    case "reserved_slug":
      return "Ese nombre de enlace no se puede usar. Prueba con otro.";
    case "slug_taken":
      return "Ese nombre de enlace ya lo usa otra persona. Prueba con otro.";
    case "not_partner":
      return "Todavía no tienes perfil de comercial.";
    case "bad_holder":
      return "Escribe el nombre completo del titular de la cuenta.";
    case "bad_iban":
      return "El IBAN no parece correcto. Revísalo (en España empieza por ES y lleva 22 números).";
    case "inactive":
      return "Tu perfil de comercial está bloqueado. Escríbenos si crees que es un error.";
    case "no_payout_data":
      return "Antes de pedir el cobro, añade el titular y el IBAN de tu cuenta.";
    case "pending_request":
      return "Ya tienes una solicitud de cobro en curso. Te avisaremos cuando esté pagada.";
    case "too_soon":
      return extra.next_request_at
        ? `Solo se puede pedir un cobro cada ${extra.interval_days || 30} días. Podrás pedir el siguiente el ${formatDate(extra.next_request_at, "d 'de' MMMM")}.`
        : "Todavía no puedes pedir otro cobro.";
    case "below_minimum":
      return `Necesitas al menos ${formatEuro(extra.min_payout ?? 20)} disponibles para pedir el cobro.`;
    case "unknown_code":
      return "Ese enlace de invitación no existe o ya no está activo.";
    case "already_referred":
      return "Esta cuenta ya está asociada a otro comercial.";
    case "own_link":
      return "No puedes usar tu propio enlace.";
    case "has_orders":
      return "Esta cuenta ya tenía pedidos antes de usar el enlace.";
    case "not_new":
      return "El enlace solo vale para cuentas nuevas.";
    case "bad_action":
      return "Acción no válida.";
    case "not_found":
      return "No se ha encontrado. Recarga la página.";
    case "not_requested":
      return "Esta solicitud ya estaba resuelta. Recarga la lista.";
    case "bad_status":
      return "Esta comisión ya no está retenida ni pendiente. Recarga la lista.";
    case "no_user":
      return "Este comercial borró su cuenta: no se puede reactivar.";
    default:
      return "No se ha podido completar. Inténtalo de nuevo en un momento.";
  }
}

// ------------------------------------------------------------
// Llamadas
// ------------------------------------------------------------

async function rpc(name, params) {
  const { data, error } = await supabase.rpc(name, params);
  if (error) throw new Error(error.message || "Error de conexión");
  return data;
}

/** Normaliza la respuesta {ok, reason} de una función que modifica algo. */
async function action(name, params) {
  const data = await rpc(name, params);
  if (data && data.ok) return { ok: true, data };
  const reason = data?.reason || "unknown";
  return { ok: false, reason, message: reasonMessage(reason, data || {}), data };
}

/**
 * Ajustes del programa (app_settings, lectura pública). null si la fila falta:
 * entonces el programa cuenta como apagado y no se enseñan porcentajes.
 */
export async function fetchProgramSettings() {
  const { data, error } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", PROGRAM_KEY)
    .maybeSingle();
  if (error) throw new Error(error.message || "Error de conexión");
  const value = data?.value;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value;
}

/** Por qué no se puede pedir el cobro ahora (null si se puede). */
function requestBlock(d, now) {
  if (d.can_request) return null;
  const s = d.settings || {};
  if (d.partner?.status !== "active") return { reason: "inactive", text: reasonMessage("inactive") };
  if (d.has_open_payout) return { reason: "pending_request", text: reasonMessage("pending_request") };
  if (!d.payout_data?.present) return { reason: "no_payout_data", text: reasonMessage("no_payout_data") };
  if (d.next_request_at && new Date(d.next_request_at).getTime() > now) {
    return {
      reason: "too_soon",
      text: reasonMessage("too_soon", {
        next_request_at: d.next_request_at,
        interval_days: s.payout_interval_days,
      }),
    };
  }
  return {
    reason: "below_minimum",
    text: reasonMessage("below_minimum", { min_payout: s.min_payout }),
  };
}

/**
 * Panel del comercial. Devuelve el objeto de partner_dashboard() más
 * `request_block` ({reason, text} o null). Si no es comercial: {ok:false,
 * reason:'not_partner'}.
 */
export async function fetchDashboard() {
  const data = await rpc("partner_dashboard");
  if (!data?.ok) return data || { ok: false, reason: "unknown" };
  return { ...data, request_block: requestBlock(data, Date.now()) };
}

export async function fetchClients() {
  const data = await rpc("partner_clients");
  return Array.isArray(data) ? data : [];
}

export async function fetchCommissions(limit = 200) {
  const data = await rpc("partner_commission_list", { p_limit: limit });
  return Array.isArray(data) ? data : [];
}

/**
 * Historial de cobros del propio comercial (lectura directa con RLS). Se
 * filtra por SU comercial: el admin, que también puede ser comercial, lee
 * todas las filas por RLS.
 */
export async function fetchMyPayouts(userId) {
  const { data: partner, error: pErr } = await supabase
    .from("partners")
    .select("id")
    .eq("user_id", userId)
    .maybeSingle();
  if (pErr) throw new Error(pErr.message || "Error de conexión");
  if (!partner) return [];
  const { data, error } = await supabase
    .from("partner_payouts")
    .select("id, amount, status, requested_at, resolved_at, note")
    .eq("partner_id", partner.id)
    .order("requested_at", { ascending: false })
    .limit(100);
  if (error) throw new Error(error.message || "Error de conexión");
  return data || [];
}

export function activatePartner(displayName, slug) {
  return action("partner_activate", { p_display_name: displayName, p_slug: slug });
}

export function updatePayoutData(holder, iban) {
  return action("partner_update_payout_data", { p_holder: holder, p_iban: iban });
}

export function requestPayout() {
  return action("partner_request_payout");
}

/**
 * Atribución silenciosa tras iniciar sesión. Devuelve:
 *  - "done": respuesta definitiva (ok o cualquier motivo): se borra el código;
 *  - "retry": error de red/desconocido o sesión no aceptada: se conserva.
 */
export async function claimReferral(code) {
  try {
    const { data, error } = await supabase.rpc("partner_claim_referral", { p_code: code });
    if (error) return "retry";
    if (data?.ok) return "done";
    if (!data?.reason || data.reason === "not_authenticated") return "retry";
    return "done";
  } catch {
    return "retry";
  }
}

// ------------------------------------------------------------
// Admin
// ------------------------------------------------------------

export async function adminListPartners() {
  const data = await rpc("partner_admin_list");
  return Array.isArray(data) ? data : [];
}

/** status: 'requested' | 'paid' | 'rejected' | null (todas). */
export async function adminListPayouts(status) {
  const data = await rpc("partner_admin_payouts", { p_status: status || null });
  return Array.isArray(data) ? data : [];
}

export function adminResolvePayout(id, act, note) {
  return action("partner_admin_resolve_payout", {
    p_id: id,
    p_action: act,
    p_note: note || null,
  });
}

export function adminSetPartnerStatus(partnerId, status) {
  return action("partner_admin_set_status", { p_partner: partnerId, p_status: status });
}

export function adminReleaseCommission(id, act) {
  return action("partner_admin_release_commission", { p_id: id, p_action: act });
}

export async function adminListCommissions(partnerId) {
  const data = await rpc("partner_admin_commissions", { p_partner: partnerId || null });
  return Array.isArray(data) ? data : [];
}

/** Lee la fila partner_program tal cual (null si no existe). */
export async function adminFetchProgramRow() {
  const { data, error } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", PROGRAM_KEY)
    .maybeSingle();
  if (error) throw new Error(error.message || "Error de conexión");
  return data ? data.value || {} : null;
}

/**
 * Guarda SOLO la clave partner_program, mezclando sobre lo que ya había (no
 * se pierden claves que esta pantalla no conozca) y quitando `dropKeys`
 * (nombres antiguos ya sustituidos). Falla si la fila no existe.
 */
export async function adminSaveProgram(current, values, dropKeys = []) {
  const merged = { ...(current || {}), ...values };
  for (const k of dropKeys) delete merged[k];
  const { data, error } = await supabase
    .from("app_settings")
    .update({ value: merged })
    .eq("key", PROGRAM_KEY)
    .select("key");
  if (error) throw new Error(error.message || "No se pudo guardar");
  if (!data || data.length === 0) {
    throw new Error("No se ha guardado nada: falta la fila del programa o no tienes permiso.");
  }
  return merged;
}

/** Descarga un CSV apto para Excel en español (BOM + punto y coma). */
export function downloadCsv(filename, rows) {
  const csv =
    "﻿" +
    rows
      .map((r) => r.map((c) => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";"))
      .join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
