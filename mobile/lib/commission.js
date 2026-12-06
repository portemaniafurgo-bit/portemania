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

/** Parte del conductor de un pedido (sin propina). */
export function driverNetOf(order, tariffs) {
  return netFromGross(grossOf(order), commissionPctOf(order, tariffs));
}

/** Comisión de ClicyVoy de un pedido (bruto − neto, para que cuadre al céntimo). */
export function commissionOf(order, tariffs) {
  const gross = grossOf(order);
  return Math.round((gross - driverNetOf(order, tariffs)) * 100) / 100;
}

/** ¿El conductor cobra en mano (efectivo o Bizum)? Entonces debe la comisión. */
export function isCashLike(order) {
  return order?.payment_method === "cash" || order?.payment_method === "bizum";
}
