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
