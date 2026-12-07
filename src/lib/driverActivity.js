"use client";

import { useEffect } from "react";
import { supabase } from "@/lib/entities";

/**
 * «Usar ClicyVoy cuenta como actividad» (migración 0035): el job horario pasa a
 * «no disponible» al conductor que lleva 24 h sin actividad y no responde al
 * aviso. En la web se marca al entrar en la zona de conductor (/driver…) y cada
 * vez que la pestaña vuelve a estar visible. Como mucho una llamada cada
 * 5 min (el servidor tampoco escribe más a menudo, salvo para responder a una
 * pregunta pendiente). Si la función aún no existe (migración sin aplicar),
 * falla en silencio. Equivale a `mobile/lib/activity.js` de la app.
 */
const MIN_GAP_MS = 5 * 60 * 1000;
let lastTouch = 0;

function touch() {
  const now = Date.now();
  if (now - lastTouch < MIN_GAP_MS) return;
  lastTouch = now;
  try {
    supabase.rpc("touch_driver_activity").then(
      () => {},
      () => {},
    );
  } catch {
    /* nunca rompe la pantalla */
  }
}

export function useDriverActivity(userId, enabled) {
  useEffect(() => {
    if (!userId || !enabled) return;
    touch();
    const onVisible = () => {
      if (document.visibilityState === "visible") touch();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [userId, enabled]);
}
