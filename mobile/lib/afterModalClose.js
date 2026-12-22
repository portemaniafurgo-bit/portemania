import { Platform } from "react-native";

/**
 * Hace algo justo después de cerrar una ventana modal (hoja, diálogo).
 *
 * iOS no abre una ventana mientras otra se está cerrando: la segunda (otra
 * hoja, otro diálogo, la cámara, la galería) no llega a salir y la pantalla
 * parece no hacer nada. En iPhone se espera a que acabe la animación; en
 * Android, que no tiene ese límite, se hace en el momento.
 */
const IOS_CLOSE_MS = 600;

export function afterModalClose(fn) {
  if (Platform.OS !== "ios") {
    fn();
    return;
  }
  setTimeout(fn, IOS_CLOSE_MS);
}
