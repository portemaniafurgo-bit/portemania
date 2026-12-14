import * as Location from "expo-location";
import { requestForegroundLocation } from "./locationDisclosure";
import { ZONES, extractPostalCodes } from "./zones";
import { geocodeAlbacete } from "./eta";
import {
  GOOGLE_KEY,
  PROVINCE,
  USER_AGENT,
  componentsOf,
  fetchWithTimeout,
  inProvince,
  labelFrom,
  newSessionToken,
} from "./google";

/**
 * Autocompletado de direcciones y "usar mi ubicación".
 *
 * Primario: Google (Places para las sugerencias, Geocoding para «mi
 * ubicación» y el mapa) si la app lleva clave. Respaldo: Photon (OpenStreetMap)
 * con un User-Agent propio, porque con el de React Native responde 403.
 * Se devuelven SUGERENCIAS mientras se escribe y se deduce el código postal del
 * resultado, en vez de exigir que el cliente lo teclee y acertarlo con una
 * expresión regular.
 *
 * La zona se sigue validando en el servidor: esto es comodidad, no seguridad.
 */
const PHOTON = "https://photon.komoot.io";
const PLACES = "https://places.googleapis.com/v1";
const ALBACETE = { lat: 38.9943, lng: -1.8585 };
const PHOTON_HEADERS = { headers: { "User-Agent": USER_AGENT } };

// Una sesión de Places dura desde la primera tecla hasta que se elige una
// sugerencia; después se empieza otra.
let sessionToken = null;
function currentSession() {
  if (!sessionToken) sessionToken = newSessionToken();
  return sessionToken;
}

/** Códigos postales de una zona, de la misma fuente que usa la web. */
function codesFor(zoneKey) {
  return new Set(ZONES[zoneKey]?.codes || []);
}

function formatFeature(feature, served) {
  const p = feature.properties || {};
  const [lng, lat] = feature.geometry?.coordinates || [];
  if (!lat || !lng) return null;

  // "Calle Mayor 3, 02001 Albacete" — el CP va incluido porque es lo que valida
  // el servidor al crear el pedido.
  //
  // OJO con el nombre de la calle: cuando el resultado es un PORTAL, Photon
  // manda la calle en `street` y deja en `name` solo el número. Mirando solo a
  // `name` salían sugerencias como «1, 02002, Albacete», sin calle (bug real,
  // 24/08/2026).
  const streetName = p.street || p.name;
  const street = [streetName, p.housenumber].filter(Boolean).join(" ");
  const label = [street, p.postcode, p.city || p.county].filter(Boolean).join(", ");
  // Sin calle no hay sugerencia que valga: mejor no ofrecerla que ofrecer "1".
  if (!streetName) return null;

  return {
    id: `${lat},${lng},${label}`,
    label,
    lat,
    lng,
    postcode: p.postcode || null,
    served: p.postcode ? served.has(p.postcode) : false,
  };
}

