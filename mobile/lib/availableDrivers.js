import { useEffect, useState } from "react";
import { supabase } from "./supabase";

/**
 * Conductores disponibles para el mapa del inicio (migración 0037,
 * public_available_drivers): el total real y como mucho 5 puntos ya
 * desplazados 150–250 m por el servidor. Sin id ni nombre de nadie.
 *
 * Se relee cada minuto mientras la pantalla está montada. Si la función no
 * existe (migración sin aplicar) o falla, devuelve null y el mapa no se pinta.
 */
const REFRESH_MS = 60 * 1000;

export function useAvailableDrivers(enabled = true) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const load = async () => {
      try {
        const { data: res, error } = await supabase.rpc("public_available_drivers");
        if (!alive || error || !res) return;
        const points = (Array.isArray(res.points) ? res.points : [])
          .map(p => ({ lat: Number(p.lat), lng: Number(p.lng) }))
          .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lng));
        setData({ total: Number(res.total) || 0, points });
      } catch {
        /* sin mapa */
      }
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [enabled]);
  return data;
}
