/**
 * Piezas comunes para hablar con Google Maps Platform (geocodificación y
 * Places) y con los respaldos gratuitos de OpenStreetMap (Photon, Nominatim).
 *
 * Por qué Google: Photon y Nominatim devuelven 403 a las peticiones de la app
 * Android (User-Agent okhttp), así que el autocompletado no sugería nada y los
 * pedidos se guardaban sin coordenadas: el mapa del conductor se quedaba en
 * «calculando» para siempre (dic-2026). Sin clave, o si Google falla, se sigue
 * usando OpenStreetMap como antes. Ver docs/GOOGLE-MAPS.md.
 */

// OJO: tiene que ir escrita así, entera. Expo solo incrusta las variables
// EXPO_PUBLIC_ cuando se leen con process.env.NOMBRE literal.
export const GOOGLE_KEY = process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY || "";

// Photon y Nominatim rechazan el User-Agent por defecto de React Native
// (okhttp); con uno propio que identifica la app sí responden.
export const USER_AGENT = "ClicyVoy/1.0 (+https://clicyvoy.es)";

/**
 * Provincia de Albacete (caja aproximada). Se acepta toda la provincia y no
 * solo la capital: Villarrobledo (39.27, -2.60) es zona de entrega de paquetes.
 */
export const PROVINCE = { latMin: 38.0, latMax: 39.6, lngMin: -2.95, lngMax: -0.9 };

export const inProvince = ({ lat, lng } = {}) =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= PROVINCE.latMin &&
  lat <= PROVINCE.latMax &&
  lng >= PROVINCE.lngMin &&
  lng <= PROVINCE.lngMax;

/**
 * fetch con tiempo límite (8 s por defecto). React Native no corta nunca una
 * petición colgada: sin esto, el campo de dirección se quedaría «buscando»
 * para siempre. Al cortar, fetch lanza y el llamador cae a su respaldo.
 */
export async function fetchWithTimeout(url, options = {}, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resultados «vagos»: Google, cuando no encuentra la calle, puede devolver el
 * centro del pueblo, de la provincia o del código postal. Eso cae dentro de la
 * caja de la provincia pero no sirve como destino: mejor seguir buscando.
 */
const VAGUE_TYPES = new Set([
  "political",
  "country",
  "administrative_area_level_1",
  "administrative_area_level_2",
  "administrative_area_level_3",
  "administrative_area_level_4",
  "locality",
  "sublocality",
  "sublocality_level_1",
  "postal_code",
  "postal_town",
  "colloquial_area",
  "neighborhood",
]);

export function isVague(types) {
  const list = types || [];
  return list.length > 0 && list.every(t => VAGUE_TYPES.has(t));
}

/**
 * Calle, número, CP y ciudad de los componentes de una dirección de Google.
 * Admite las dos formas que devuelve Google: la de la API de geocodificación
 * (`long_name`) y la de Places nueva (`longText`).
 */
export function componentsOf(list) {
  const pick = type => {
    const c = (list || []).find(x => (x.types || []).includes(type));
    return c ? c.longText ?? c.long_name ?? null : null;
  };
  return {
    route: pick("route"),
    streetNumber: pick("street_number"),
    postcode: pick("postal_code"),
    city: pick("locality") || pick("administrative_area_level_2"),
  };
}

/**
 * «Calle Tejares 5, 02002, Albacete»: el mismo formato que las sugerencias de
 * Photon. El CP tiene que ir en el texto porque es lo que valida el servidor.
 */
export function labelFrom({ route, streetNumber, postcode, city }) {
  const street = [route, streetNumber].filter(Boolean).join(" ");
  return [street, postcode, city].filter(Boolean).join(", ");
}

/**
 * Token de sesión de Places: agrupa las búsquedas mientras se escribe y la
 * elección final en una sola sesión (así Google la factura como una).
 */
export function newSessionToken() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Decodifica una polilínea codificada de Google (el «encoded polyline
 * algorithm format»: cada coordenada es la diferencia con la anterior, ×1e5,
 * en trozos de 5 bits) y devuelve [[lat, lng]...], la misma forma que usa
 * eta.js para las rutas.
 */
export function decodePolyline(encoded) {
  const coords = [];
  if (typeof encoded !== "string" || !encoded) return coords;
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      if (index >= encoded.length) return null; // cadena cortada
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    const dLat = next();
    const dLng = next();
    if (dLat == null || dLng == null) break;
    lat += dLat;
    lng += dLng;
    coords.push([lat / 1e5, lng / 1e5]);
  }
  return coords;
}