/** Dirección en el formato de la app a partir de componentes de Google. */
function itemFromGoogle(components, { lat, lng }, served) {
  const c = componentsOf(components);
  // Sin calle no hay dirección que valga (mismo criterio que formatFeature).
  if (!c.route || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const label = labelFrom(c);
  return {
    id: `${lat},${lng},${label}`,
    label,
    lat,
    lng,
    postcode: c.postcode || null,
    served: c.postcode ? served.has(c.postcode) : false,
  };
}

/**
 * Sugerencias de Google Places (Autocomplete nuevo), limitadas a la provincia.
 * Las predicciones no traen coordenadas ni CP: van marcadas `pending` y se
 * completan con resolveSuggestion al elegirlas. Devuelve null si falla.
 */
async function googleSuggestions(q, limit) {
  try {
    const token = currentSession();
    const res = await fetchWithTimeout(`${PLACES}/places:autocomplete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": GOOGLE_KEY },
      body: JSON.stringify({
        input: q,
        languageCode: "es",
        regionCode: "es",
        includedRegionCodes: ["es"],
        locationRestriction: {
          rectangle: {
            low: { latitude: PROVINCE.latMin, longitude: PROVINCE.lngMin },
            high: { latitude: PROVINCE.latMax, longitude: PROVINCE.lngMax },
          },
        },
        sessionToken: token,
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return (data?.suggestions || [])
      .map(s => s.placePrediction)
      .filter(p => p?.placeId && p?.text?.text)
      .slice(0, limit)
      .map(p => ({
        id: p.placeId,
        placeId: p.placeId,
        label: p.text.text,
        lat: null,
        lng: null,
        postcode: null,
        // Provisional: la zona de verdad se sabe al resolver (con el CP).
        served: true,
        pending: true,
        sessionToken: token,
      }));
  } catch {
    return null;
  }
}

/** Sugerencias de Photon (OpenStreetMap). Devuelve [] si falla la red. */
async function photonSuggestions(q, limit, served) {
  try {
    const res = await fetchWithTimeout(
      `${PHOTON}/api/?q=${encodeURIComponent(q)}&limit=${limit}&lat=${ALBACETE.lat}&lon=${ALBACETE.lng}&lang=default`,
      PHOTON_HEADERS,
    );
    if (!res.ok) return [];
    const data = await res.json();
    return (data?.features || [])
      .map(f => formatFeature(f, served))
      .filter(Boolean)
      // Primero lo que sí podemos servir: el resto se deja visible para que el
      // cliente entienda por qué no le vale, en vez de desaparecer sin más.
      .sort((a, b) => Number(b.served) - Number(a.served));
  } catch {
    return [];
  }
}

/**
 * Sugerencias para lo que el cliente lleva escrito. Devuelve [] si falla la red.
 * `zone` decide qué se marca como servible: una dirección de Villarrobledo es
 * válida como entrega de paquete y no como recogida de un porte.
 */
export async function suggestAddresses(query, { limit = 6, zone = "albacete" } = {}) {
  const q = (query || "").trim();
  if (q.length < 3) return [];
  if (GOOGLE_KEY) {
    const google = await googleSuggestions(q, limit);
    // Si Google falla o no encuentra nada, se prueba con OpenStreetMap.
    if (google?.length) return google;
  }
  return photonSuggestions(q, limit, codesFor(zone));
}

/**
 * Completa una sugerencia de Google (sin coordenadas ni CP) con Place Details.
 * Devuelve el mismo formato que el resto: { id, label, lat, lng, postcode,
 * served }, con el CP en el texto, o null si no se ha podido ubicar.
 * Una sugerencia que ya trae coordenadas se devuelve tal cual.
 */
export async function resolveSuggestion(item, { zone = "albacete" } = {}) {
  if (!item) return null;
  if (!item.placeId || item.lat) return item;
  const served = codesFor(zone);
  const token = item.sessionToken || sessionToken;
  // Elegir cierra la sesión de Places: la siguiente búsqueda abre otra.
  sessionToken = null;

  let place = null;
  if (GOOGLE_KEY) {
    try {
      const res = await fetchWithTimeout(
        `${PLACES}/places/${encodeURIComponent(item.placeId)}?languageCode=es&regionCode=es` +
          (token ? `&sessionToken=${encodeURIComponent(token)}` : ""),
        {
          headers: {
            "X-Goog-Api-Key": GOOGLE_KEY,
            "X-Goog-FieldMask": "location,addressComponents,formattedAddress",
          },
        },
      );
      if (res.ok) place = await res.json();
    } catch {
      place = null;
    }
  }

  const lat = place?.location?.latitude;
  const lng = place?.location?.longitude;
  if (inProvince({ lat, lng })) {
    const point = { lat, lng };
    const direct = itemFromGoogle(place.addressComponents, point, served);
    if (direct?.postcode) return direct;
    // Sin CP (o sin calle: un comercio, un parque…) el servidor no podría
    // validar la zona: se pregunta la dirección de ese punto.
    const reverse = await addressFromCoords(point, { zone });
    if (direct && reverse?.postcode) {
      const label = labelFrom({ ...componentsOf(place.addressComponents), postcode: reverse.postcode });
      return {
        ...direct,
        id: `${lat},${lng},${label}`,
        label,
        postcode: reverse.postcode,
        served: served.has(reverse.postcode),
      };
    }
    if (reverse) return { ...reverse, id: `${lat},${lng},${reverse.label}`, lat, lng };
    return direct;
  }

  // Details ha fallado: se geocodifica el texto de la sugerencia y se saca la
  // dirección (con CP) de ese punto.
  const coords = await geocodeAlbacete(item.label);
  if (!coords) return null;
  const reverse = await addressFromCoords(coords, { zone });
  if (reverse) return { ...reverse, id: `${coords.lat},${coords.lng},${reverse.label}`, ...coords };
  const postcode = extractPostalCodes(item.label)[0] || null;
  return {
    id: `${coords.lat},${coords.lng},${item.label}`,
    label: item.label,
    lat: coords.lat,
    lng: coords.lng,
    postcode,
    served: postcode ? served.has(postcode) : false,
  };
}

/** Dirección a partir de unas coordenadas (pin en el mapa o GPS del móvil). */
export async function addressFromCoords({ lat, lng }, { zone = "albacete" } = {}) {
  const served = codesFor(zone);
  if (GOOGLE_KEY) {
    try {
      const res = await fetchWithTimeout(
        `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}` +
          `&key=${encodeURIComponent(GOOGLE_KEY)}&language=es` +
          `&result_type=${encodeURIComponent("street_address|premise")}`,
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.status === "OK") {
          for (const r of data.results || []) {
            // Se guardan las coordenadas del punto elegido (el pin o el GPS),
            // no las del portal que devuelve Google: el cliente lo puso ahí.
            const item = itemFromGoogle(r.address_components, { lat, lng }, served);
            if (item) return item;
          }
        }
      }
    } catch {
      /* probar respaldo */
    }
  }

  try {
    const res = await fetchWithTimeout(`${PHOTON}/reverse?lat=${lat}&lon=${lng}&lang=default`, PHOTON_HEADERS);
    if (!res.ok) return null;
    const data = await res.json();
    const feature = (data?.features || [])[0];
    return feature ? formatFeature(feature, served) : null;
  } catch {
    return null;
  }
}

/**
 * Ubicación actual del móvil, ya convertida en dirección.
 * Devuelve { granted: false } si el usuario no da permiso, para que la pantalla
 * lo explique en vez de quedarse en silencio.
 */
export async function currentAddress() {
  const { granted } = await requestForegroundLocation("address");
  if (!granted) return { granted: false, address: null };

  const position = await Location.getCurrentPositionAsync({
    accuracy: Location.Accuracy.Balanced,
  });
  const address = await addressFromCoords({
    lat: position.coords.latitude,
    lng: position.coords.longitude,
  });
  return { granted: true, address };
}
