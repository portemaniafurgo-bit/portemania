import { useEffect } from "react";
import { AppState } from "react-native";
import { supabase } from "./supabase";

/**
 * «Abrir la app cuenta como actividad» (migración 0035): el job horario pasa a
 * «no disponible» al conductor que lleva 24 h sin actividad y no responde al
 * aviso. Se marca al entrar en la parte de conductor y cada vez que la app
 * vuelve a primer plano. El servidor escribe como mucho una vez cada 5 min.
 * Si la función aún no existe (migración sin aplicar) falla en silencio.
 */
const MIN_GAP_MS = 2 * 60 * 1000;
let lastTouch = 0;

function touch() {
  const now = Date.now();
  if (now - lastTouch < MIN_GAP_MS) return;
  lastTouch = now;
  supabase.rpc("touch_driver_activity").then(() => {}, () => {});
}

export function useDriverActivity(userId) {
  useEffect(() => {
    if (!userId) return;
    touch();
    const sub = AppState.addEventListener("change", state => {
      if (state === "active") touch();
    });
    return () => sub.remove();
  }, [userId]);
}
