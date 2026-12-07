/**
 * Comisión de ClicyVoy y parte del conductor — ÚNICA fuente en la app.
 * (Copia exacta de `src/lib/commission.js` de la web: si tocas una, toca la otra.)
 *
 * Desde la migración 0033 cada pedido guarda `commission_pct` al asignarse
 * conductor. Las pantallas usan la del pedido y, si aún no tiene (pedido
 * libre, o la migración no se ha aplicado), la vigente de
 * `app_settings.tariffs`. Así, subir la comisión NO recalcula ganancias ni
 * liquidaciones pasadas.
 *
 * Todo lo que se GUARDA en la base de datos sigue en BRUTO (lo que paga el
 * cliente). El neto del conductor es solo conversión para enseñarla. Las
 * cuentas se hacen en céntimos enteros para no arrastrar decimales.
 */

const DEFAULT_PCT = 15;

const toNumber = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Porcentaje de comisión de un pedido: el sellado o, si no, el vigente. */
export function commissionPctOf(order, tariffs) {
  const own = order?.commission_pct;
  if (own !== null && own !== undefined && own !== "" && toNumber(own) !== null) return toNumber(own);
  const live = toNumber(tariffs?.commission_pct);
  return live ?? DEFAULT_PCT;
}

/** Porcentaje acotado a [0, 99] para que nunca dé un neto negativo o una división por cero. */
const safePct = (pct) => Math.min(99, Math.max(0, toNumber(pct) ?? DEFAULT_PCT));

/** Bruto del pedido: lo que paga el cliente (pactado o calculado). */
export function grossOf(order) {
  return toNumber(order?.final_price) || toNumber(order?.estimated_price) || 0;
}

/**
 * Bruto de un pedido LIBRE si el conductor lo acepta tal cual: el precio que
 * ofrece el cliente (proposed_price → final_price al aceptar) o, si no ofrece
 * nada, el calculado.
 */
export function acceptGrossOf(order) {
  return toNumber(order?.proposed_price) || grossOf(order);
}

/** Neto del conductor a partir de un bruto, redondeado a céntimos. */
export function netFromGross(gross, pct) {
  const cents = Math.round((toNumber(gross) || 0) * 100);
  return Math.round((cents * (100 - safePct(pct))) / 100) / 100;
}

/**
 * Bruto que tiene que pagar el cliente para que el conductor cobre `net`,
 * redondeado a céntimos HACIA ARRIBA (el conductor nunca cobra menos de lo
 * que tecleó; como mucho un céntimo más).
 */
export function grossFromNet(net, pct) {
  const netCents = Math.round((toNumber(net) || 0) * 100);
  // Entero exacto: netCents·100 / (100 − pct). Se resta un epsilon antes del
  // ceil para que 70 / 0,7 no salga 100,01 por la coma flotante.
  return Math.ceil((netCents * 100) / (100 - safePct(pct)) - 1e-9) / 100;
}

/**
 * Bruto a enviar en una contraoferta. Si el conductor deja el neto tal cual se
 * le rellenó desde un bruto conocido (`anchor = { net, gross }`, p. ej. al
 * pulsar «Cambiar» en su contraoferta), se reenvía ESE bruto: convertir
 * bruto → neto → bruto redondea hacia arriba y subía un céntimo en cada pasada.
 */
export function counterGrossOf(net, pct, anchor) {
  const n = toNumber(net);
  if (n === null) return NaN;
  const anchorNet = toNumber(anchor?.net);
  const anchorGross = toNumber(anchor?.gross);
  if (anchorNet !== null && anchorGross !== null && Math.round(n * 100) === Math.round(anchorNet * 100)) {
    return anchorGross;
  }
  return grossFromNet(n, pct);
}

/** Neto ± `delta` euros conservando los céntimos (42,50 → 43,50 / 41,50). */
export function stepNet(net, delta) {
  const n = toNumber(net);
  const cents = (n === null ? 0 : Math.round(n * 100)) + Math.round((toNumber(delta) || 0) * 100);
  return Math.max(0, cents) / 100;
}

/** Parte del conductor de un pedido (sin propina). */
export function driverNetOf(order, tariffs) {
  return netFromGross(grossOf(order), commissionPctOf(order, tariffs));
}

/** Comisión de ClicyVoy de un pedido (bruto − neto, para que cuadre al céntimo). */
export function commissionOf(order, tariffs) {
  const gross = grossOf(order);
  return Math.round((gross - driverNetOf(order, tariffs)) * 100) / 100;
}

/**
 * ¿Este pedido paga el Bizum a ClicyVoy (y no al conductor)? Migración 0036:
 * ajuste `app_settings.bizum.bizum_to_platform_since`; nulo = regla antigua.
 * Solo cuenta para pedidos CREADOS desde esa fecha, para no cambiar
 * liquidaciones pasadas. (Misma regla que bizum_to_platform() en la BD.)
 */
export function bizumToPlatform(order, bizum) {
  if (order?.payment_method !== "bizum") return false;
  const raw = bizum?.bizum_to_platform_since;
  if (!raw) return false;
  const since = new Date(raw).getTime();
  const created = new Date(order?.created_date).getTime();
  if (!Number.isFinite(since) || !Number.isFinite(created)) return false;
  return created >= since;
}

/**
 * ¿El conductor cobra en mano (efectivo o Bizum)? Entonces debe la comisión.
 * Un Bizum pagado a ClicyVoy (`bizum` = ajuste de la 0036) cuenta como
 * tarjeta: es ClicyVoy quien debe al conductor su neto. Sin el ajuste, la
 * regla antigua.
 */
export function isCashLike(order, bizum) {
  if (order?.payment_method === "cash") return true;
  return order?.payment_method === "bizum" && !bizumToPlatform(order, bizum);
}
