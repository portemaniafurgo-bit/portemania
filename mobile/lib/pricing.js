import { SERVICES, resolveServiceKey, serviceOf } from "./services";

/**
 * Motor de precios — puro e isomorfo (lo usan la landing en servidor, el
 * asistente en cliente y los tests).
 *
 * Las tarifas viven en `app_settings.tariffs` y las edita el admin en Ajustes.
 * ÚNICA fuente de precios de la web: landing, páginas de servicio, asistente y
 * términos legales leen de aquí. La autoridad final es el servidor —
 * `public.compute_quote(payload)` en Supabase aplica esta misma fórmula y es
 * quien fija el importe que se cobra (ver migración 0010). Si tocas una regla
 * aquí, tócala también allí.
 */
export const DEFAULT_TARIFFS = {
  // Porte — precio cerrado, recogida y entrega a pie de calle
  porte_base: 49, // "portes desde 49 €" (lanzamiento, nov-2026)
  porte_item: 3, // por cada objeto a partir del primero
  porte_help: 15, // ayuda del conductor en el porte (canvas 1e)
  // Mini mudanza — furgoneta grande, 2 h incluidas
  mudanza_base: 99,
  mudanza_extra_hour: 25,
  mudanza_help: 39,
  mudanza_floor: 15, // por planta sin ascensor, solo con ayuda contratada
  porte_floor: 7, // la planta del porte es más barata que la de la mudanza (01/09)
  mudanza_stop: 20, // por parada intermedia
  // Compra en tienda — a pie de calle (sube solo con ascensor), hasta 3 productos, con firma
  tienda_base: 40,
  // Envío de paquetes (precio fijo por tramo de peso)
  pkg_light: 7.99, // 0–9 kg
  pkg_medium: 9.99, // 10–19 kg
  pkg_heavy: 11.99, // 20–30 kg
  pkg_villarrobledo: 19.99, // hasta 10 kg, entrega en 24 h
  // Comunes
  commission_pct: 15,
  // Descuento por pagar con tarjeta: empuja el pago por la app, que deja
  // rastro y evita el "te lo dejo en X si me lo pagas en mano".
  card_discount_porte: 2,
  card_discount_mudanza_pct: 3,
  // IVA de las facturas. El precio que ve el cliente ya lo incluye: aquí solo
  // sirve para desglosar base e impuesto en el documento.
  vat_rate: 21,
};

/** Horas incluidas en el precio base de la mini mudanza. */
export const INCLUDED_HOURS = 2;

/** Nadie puede ofrecer menos de esto, por barato que salga el cálculo. */
export const MIN_OFFER = 30;

/** Suelo real de la oferta del cliente: el mayor entre 30 € y el 60 % de la tarifa. */
export function offerFloor(total) {
  return Math.max(MIN_OFFER, Math.ceil((Number(total) || 0) * 0.6));
}

/** Paradas intermedias que se permiten añadir en una mini mudanza. */
export const MAX_STOPS = 3;

/** Tramos de peso del envío dentro de Albacete (máx. 30 kg). */
export const PACKAGE_WEIGHTS = [
  { key: "light", label: "0 – 9 kg", priceKey: "pkg_light", hint: "Sobres, paquetes y cajas ligeras" },
  { key: "medium", label: "10 – 19 kg", priceKey: "pkg_medium", hint: "Cajas medianas" },
  { key: "heavy", label: "20 – 30 kg", priceKey: "pkg_heavy", hint: "Cajas pesadas (máximo 30 kg)" },
];

/** Villarrobledo tiene un único tramo: hasta 10 kg con entrega en 24 h. */
export const VILLARROBLEDO_WEIGHTS = [
  {
    key: "vr_light",
    label: "Hasta 10 kg",
    priceKey: "pkg_villarrobledo",
    hint: "Entre Albacete y Villarrobledo, en cualquier sentido · entrega en 24 h",
  },
];

const ALL_WEIGHTS = [...PACKAGE_WEIGHTS, ...VILLARROBLEDO_WEIGHTS];

/** Tramos disponibles según la zona de entrega. */
export function weightsForZone(zone) {
  return zone === "villarrobledo" ? VILLARROBLEDO_WEIGHTS : PACKAGE_WEIGHTS;
}

/** Etiqueta legible del tramo (para conductor, admin y resúmenes). */
export function packageWeightLabel(weight) {
  return ALL_WEIGHTS.find((w) => w.key === weight)?.label || "";
}

/**
 * Nombre del servicio de un pedido tal y como se enseña en listados, correos y
 * pantallas de seguimiento ("Envío de paquete · 10 – 19 kg").
 */
export function serviceSummary(row) {
  const service = serviceOf(row);
  if (service.key === "paquete" && row?.package_weight) {
    return `${service.label} · ${packageWeightLabel(row.package_weight)}`;
  }
  return service.label;
}

const num = (tariffs, key) => Number(tariffs?.[key] ?? DEFAULT_TARIFFS[key]) || 0;

/**
 * Plantas sin ascensor que el cliente puede elegir (y cobrar) por dirección.
 * El servidor (compute_quote) sigue topando en 20: ningún cliente puede enviar
 * más de 8 (web hasta 8, app antigua hasta 5), así que ambos cálculos coinciden.
 */
