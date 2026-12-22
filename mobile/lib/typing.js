import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";

/**
 * «Escribiendo…» en el chat del pedido.
 *
 * Va por BROADCAST de Realtime, no por base de datos: es información que vive
 * dos segundos y no merece una fila ni un histórico. Cada parte anuncia que
 * está escribiendo y la otra lo ve; si deja de llegar el aviso, desaparece
 * solo a los 4 segundos.
 */

/**
 * Un canal por pedido, COMPARTIDO por las pantallas que lo usan a la vez (el
 * botón flotante del pedido sigue montado debajo del chat). Con el mismo
 * nombre Supabase devuelve el mismo canal, así que al cerrar el chat se
 * quitaba también el del botón, y ya no volvía a avisar.
 */
const shared = new Map(); // orderId → { channel, listeners: Set }

function joinTyping(orderId, listener) {
  let entry = shared.get(orderId);
  if (!entry) {
    const listeners = new Set();
    const channel = supabase.channel(`typing-${orderId}`, {
      config: { broadcast: { self: false } },
    });
    channel
      .on("broadcast", { event: "typing" }, ({ payload }) => {
        listeners.forEach(fn => fn(payload));
      })
      .subscribe();
    entry = { channel, listeners };
    shared.set(orderId, entry);
  }
  entry.listeners.add(listener);
  return {
    channel: entry.channel,
    leave: () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size) return;
      shared.delete(orderId);
      supabase.removeChannel(entry.channel);
    },
  };
}

export function useTyping(orderId, { user, enabled = true } = {}) {
  const [partnerTyping, setPartnerTyping] = useState(false);
  const channelRef = useRef(null);
  const lastSent = useRef(0);
  const hideTimer = useRef(null);

  useEffect(() => {
    if (!orderId || !enabled) return;

    const { channel, leave } = joinTyping(orderId, payload => {
      // Lo propio no cuenta: solo interesa que escriba el otro.
      if (!payload?.from || payload.from === user?.id) return;
      setPartnerTyping(true);
      clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setPartnerTyping(false), 4000);
    });

    channelRef.current = channel;
    return () => {
      clearTimeout(hideTimer.current);
      setPartnerTyping(false);
      leave();
      channelRef.current = null;
    };
  }, [orderId, enabled, user?.id]);

  /** Llamar en cada tecla: se limita solo a un aviso cada 1,5 s. */
  const notifyTyping = () => {
    const now = Date.now();
    if (!channelRef.current || now - lastSent.current < 1500) return;
    lastSent.current = now;
    channelRef.current.send({
      type: "broadcast",
      event: "typing",
      payload: { from: user?.id },
    });
  };

  return { partnerTyping, notifyTyping };
}
