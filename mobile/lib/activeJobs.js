/**
 * ¿Qué servicios del conductor cuentan como «trabajo activo»? (petición: «un
 * servicio programado no debe bloquear al conductor para aceptar otros»).
 *
 * Copia exacta en `src/lib/activeJobs.js` de la web (si tocas una, toca la otra).
 * Regla única para la app (ofertas, pantalla del servicio y seguimiento GPS):
 *   · Empezado (in_transit / picked_up): siempre activo.
 *   · Aceptado SIN hora (o con la hora ya cerca): activo.
 *   · Aceptado con hora futura: NO cuenta hasta que el conductor lo empieza o
 *     faltan menos de 60 minutos. Puede tener varios así.
 *
 * La hora que manda es la misma que usa el servidor para dejar salir
 * (advance_job_phase, 0026): la acordada con el cliente si está confirmada; si
 * no, la programada.
 */

export const ACTIVE_STATUSES = ["accepted", "in_transit", "picked_up"];
export const DUE_SOON_MS = 60 * 60 * 1000;
export const OVERLAP_MS = 2 * 60 * 60 * 1000;

/** Hora prevista del servicio (Date) o null si es «cuanto antes». */
export function plannedStartOf(job) {
  if (!job) return null;
  const raw = job.agreed_start_status === "confirmed" && job.agreed_start_at ? job.agreed_start_at : job.scheduled_at;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** ¿Este servicio bloquea ahora al conductor (cuenta como trabajo activo)? */
export function isActiveJob(job, now = Date.now()) {
  if (!job || !ACTIVE_STATUSES.includes(job.status)) return false;
  if (job.status !== "accepted") return true;
  const planned = plannedStartOf(job);
  return !planned || planned.getTime() - now < DUE_SOON_MS;
}

/** Aceptado con hora futura que todavía no bloquea. */
export function isUpcomingJob(job, now = Date.now()) {
  return !!job && job.status === "accepted" && !isActiveJob(job, now);
}

/**
 * Servicios míos que se solapan (menos de 2 h entre horas) con `order` si lo
 * acepto. Un pedido sin hora cuenta como «ahora». Solo se avisa: no impide.
 */
export function overlappingJobs(order, myJobs, now = Date.now()) {
  const at = (plannedStartOf(order) || new Date(now)).getTime();
  return (myJobs || []).filter(job => {
    if (!job || job.id === order?.id || !ACTIVE_STATUSES.includes(job.status)) return false;
    const other = plannedStartOf(job);
    const t = other && job.status === "accepted" ? other.getTime() : now;
    return Math.abs(t - at) < OVERLAP_MS;
  });
}
