import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { DEFAULT_TARIFFS } from "./pricing";

/**
 * Tarifas vivas (`app_settings.tariffs`, editables por el admin en la web).
 *
 * Equivalente móvil de `src/lib/tariffs.js`, sin react-query: la app cachea el
 * valor en memoria durante la sesión (y una copia en el teléfono). Esto es
 * solo para ENSEÑAR el precio; el importe que se cobra lo fija siempre
 * `compute_quote` en el servidor.
 *
 * Si la lectura falla se devuelve la ÚLTIMA COPIA BUENA (memoria o teléfono);
 * solo si nunca se leyó ninguna, los valores por defecto. Antes caía siempre a
 * los de defecto (comisión 15 %) y el conductor veía un neto equivocado si el
 * admin había cambiado la comisión y fallaba la red.
 */
export * from "./pricing";

const STORAGE_KEY = "clicyvoy.tariffs.v1";
let cache = null;

async function lastGood() {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (saved && typeof saved === "object") {
        cache = { ...DEFAULT_TARIFFS, ...saved };
        return cache;
      }
    }
  } catch {}
  return { ...DEFAULT_TARIFFS };
}

export async function fetchTariffs({ force = false } = {}) {
  if (cache && !force) return cache;
  let result;
  try {
    result = await supabase.from("app_settings").select("value").eq("key", "tariffs").maybeSingle();
  } catch {
    return lastGood();
  }
  const { data, error } = result || {};
  if (error) return lastGood();
  cache = { ...DEFAULT_TARIFFS, ...(data?.value || {}) };
  if (data?.value) AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(data.value)).catch(() => {});
  return cache;
}
