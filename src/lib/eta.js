"use client";

/**
 * Geocodificación de direcciones y tiempo estimado de llegada por carretera.
 * La ruta sale del router público de OpenStreetMap (OSRM), gratis y sin clave.
 */

// OJO: escrita así, entera. Next solo incrusta las NEXT_PUBLIC_ que se leen con
// process.env.NOMBRE literal. Ver docs/GOOGLE-MAPS.md.
const GOOGLE_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY || "";

/**
 * Provincia de Albacete (caja aproximada), no solo la capital: Villarrobledo
 * (39.27, -2.60) es zona de entrega de paquetes.
 */
const PROVINCE = { latMin: 38.0, latMax: 39.6, lngMin: -2.95, lngMax: -0.9 };
const inProvince = ({ lat, lng } = {}) =>
  Number.isFinite(lat) &&
  Number.isFinite(lng) &&
  lat >= PROVINCE.latMin &&
  lat <= PROVINCE.latMax &&
  lng >= PROVINCE.lngMin &&
  lng <= PROVINCE.lngMax;

/** fetch con tiempo límite: al cortar, lanza y el llamador cae a su respaldo. */
async function fetchWithTimeout(url, options = {}, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Centro del pueblo, de la provincia o del CP: Google lo devuelve cuando no
// encuentra la calle, y no sirve como destino.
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
const isVague = (types) => (types || []).length > 0 && types.every((t) => VAGUE_TYPES.has(t));

/**
 * Geocodifica una dirección de la provincia de Albacete (capital, Villarrobledo…).
 * Primario: Google Geocoding (si hay clave). Respaldos: Photon y Nominatim.
 * Si el navegador bloquea la llamada a Google, el catch cae a Photon.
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
            if (isVague(r.types)) continue;
            const { lat, lng } = r.geometry?.location || {};
            if (inProvince({ lat, lng })) return { lat, lng };
          }
        }
      }
    } catch {
      /* probar respaldo (red, tiempo agotado o CORS) */
    }
  }

  try {
    const bbox = `${PROVINCE.lngMin},${PROVINCE.latMin},${PROVINCE.lngMax},${PROVINCE.latMax}`;
    const res = await fetchWithTimeout(
      `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=3&lat=38.9943&lon=-1.8585&bbox=${bbox}&lang=default`,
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
      { headers: { Accept: "application/json" } },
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

export async function fetchRouteEta(from, to) {
  if (!from?.lat || !from?.lng || !to?.lat || !to?.lng) return null;
  try {
    // overview=full + geojson: además de duración/distancia, la GEOMETRÍA de la
    // ruta para dibujarla en el mapa (estilo Uber).
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson&alternatives=false`;
    const res = await fetch(url);
    if (!res.ok) return haversineEta(from, to);
    const data = await res.json();
    const route = data?.routes?.[0];
    if (!route) return haversineEta(from, to);
    return {
      minutes: Math.max(1, Math.round(route.duration / 60)),
      km: Math.round(route.distance / 100) / 10,
      // GeoJSON viene [lng, lat]; Leaflet quiere [lat, lng]
      coords: (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng]),
    };
  } catch {
    return haversineEta(from, to);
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
function haversineEta(from, to) {
  const km = distanceKm(from, to) * 1.3;
  return {
    minutes: Math.max(1, Math.round((km / 20) * 60)),
    km: Math.round(km * 10) / 10,
    coords: [
      [from.lat, from.lng],
      [to.lat, to.lng],
    ],
  };
}
