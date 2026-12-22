import { useCallback, useRef } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";

/**
 * Vuelve a leer los datos de la pantalla que se está viendo cuando la app
 * regresa de segundo plano.
 *
 * iOS congela la app a los pocos segundos de salir de ella y corta la conexión
 * en vivo (Realtime), que no repite lo que se perdió: al volver se veían
 * pedidos y contraofertas viejos. Solo tras «background»: un aviso de permiso o
 * el centro de control pasan por «inactive» y no hacen falta.
 */
export function useReloadOnReturn(reload) {
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  useFocusEffect(
    useCallback(() => {
      let wasAway = AppState.currentState === "background";
      const sub = AppState.addEventListener("change", state => {
        if (state === "background") wasAway = true;
        if (state !== "active" || !wasAway) return;
        wasAway = false;
        reloadRef.current?.();
      });
      return () => sub.remove();
    }, []),
  );
}
