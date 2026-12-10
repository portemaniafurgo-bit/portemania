/**
 * Región de react-native-maps (centro + deltas) equivalente a un nivel de
 * zoom de los mapas de antes (MapLibre: a zoom z el mundo mide 512·2^z px,
 * así que los zooms que ya se usaban en la app se ven igual que antes).
 *
 * Regiones y no `camera.zoom`: el zoom de cámara solo lo entiende Google, y
 * en iPhone el mapa es el de Apple.
 */
export function regionFor(point, zoom, widthPx, heightPx) {
  const w = Math.max(1, widthPx);
  const h = Math.max(1, heightPx);
  const lngDelta = (360 * w) / (512 * 2 ** zoom);
  const latDelta = lngDelta * (h / w) * Math.cos((point.lat * Math.PI) / 180);
  return { latitude: point.lat, longitude: point.lng, latitudeDelta: latDelta, longitudeDelta: lngDelta };
}
