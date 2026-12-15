import { createContext, createElement, useCallback, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { uniqueChannel } from "./orders";

/**
 * Avisos dentro de la app: los globos con número de las pestañas.
 *
 *  - CLIENTE, pestaña «Mis pedidos»: pedidos vivos con una novedad que aún no
 *    ha visto — contraoferta de un conductor sin responder, el conductor
 *    canceló y se vuelve a buscar otro, o el conductor propone otra fecha.
 *    Se apaga al abrir ese pedido.
 *  - CONDUCTOR, pestaña «Ofertas»: el cliente aceptó o rechazó su oferta, o
 *    subió el precio que ofrece en un pedido donde él tiene oferta pendiente.
 *    Se apaga al abrir la pestaña.
 *
 * Además publica `version`, que cambia con cada mensaje de chat nuevo: el
 * globo de no leídos del chat (ChatBubbleButton) y la lista de pedidos se
 * recuentan con él, en vivo.
 *
 * UN solo canal Realtime por sesión (en el layout de pestañas del rol), no uno
 * por pantalla, y recarga al volver la app a primer plano (si el socket se
 * durmió, ahí se pone al día).
 *
 * «Visto» vive en el dispositivo (AsyncStorage), sin tablas nuevas: es una
 * ayuda de interfaz, como los no leídos del chat (lib/unread.js). Se guarda
 * como FIRMA de lo visto (la última contraoferta, la marca de cancelación, la
 * fecha propuesta...) con horas del servidor, no con la hora del móvil: un
 * reloj del teléfono adelantado no puede esconder un aviso.
 */

const CLIENT_KEY = "order_seen_v1";
const DRIVER_KEY = "driver_offers_seen_v1";
const LIVE = ["scheduled", "pending", "accepted", "in_transit", "picked_up"];

async function readJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
async function writeJson(key, value) {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* sin almacenamiento: el globo volverá a salir, nada más */
  }
}
const ms = iso => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
};

// ---------------------------------------------------------------- cliente

/** Lo que cuenta como novedad de un pedido, en forma de firma. */
function clientSignature(order, offers) {
  const pendingOffers = order.status === "pending" && !order.driver_id
    ? offers.filter(o => o.request_id === order.id)
    : [];
  const lastOffer = pendingOffers.reduce((max, o) => (ms(o.created_date) > ms(max) ? o.created_date : max), null);
  const cancelled = ["pending", "scheduled"].includes(order.status) && !order.driver_id && order.driver_cancel_at
    ? order.driver_cancel_at
    : null;
  const proposal = order.status === "accepted" && order.agreed_start_status === "proposed" && order.agreed_start_at
    ? order.agreed_start_at
    : null;
  return { offer: lastOffer, cancel: cancelled, proposal };
}

function clientHasNews(sig, seen) {
  if (sig.offer && (!seen?.offer || ms(sig.offer) > ms(seen.offer))) return true;
  if (sig.cancel && sig.cancel !== seen?.cancel) return true;
  if (sig.proposal && sig.proposal !== seen?.proposal) return true;
  return false;
}

async function loadClient(userId, activeOrderId) {
  // Un fallo de lectura NO es «no hay nada»: antes borraba el registro de
  // lo visto y, al volver la red, todo salía como nuevo. Se lanza y el
  // llamador reintenta más tarde sin escribir nada.
  const { data: orders, error: ordersError } = await supabase
    .from("transport_requests")
    .select("id, status, driver_id, driver_cancel_at, agreed_start_status, agreed_start_at")
    .eq("created_by_id", userId)
    .in("status", LIVE)
    .limit(50);
  if (ordersError) throw ordersError;
  const list = orders || [];
  const pendingIds = list.filter(o => o.status === "pending" && !o.driver_id).map(o => o.id);
  let offers = [];
  if (pendingIds.length) {
    const { data, error } = await supabase
      .from("price_offers")
      .select("request_id, created_date")
      .in("request_id", pendingIds)
      .eq("status", "pending");
    if (error) throw error;
    offers = data || [];
  }

  const seen = await readJson(CLIENT_KEY, {});
  const news = [];
  let dirty = false;
  for (const order of list) {
    const sig = clientSignature(order, offers);
    if (order.id === activeOrderId) {
      // Lo está viendo ahora mismo: visto, y no cuenta.
      seen[order.id] = sig;
      dirty = true;
    } else if (clientHasNews(sig, seen[order.id])) {
      news.push(order.id);
    }
  }
  // Pedidos que ya no están vivos: fuera del registro (que no crezca).
  const liveIds = new Set(list.map(o => o.id));
  for (const id of Object.keys(seen)) {
    if (!liveIds.has(id)) {
      delete seen[id];
      dirty = true;
    }
  }
  if (dirty) await writeJson(CLIENT_KEY, seen);
  return news;
}

// ---------------------------------------------------------------- conductor

