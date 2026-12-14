/**
 * ¿El pedido ya está en (o más allá de) la fase que se acaba de pedir?
 *
 * Sirve para no enseñar «No se pudo actualizar el estado» cuando la fase SÍ
 * se guardó: respuesta perdida por la red tras guardarse, o un segundo toque
 * cuando el primero ya había avanzado (el servidor contesta «El viaje ya
 * estaba iniciado» o «Espera N segundos»). Misma lógica que
 * advance_job_phase (0026). Copia exacta de `mobile/lib/phases.js` de la app.
 */
export function phaseDone(order, phase) {
  if (!order) return false;
  const s = order.status;
  switch (phase) {
    case "start_to_pickup":
      return ["in_transit", "picked_up", "delivered"].includes(s);
    case "arrived_pickup":
      return !!order.arrived_pickup_at || ["picked_up", "delivered"].includes(s);
    case "picked_up":
      return ["picked_up", "delivered"].includes(s);
    case "start_to_destination":
      return !!order.to_destination_at || s === "delivered";
    case "arrived_dropoff":
      return !!order.arrived_dropoff_at || s === "delivered";
    case "finish":
      return s === "delivered";
    default:
      return false;
  }
}

/**
 * Fase del servicio contada al CLIENTE. El conductor tiene seis pasos (0021)
 * y el pedido solo tres estados en marcha; las fases intermedias son marcas de
 * tiempo. Mirar solo `status` hacía que, tras «He llegado», el cliente siguiera
 * leyendo «En camino a la recogida». Misma regla que `clientPhaseText` de la
 * Edge Function send-push (avisos push).
 *
 * - key: "assigned" | "to_pickup" | "at_pickup" | "loaded" | "to_dropoff" |
 *   "at_dropoff" | "delivered" | null
 * - title: lo que se rotula en la hoja del pedido
 * - arrived: el conductor está parado en una punta (no se enseña tiempo de llegada)
 */
export function clientPhase(order) {
  if (!order) return { key: null, title: null, arrived: false };
  switch (order.status) {
    case "accepted":
      return { key: "assigned", title: "Conductor asignado", arrived: false };
    case "in_transit":
      return order.arrived_pickup_at
        ? { key: "at_pickup", title: "Tu conductor ha llegado a la recogida", arrived: true }
        : { key: "to_pickup", title: "En camino a la recogida", arrived: false };
    case "picked_up":
      if (order.arrived_dropoff_at) {
        return { key: "at_dropoff", title: "Tu conductor ha llegado con la carga", arrived: true };
      }
      return order.to_destination_at
        ? { key: "to_dropoff", title: "En camino a la entrega", arrived: false }
        : { key: "loaded", title: "Carga recogida", arrived: true };
    case "delivered":
      return { key: "delivered", title: "Entregado", arrived: false };
    default:
      return { key: null, title: null, arrived: false };
  }
}

/** Línea de fases que ve el cliente, en orden (las claves de clientPhase). */
export const CLIENT_TIMELINE = [
  { key: "pending", label: "Buscando conductor" },
  { key: "assigned", label: "Conductor asignado" },
  { key: "to_pickup", label: "En camino a la recogida" },
  { key: "at_pickup", label: "Ha llegado a la recogida" },
  { key: "loaded", label: "Carga recogida" },
  { key: "to_dropoff", label: "En camino a la entrega" },
  { key: "at_dropoff", label: "Ha llegado con la carga" },
  { key: "delivered", label: "Entregado" },
];

/** Posición de la fase actual en CLIENT_TIMELINE (-1 si no está en el recorrido). */
export function clientTimelineIndex(order) {
  if (order?.status === "pending") return 0;
  const { key } = clientPhase(order);
  return CLIENT_TIMELINE.findIndex(step => step.key === key);
}