export const MAX_FLOORS = 8;

/** Plantas que se cobran en una dirección: 0 si hay ascensor o no se ha indicado. */
export function billableFloors(hasLift, floors) {
  if (hasLift !== false) return 0;
  return Math.max(0, Math.min(MAX_FLOORS, Number(floors) || 0));
}

/** Paradas intermedias con dirección escrita. */
export function countStops(stops) {
  return (stops || []).filter((s) => String(s?.address || "").trim()).length;
}

/**
 * Precio de un pedido con su desglose línea a línea.
 *
 * El desglose es lo que ve el cliente antes de confirmar y lo que se guarda en
 * `price_breakdown`: ningún concepto puede llegar al total sin haberse mostrado
 * antes en el asistente.
 *
 * @returns {{ total: number, lines: {key:string,label:string,amount:number}[] }}
 */
export function quoteRequest(tariffs, form = {}) {
  const service = SERVICES[resolveServiceKey(form.service || form.service_type)] || SERVICES.porte;
  const lines = [];
  const add = (key, label, amount) => {
    if (amount) lines.push({ key, label, amount: round2(amount) });
  };

  if (service.key === "paquete") {
    // Villarrobledo en cualquiera de los dos sentidos (01/09): mismo precio.
    const intercity = form.destination_zone === "villarrobledo" || form.origin_zone === "villarrobledo";
    const zone = intercity ? "villarrobledo" : "albacete";
    const bracket = weightsForZone(zone).find((w) => w.key === form.package_weight);
    if (!bracket) return { total: 0, lines: [] };
    add(
      "base",
      intercity
        ? `Envío Albacete ↔ Villarrobledo · ${bracket.label}`
        : `Envío de paquete · ${bracket.label}`,
      num(tariffs, bracket.priceKey),
    );
    return { total: round2(sum(lines)), lines };
  }

  add("base", baseLabel(service), num(tariffs, service.priceKey));

  // Porte: el primer objeto va en el precio base; los demás se cobran aparte.
  if (service.key === "porte" && service.hasItemsLimit) {
    const extra = Math.max(0, (Number(form.items_count) || 1) - 1);
    add("items", `${plural(extra, "objeto")} adicional${extra === 1 ? "" : "es"}`, extra * num(tariffs, "porte_item"));
  }

  if (service.hasExtraHours) {
    const hours = Math.max(0, Number(form.extra_hours) || 0);
    add("extra_hours", `${hours} h extra`, hours * num(tariffs, "mudanza_extra_hour"));
  }

  // Las plantas solo se cobran con ayuda contratada: sin ayuda el servicio es a
  // pie de calle y el conductor no sube.
  if (service.hasHelp && form.needs_help) {
    add(
      "help",
      "Ayuda del conductor",
      num(tariffs, service.key === "porte" ? "porte_help" : "mudanza_help"),
    );

    if (service.hasAccess) {
      const floorPrice = num(tariffs, service.key === "porte" ? "porte_floor" : "mudanza_floor");
      const origin = billableFloors(form.origin_has_lift, form.origin_floors);
      const destination = billableFloors(form.destination_has_lift, form.destination_floors);
      add("origin_floors", `Recogida sin ascensor · ${plural(origin, "planta")}`, origin * floorPrice);
      add("destination_floors", `Entrega sin ascensor · ${plural(destination, "planta")}`, destination * floorPrice);
    }
  }

  if (service.hasStops) {
    const stops = countStops(form.stops);
    add("stops", `${plural(stops, "parada")} adicional${stops === 1 ? "" : "es"}`, stops * num(tariffs, "mudanza_stop"));
  }

  // Descuento por pagar con tarjeta, como línea visible del desglose: 2 € en el
  // porte y 3 % en la mini mudanza.
  const beforeDiscount = sum(lines);
  if (form.payment_method === "card" && beforeDiscount > 0) {
    const discount =
      service.key === "mini_mudanza"
        ? round2((beforeDiscount * num(tariffs, "card_discount_mudanza_pct")) / 100)
        : service.key === "porte"
          ? Math.min(num(tariffs, "card_discount_porte"), beforeDiscount)
          : 0;
    if (discount > 0) lines.push({ key: "card_discount", label: "Descuento por pago con tarjeta", amount: -discount });
  }

  return { total: round2(sum(lines)), lines };
}

/** Precio "desde" que se muestra en la home y en las landings de cada servicio. */
export function servicePriceFrom(tariffs, key) {
  if (key === "paquete") return num(tariffs, "pkg_light");
  const service = SERVICES[key];
  return service?.priceKey ? num(tariffs, service.priceKey) : 0;
}

function baseLabel(service) {
  if (service.key === "mini_mudanza") return `Mini mudanza · ${INCLUDED_HOURS} h incluidas`;
  if (service.key === "porte_tienda") return "Compra en tienda · entrega con firma";
  return "Porte · precio cerrado";
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sum = (lines) => lines.reduce((acc, l) => acc + l.amount, 0);
const round2 = (n) => Math.round(n * 100) / 100;
