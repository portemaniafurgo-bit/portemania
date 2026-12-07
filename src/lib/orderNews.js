"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/entities";

/**
 * Web del cliente: cuántos pedidos vivos tienen una novedad sin ver, para el
 * número junto a «Mis pedidos» del menú. Mismas reglas que la app
 * (mobile/lib/badges.js):
 *   - contraoferta de un conductor sin responder,
 *   - el conductor canceló y se vuelve a buscar otro,
 *   - el conductor propone otra fecha.
 * Se apaga al abrir el pedido (/order/<id>).
 *
 * «Visto» vive en este navegador (localStorage), como FIRMA de lo visto con
 * horas del servidor: sin tablas nuevas. UN canal Realtime para todo el
 * menú (no uno por página) y recarga al volver a la pestaña.
 */
const KEY = "order_seen_v1";
const LIVE = ["scheduled", "pending", "accepted", "in_transit", "picked_up"];

function readSeen() {
  try {
    return JSON.parse(window.localStorage.getItem(KEY) || "{}") || {};
  } catch {
    return {};
  }
}
function writeSeen(value) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    /* sin almacenamiento: el número volverá a salir, nada más */
  }
}
const ms = (iso) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

function signature(order, offers) {
  const pending = order.status === "pending" && !order.driver_id
    ? offers.filter((o) => o.request_id === order.id)
    : [];
  const offer = pending.reduce((max, o) => (ms(o.created_date) > ms(max) ? o.created_date : max), null);
  const cancel = ["pending", "scheduled"].includes(order.status) && !order.driver_id && order.driver_cancel_at
    ? order.driver_cancel_at
    : null;
  const proposal = order.status === "accepted" && order.agreed_start_status === "proposed" && order.agreed_start_at
    ? order.agreed_start_at
    : null;
  return { offer, cancel, proposal };
}

function hasNews(sig, seen) {
  if (sig.offer && (!seen?.offer || ms(sig.offer) > ms(seen.offer))) return true;
  if (sig.cancel && sig.cancel !== seen?.cancel) return true;
  if (sig.proposal && sig.proposal !== seen?.proposal) return true;
  return false;
}

/** Número de pedidos con novedad. `enabled` solo en el menú de cliente. */
export function useClientOrderNews(userId, pathname, enabled = true) {
  const [count, setCount] = useState(0);
  const activeOrderId = (/^\/order\/([^/?]+)/.exec(pathname || "") || [])[1] || null;
  // El pedido abierto, para las recargas que llegan por el canal.
  const activeRef = useRef(activeOrderId);
  useEffect(() => {
    activeRef.current = activeOrderId;
  }, [activeOrderId]);

  const refresh = useCallback(async () => {
    if (!userId || !enabled) return;
    try {
      const { data: orders } = await supabase
        .from("transport_requests")
        .select("id, status, driver_id, driver_cancel_at, agreed_start_status, agreed_start_at")
        .eq("created_by_id", userId)
        .in("status", LIVE)
        .limit(50);
      const list = orders || [];
      const pendingIds = list.filter((o) => o.status === "pending" && !o.driver_id).map((o) => o.id);
      let offers = [];
      if (pendingIds.length) {
        const { data } = await supabase
          .from("price_offers")
          .select("request_id, created_date")
          .in("request_id", pendingIds)
          .eq("status", "pending");
        offers = data || [];
      }
      const active = activeRef.current;
      const seen = readSeen();
      let n = 0;
      for (const order of list) {
        const sig = signature(order, offers);
        if (order.id === active) seen[order.id] = sig;
        else if (hasNews(sig, seen[order.id])) n += 1;
      }
      const liveIds = new Set(list.map((o) => o.id));
      for (const id of Object.keys(seen)) if (!liveIds.has(id)) delete seen[id];
      writeSeen(seen);
      setCount(n);
    } catch {
      /* sin red: se reintenta con el siguiente evento o al volver a la pestaña */
    }
  }, [userId, enabled]);

  // Al entrar o salir de un pedido: marcar visto y recontar (en el siguiente
  // turno, cuando activeRef ya apunta al pedido nuevo).
  useEffect(() => {
    const timer = setTimeout(refresh, 0);
    return () => clearTimeout(timer);
  }, [refresh, activeOrderId]);

  useEffect(() => {
    if (!userId || !enabled) return;
    let timer = null;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 700);
    };
    const channel = supabase
      .channel(`order-news-${Math.random().toString(36).slice(2, 10)}`)
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "transport_requests", filter: `created_by_id=eq.${userId}` },
        later,
      )
      .on("postgres_changes", { event: "*", schema: "public", table: "price_offers" }, later)
      .subscribe();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      supabase.removeChannel(channel);
    };
  }, [userId, enabled, refresh]);

  return count;
}
