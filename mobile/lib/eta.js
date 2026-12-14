/**
 * Geocodificación de direcciones y tiempo estimado de llegada por carretera.
 * La ruta sale de la Routes API de Google si la app lleva clave; si no, o si
 * Google falla, del router público de OpenStreetMap (OSRM), gratis y sin clave.
 */
import { GOOGLE_KEY, PROVINCE, USER_AGENT, decodePolyline, fetchWithTimeout, inProvince, isVague } from "./google";

/**
 * Geocodifica una dirección de la provincia de Albacete (capital, Villarrobledo…).
 * Primario: Google Geocoding (si hay clave). Respaldos: Photon y Nominatim,
 * con un User-Agent propio (con el de React Native responden 403).
 * Devuelve { lat, lng } o null. Uso ligero: una vez por pedido, con caché del caller.
 */
export async function geocodeAlbacete(address) {
  if (!address) return null;
  // Evitar "..., Albacete, Albacete": solo añadimos la ciudad si no está ya.
  const q = /albacete/i.test(address) ? address : `${address}, Albacete`;

  if (GOOGLE_KEY) {
    try {
      const bounds = `${PROVINCE.latMin},${PROVINCE.lngMin}|${PROVINCE.latMax},${PROVINCE.lngMax}`;
      const res = await fetchWithTimeout(
        `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(q)}` +
          `&key=${encodeURIComponent(GOOGLE_KEY)}&language=es&region=es` +
          `&components=${encodeURIComponent("country:ES")}&bounds=${encodeURIComponent(bounds)}`,
      );
      if (res.ok) {
        const data = await res.json();
        if (data?.status === "OK") {
          for (const r of data.results || []) {
            // El centro del pueblo o de la provincia no vale como destino.
            if (isVague(r.types)) continue;
            const { lat, lng } = r.geometry?.location || {};
            if (inProvince({ lat, lng })) return { lat, lng };
          }
        }
      }
    } catch {
      /* probar respaldo */
    }
  }

  try {
    const bbox = `${PROVINCE.lngMin},${PROVINCE.latMin},${PROVINCE.lngMax},${PROVINCE.latMax}`;
    const res = await fetchWithTimeout(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=3&lat=38.9943&lon=-1.8585&bbox=${bbox}&lang=default`,
      { headers: { "User-Agent": USER_AGENT } },
    );
    if (res.ok) {
      const data = await res.json();
      for (const f of data?.features || []) {
        const [lng, lat] = f.geometry?.coordinates || [];
        if (inProvince({ lat, lng })) return { lat, lng };
      }
    }
  } catch {
    /* probar respaldo */
  }

  try {
    const viewbox = `${PROVINCE.lngMin},${PROVINCE.latMax},${PROVINCE.lngMax},${PROVINCE.latMin}`;
    const res = await fetchWithTimeout(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q + ", España")}&format=json&limit=1&countrycodes=es&viewbox=${viewbox}&bounded=1`,
      { headers: { Accept: "application/json", "User-Agent": USER_AGENT } },
    );
    if (!res.ok) return null;
    const hit = (await res.json())?.[0];
    if (!hit) return null;
    const point = { lat: parseFloat(hit.lat), lng: parseFloat(hit.lon) };
    return inProvince(point) ? point : null;
  } catch {
    return null;
  }
}

/**
 * Ruta por carretera con la Routes API de Google (computeRoutes). Devuelve la
 * misma forma que la de OSRM, o null si no hay clave o falla (y entonces se
 * prueba OSRM). Sin tráfico (TRAFFIC_UNAWARE): es la tarifa básica y basta
 * para el tiempo estimado; el recálculo cada 45 s ya corrige la marcha.
 */
async function googleRoute(from, to) {
  if (!GOOGLE_KEY) return null;
  try {
    const res = await fetchWithTimeout(
      "https://routes.googleapis.com/directions/v2:computeRoutes",
      {
        method: "POST",
        headers: {
          "X-Goog-Api-Key": GOOGLE_KEY,
          "Content-Type": "application/json",
          // Solo lo que se usa: Google factura según los campos pedidos.
          "X-Goog-FieldMask": "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline",
        },
        body: JSON.stringify({
          origin: { location: { latLng: { latitude: from.lat, longitude: from.lng } } },
          destination: { location: { latLng: { latitude: to.lat, longitude: to.lng } } },
          travelMode: "DRIVE",
          routingPreference: "TRAFFIC_UNAWARE",
          languageCode: "es",
        }),
      },
      10_000,
    );
    if (!res.ok) return null;
    const route = (await res.json())?.routes?.[0];
    if (!route) return null;
    // La duración llega como texto: "123s".
    const seconds = parseFloat(String(route.duration ?? "").replace(/s$/, ""));
    const meters = Number(route.distanceMeters);
    const coords = decodePolyline(route.polyline?.encodedPolyline);
    if (!Number.isFinite(seconds) || !Number.isFinite(meters) || coords.length < 2) return null;
    return {
      minutes: Math.max(1, Math.round(seconds / 60)),
      km: Math.round(meters / 100) / 10,
      seconds,
      meters,
      coords,
    };
  } catch {
    return null;
  }
}

export async function fetchRouteEta(from, to) {
  if (!from?.lat || !from?.lng || !to?.lat || !to?.lng) return null;
  // Primero Google (si hay clave); si no responde bien, OSRM como siempre.
  const fromGoogle = await googleRoute(from, to);
  if (fromGoogle) return fromGoogle;
  // React Native no pone tiempo límite a fetch: un servidor de demo colgado
  // dejaría la petición abierta para siempre. A los 10 s se corta y va la
  // estimación en línea recta (el catch de abajo).
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    // overview=full + geojson: además de duración/distancia, la GEOMETRÍA de la
    // ruta para dibujarla en el mapa (estilo Uber).
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&alternatives=false`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return straightLineEta(from, to);
    const data = await res.json();
    const route = data?.routes?.[0];
    if (!route) return straightLineEta(from, to);
    return {
      minutes: Math.max(1, Math.round(route.duration / 60)),
      km: Math.round(route.distance / 100) / 10,
      // Sin redondear, para recalcular lo que queda sobre la misma ruta.
      seconds: route.duration,
      meters: route.distance,
      // GeoJSON viene [lng, lat]; Leaflet quiere [lat, lng]
      coords: (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
    };
  } catch {
    return straightLineEta(from, to);
  } finally {
    clearTimeout(timer);
  }
}

/** Distancia en línea recta (km) — para detectar "está llegando" (~100 m). */
export function distanceKm(from, to) {
  if (!from?.lat || !to?.lat) return Infinity;
  const R = 6371;
  const dLat = ((to.lat - from.lat) * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((from.lat * Math.PI) / 180) * Math.cos((to.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Fallback si el router público no responde: distancia en línea recta ×1.3
// (factor urbano) a ~20 km/h; la "ruta" es la línea recta entre ambos puntos.
// Va marcada como `approximate`: el mapa no debe confundirla con una ruta de
// verdad ni sustituir con ella una buena que ya tenga.
export function straightLineEta(from, to) {
  const km = distanceKm(from, to) * 1.3;
  return {
    minutes: Math.max(1, Math.round((km / 20) * 60)),
    km: Math.round(km * 10) / 10,
    coords: [
      [from.lat, from.lng],
      [to.lat, to.lng],
    ],
    approximate: true,
  };
}
