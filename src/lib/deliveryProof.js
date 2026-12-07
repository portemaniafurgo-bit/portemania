"use client";

import { supabase } from "@/lib/entities";

/**
 * Firma del receptor en la entrega.
 *
 * Va al bucket PRIVADO `delivery-proofs` (una firma manuscrita es un dato
 * personal, no puede vivir en una URL pública). En BD se guarda la referencia
 * `delivery-proofs://<pedido>/<fichero>`; para verla se pide una signed URL,
 * igual que con los documentos del conductor.
 */
const PREFIX = "delivery-proofs://";

export async function uploadSignature(requestId, blob) {
  const path = `${requestId}/${Date.now()}-${Math.random().toString(36).slice(2)}.png`;
  const { error } = await supabase.storage
    .from("delivery-proofs")
    .upload(path, blob, { cacheControl: "3600", upsert: false, contentType: "image/png" });
  if (error) throw error;
  return PREFIX + path;
}

export async function resolveProofUrl(value) {
  if (!value) return null;
  if (!value.startsWith(PREFIX)) return value;
  const { data, error } = await supabase.storage
    .from("delivery-proofs")
    .createSignedUrl(value.slice(PREFIX.length), 3600);
  if (error) return null;
  return data?.signedUrl || null;
}

/**
 * Compra en tienda (0034): el CLIENTE sube el ticket o la autorización para
 * que el conductor recoja en su nombre. Mismo bucket privado, en la carpeta
 * `<pedido>/autorizacion/` (la única donde la política deja subir al dueño).
 * Imagen o PDF. Devuelve la referencia `delivery-proofs://…`.
 */
export const PICKUP_AUTH_MAX = 5;
const PICKUP_AUTH_TYPES = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  // Sin HEIC: el navegador del conductor no lo enseña (miniatura rota).
  "application/pdf": "pdf",
};

export async function uploadPickupAuthorization(requestId, file) {
  const ext = PICKUP_AUTH_TYPES[file?.type];
  if (!ext) throw new Error("Sube una foto (JPG, PNG) o un PDF.");
  if (file.size > 10 * 1024 * 1024) throw new Error("El archivo pesa demasiado (máximo 10 MB).");
  const path = `${requestId}/autorizacion/${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
  const { error } = await supabase.storage
    .from("delivery-proofs")
    .upload(path, file, { cacheControl: "3600", upsert: false, contentType: file.type });
  if (error) throw error;
  return PREFIX + path;
}

/** ¿La referencia es un PDF? (se abre como enlace, no como imagen). */
export function isPdfRef(value) {
  return /\.pdf$/i.test(String(value || ""));
}