async function loadDriver(userId, onOffersTab) {
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const { data: offers, error: offersError } = await supabase
    .from("price_offers")
    .select("id, request_id, status")
    .eq("driver_id", userId)
    .gte("updated_date", since)
    .limit(200);
  if (offersError) throw offersError;
  const mine = offers || [];
  const decided = mine.filter(o => o.status === "accepted" || o.status === "rejected").map(o => o.id);
  const pendingReq = [...new Set(mine.filter(o => o.status === "pending").map(o => o.request_id))];
  let prices = {};
  if (pendingReq.length) {
    const { data, error } = await supabase
      .from("transport_requests")
      .select("id, status, proposed_price, estimated_price")
      .in("id", pendingReq);
    if (error) throw error;
    for (const r of data || []) {
      if (r.status === "pending") prices[r.id] = Number(r.proposed_price ?? r.estimated_price ?? 0);
    }
  }

  const stored = await readJson(DRIVER_KEY, null);
  // Primera vez (o abriendo la pestaña de ofertas): lo actual es lo visto.
  if (!stored || onOffersTab) {
    await writeJson(DRIVER_KEY, { decided, prices });
    return 0;
  }
  const seenDecided = new Set(stored.decided || []);
  const basePrices = { ...(stored.prices || {}) };
  let count = decided.filter(id => !seenDecided.has(id)).length;
  let dirty = false;
  for (const [id, price] of Object.entries(prices)) {
    if (basePrices[id] === undefined) {
      // Oferta hecha después de la última visita: su precio de partida es este.
      basePrices[id] = price;
      dirty = true;
    } else if (price > basePrices[id]) {
      count += 1;
    }
  }
  if (dirty) await writeJson(DRIVER_KEY, { decided: stored.decided || [], prices: basePrices });
  return count;
}

// ---------------------------------------------------------------- proveedor

const BadgesContext = createContext({ count: 0, newsIds: [], version: 0, refresh: () => {} });

/**
 * `role`: "client" | "driver". `pathname`: la ruta actual (usePathname del
 * layout), para saber qué pedido está abierto (cliente) o si está en la
 * pestaña de ofertas (conductor).
 */
export function BadgesProvider({ role, userId, pathname, children }) {
  const [count, setCount] = useState(0);
  const [newsIds, setNewsIds] = useState([]);
  const [version, setVersion] = useState(0);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;
  // ¿La recarga anterior fue en la pestaña de ofertas? Al aceptar desde ahí,
  // el servidor rechaza también la oferta pendiente del propio conductor
  // (accept_at_client_price, 0014) y la app le lleva al trabajo: esa primera
  // recarga al salir cuenta como vista, o le saldría un +1 de su propia oferta.
  const wasOnOffersRef = useRef(false);

  const activeOrderId = role === "client" ? (/^\/order\/([^/?]+)/.exec(pathname || "") || [])[1] || null : null;
  const onOffersTab = role === "driver" && /^\/ofertas\/?$/.test(pathname || "");

  const refresh = useCallback(async () => {
    if (!userId) return;
    try {
      const path = pathRef.current || "";
      if (role === "driver") {
        const onTab = /^\/ofertas\/?$/.test(path);
        const treatAsSeen = onTab || wasOnOffersRef.current;
        wasOnOffersRef.current = onTab;
        setCount(await loadDriver(userId, treatAsSeen));
      } else {
        const active = (/^\/order\/([^/?]+)/.exec(path) || [])[1] || null;
        const ids = await loadClient(userId, active);
        setNewsIds(ids);
        setCount(ids.length);
      }
    } catch {
      /* sin red: se reintenta con el siguiente evento o al volver a la app */
    }
  }, [role, userId]);

  // Al cambiar de pantalla: entrar o salir de un pedido (cliente) o de la
  // pestaña de ofertas (conductor) marca como visto y recalcula.
  useEffect(() => {
    refresh();
  }, [refresh, activeOrderId, onOffersTab]);

  // Un canal para todo, y al volver a primer plano.
  useEffect(() => {
    if (!userId) return;
    let timer = null;
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(refresh, 700);
    };
    const channel = supabase.channel(uniqueChannel(`badges-${role}`));
    if (role === "driver") {
      channel
        .on("postgres_changes", { event: "*", schema: "public", table: "price_offers", filter: `driver_id=eq.${userId}` }, later)
        // El precio que ofrece el cliente vive en el pedido (la RLS ya limita
        // los eventos a los pedidos que este conductor puede ver).
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "transport_requests" }, later);
    } else {
      channel
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "transport_requests", filter: `created_by_id=eq.${userId}` },
          later,
        )
        .on("postgres_changes", { event: "*", schema: "public", table: "price_offers" }, later);
    }
    channel
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages" }, () => {
        setVersion(v => v + 1);
      })
      .subscribe();

    const sub = AppState.addEventListener("change", state => {
      if (state === "active") {
        refresh();
        setVersion(v => v + 1);
      }
    });
    return () => {
      clearTimeout(timer);
      sub.remove();
      supabase.removeChannel(channel);
    };
  }, [role, userId, refresh]);

  return createElement(BadgesContext.Provider, { value: { count, newsIds, version, refresh } }, children);
}

/** { count, newsIds, version, refresh } del rol actual. Fuera del proveedor, ceros. */
export const useBadges = () => useContext(BadgesContext);

/** Para `tabBarBadge`: nada con 0, «9+» con muchos. */
export function badgeLabel(n) {
  if (!n) return undefined;
  return n > 9 ? "9+" : n;
}
