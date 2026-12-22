import { useCallback, useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useFocusEffect, useRouter } from "expo-router";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { afterModalClose } from "../../lib/afterModalClose";
import { useReloadOnReturn } from "../../lib/useReloadOnReturn";
import { supabase } from "../../lib/supabase";
import { useAuth } from "../../lib/auth";
import { fetchMyDriverProfile, isDriverProfileIncomplete } from "../../lib/driverProfile";
import { serviceOf } from "../../lib/services";
import { distanceKm } from "../../lib/eta";
import { euro } from "../../lib/money";
import { DEFAULT_TARIFFS, fetchTariffs } from "../../lib/tariffs";
import { commissionPctOf, counterGrossOf, netFromGross, stepNet } from "../../lib/commission";
import { stopTrackingIfIdle } from "../../lib/tracking";
import { ACTIVE_STATUSES, isActiveJob, isUpcomingJob, overlappingJobs, plannedStartOf } from "../../lib/activeJobs";
import { alertNewOffer } from "../../lib/sound";
import EmptyState from "../../components/EmptyState";
import { useDialog } from "../../components/Dialog";
import OfferCard from "../../components/OfferCard";
import OfferDetailSheet from "../../components/OfferDetailSheet";
import { Body, Button, Caption, Card, ErrorText, Heading, Loading, Title } from "../../components/ui";
import { KEYBOARD_DISMISS, useBottomPadding, useSheetBottomPadding } from "../../lib/layout";
import { colors, radius, spacing } from "../../theme";

/**
 * Ofertas del conductor (canvas 1i): interruptor de disponibilidad, avisos de
 * documentación y las ofertas cercanas con el precio que propone el cliente.
 *
 * Reglas heredadas de la web y que NO se pueden relajar:
 *  - Solo ve pedidos pendientes.
 *  - Los de furgoneta grande solo se muestran a conductores con furgón grande
 *    (un pequeño no puede hacerlos y aceptarlos bloqueaba el pedido).
 *  - Con el perfil incompleto no se trabaja: faltan documentos obligatorios.
 */

/** «Publicado hace 40 s» / «hace 6 min» / «hace 2 h». */
function publishedAgo(date, now) {
  const seconds = Math.max(0, Math.floor((now - new Date(date).getTime()) / 1000));
  if (seconds < 60) return `Publicado hace ${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Publicado hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Publicado hace ${hours} h`;
  return `Publicado hace ${Math.floor(hours / 24)} días`;
}

// Motivos de contraoferta del canvas 1j: se tocan, no se escriben.
const COUNTER_REASONS = ["Sin ascensor", "Carga voluminosa", "Hora punta"];

// Límites del servidor para una contraoferta (make_price_offer y la tabla
// price_offers, migración 0014): en BRUTO, lo que pagaría el cliente.
const OFFER_MIN_GROSS = 5;
const OFFER_MAX_GROSS = 500;

/** «42,5» / «42.50» / «42» → número; vacío o basura → NaN. */
function parseAmount(text) {
  const clean = String(text ?? "").replace(/\s|€/g, "").replace(",", ".");
  if (!/^\d+(\.\d{0,2})?$/.test(clean)) return NaN;
  return Number(clean);
}

/** Importe para el campo de texto: «42» o «42,50». */
function amountText(n) {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(".", ",");
}

export default function Ofertas() {
  // Aire al final para que ningun boton quede bajo la barra del sistema.
  const bottomPad = useBottomPadding();
  const counterSheetPad = useSheetBottomPadding(spacing.xl);
  const { user } = useAuth();
  const router = useRouter();
  const dialog = useDialog();
  const [profile, setProfile] = useState(null);
  // true = la última lectura del perfil FALLÓ (red, permisos). No es lo mismo
  // que no tener perfil: se conserva el último bueno y se ofrece reintentar.
  const [profileError, setProfileError] = useState(false);
  const [orders, setOrders] = useState(null);
  // Mis servicios vivos (aceptados o en marcha), incluidos los programados.
  const [myJobs, setMyJobs] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [accepting, setAccepting] = useState(null);
  const [error, setError] = useState("");
  // Mi posición, para calcular "a X km de ti" en cada oferta.
  const [myPos, setMyPos] = useState(null);
  // Negociación (canvas 1i/1j): mis contraofertas vivas y la hoja de contraofertar.
  const [myOffers, setMyOffers] = useState([]);
  // Pedidos que este conductor descartó («No me interesa»): no vuelven a salir.
  const [dismissed, setDismissed] = useState(new Set());
  // Oferta abierta en la hoja de detalle (antes de aceptar).
  const [detailFor, setDetailFor] = useState(null);
  const [counterFor, setCounterFor] = useState(null);
  // Lo que el conductor quiere cobrar ÉL (neto), como lo teclea. Lo que se
  // envía al servidor es el bruto equivalente (lo que pagaría el cliente).
  const [counterText, setCounterText] = useState("");
  // Bruto de partida al pulsar «Cambiar» ({ net, gross }): si el neto no se
  // toca, se reenvía este bruto y no sube un céntimo en cada pasada.
  const [counterAnchor, setCounterAnchor] = useState(null);
  // Tarifas vivas: de aquí sale la comisión vigente para enseñar el neto.
  const [tariffs, setTariffs] = useState(DEFAULT_TARIFFS);
  const [counterMessage, setCounterMessage] = useState("");
  const [negotiating, setNegotiating] = useState(false);
  // «Publicado hace X»: se refresca solo, si no envejece mal en pantalla.
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const loadMyOffers = useCallback(async () => {
    if (!user?.id) return;
    const { data } = await supabase
      .from("price_offers")
      .select("id, request_id, amount, status")
      .eq("driver_id", user.id)
      .eq("status", "pending");
    setMyOffers(data || []);
  }, [user?.id]);

  useEffect(() => {
    loadMyOffers();
  }, [loadMyOffers]);

  const myOfferFor = requestId => myOffers.find(o => o.request_id === requestId);

  /** El conductor acepta el precio que propuso el cliente (RPC: fija el
   *  final_price pactado, cosa que el update directo no puede). */
  const acceptAtClientPrice = async order => {
    setNegotiating(true);
    setError("");
    try {
      const { data, error: err } = await supabase.rpc("accept_at_client_price", {
        p_request_id: order.id,
      });
      if (err) throw err;
      supabase.functions
        .invoke("send-push", { body: { mode: "driver_assigned", order_id: data.id } })
        .catch(() => {});
      router.push(`/(conductor)/job/${data.id}`);
    } catch (err) {
      setError(err.message || "No se pudo aceptar.");
      await load();
    } finally {
      setNegotiating(false);
    }
  };

  const sendCounterOffer = async order => {
    if (!counterValid) return;
    setNegotiating(true);
    setError("");
    try {
      const { data, error: err } = await supabase.rpc("make_price_offer", {
        p_request_id: order.id,
        // Siempre el BRUTO, como hasta ahora: mismos campos y límites.
        p_amount: counterGross,
        p_message: counterMessage || null,
      });
      if (err) throw err;
      setCounterFor(null);
      setCounterMessage("");
      await loadMyOffers();
      // Push al cliente; sin Firebase aún cae en silencio.
      supabase.functions
        .invoke("send-push", { body: { mode: "price_offer", order_id: order.id, offer_id: data.id } })
        .catch(() => {});
    } catch (err) {
      setError(err.message || "No se pudo enviar la contraoferta.");
    } finally {
      setNegotiating(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { granted } = await Location.getForegroundPermissionsAsync();
        if (!granted) return; // no pedirlo aquí: se pide al aceptar un trabajo
        const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        if (active) setMyPos({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      } catch {}
    })();
    return () => {
      active = false;
    };
  }, []);

  /**
   * Un pedido PROGRAMADO se acepta con los ojos abiertos (petición 01/09):
   * la fecha es la del cliente, y el servidor no deja salir antes sin su
   * autorización. Se avisa antes de aceptar, no después.
   */
  const withScheduleWarning = (order, accept) => withOverlapWarning(order, () => scheduleWarning(order, accept));

  /**
   * Varios servicios programados están permitidos; si el nuevo cae a menos de
   * 2 h de otro mío, se avisa (sin impedirlo) antes de aceptar.
   */
  const withOverlapWarning = (order, next) => {
    const clashes = overlappingJobs(order, myJobs);
    if (!clashes.length) {
      next();
      return;
    }
    const fmt = d => d.toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    const lines = clashes
      .slice(0, 3)
      .map(job => {
        const at = plannedStartOf(job);
        return `· ${at && job.status === "accepted" ? fmt(at) : "en curso ahora"}: ${job.origin_address || "recogida"} → ${job.destination_address || "entrega"}`;
      })
      .join("\n");
    dialog.show({
      title: "Se solapa con otro servicio tuyo",
      message: `Este pedido queda a menos de 2 horas de:\n${lines}\n\nPuedes aceptarlo igualmente si te da tiempo a hacer los dos.`,
      actions: [
        { text: "Aceptar igualmente", onPress: next },
        { text: "Volver", style: "cancel" },
      ],
    });
  };

  const scheduleWarning = (order, accept) => {
    const when = order.scheduled_at ? new Date(order.scheduled_at) : null;
    if (!when || when.getTime() < Date.now() + 30 * 60 * 1000) {
      accept();
      return;
    }
    dialog.show({
      title: "Servicio programado",
      message: `El cliente lo ha programado para el ${when.toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}. Al aceptar te comprometes a esa hora; para adelantarla necesitarás que el cliente lo autorice desde la app.`,
      actions: [
        { text: "Aceptar para esa fecha", onPress: accept },
        { text: "Volver", style: "cancel" },
      ],
    });
  };

  /** Quitar un pedido de MI lista (el pedido sigue vivo para los demás). */
  const dismiss = async order => {
    // Primero en pantalla, luego en BD: descartar tiene que sentirse inmediato.
    setDismissed(prev => new Set(prev).add(order.id));
    setOrders(prev => (prev || []).filter(o => o.id !== order.id));
    await supabase
      .from("driver_dismissals")
      .insert({ driver_id: user.id, request_id: order.id })
      .then(({ error: err }) => {
        // Si ya estaba descartado (doble toque), el conflicto da igual.
        if (err && !String(err.message || "").includes("duplicate")) {
          setError("No se pudo ocultar la oferta: " + err.message);
        }
      });
  };

  const load = useCallback(async ({ freshTariffs = false } = {}) => {
    fetchTariffs({ force: freshTariffs }).then(setTariffs).catch(() => {});
    let prof;
    try {
      prof = await fetchMyDriverProfile(user);
    } catch {
      // Sin tocar perfil, pedidos ni servicio en curso: un fallo de red no
      // puede hacer creer al conductor que no tiene perfil ni trabajo.
      setProfileError(true);
      return;
    }
    setProfileError(false);
    setProfile(prof);

    if (!prof || prof.status !== "verified") {
      setOrders([]);
      setMyJobs([]);
      return;
    }

    // Un trabajo en curso manda sobre todo lo demás: es lo primero que el
    // conductor necesita ver al abrir la app.
    // Todos mis servicios vivos (no solo el último): los programados para más
    // adelante NO bloquean (lib/activeJobs.js) y sirven para avisar de solapes.
    const { data: mine, error: mineError } = await supabase
      .from("transport_requests")
      .select("id, status, service_type, origin_address, destination_address, estimated_price, final_price, scheduled_at, agreed_start_at, agreed_start_status, created_date")
      .eq("driver_id", user.id)
      .in("status", ACTIVE_STATUSES)
      .order("created_date", { ascending: false })
      .limit(20);
    // Si la consulta falla se conservan los servicios que ya se veían.
    if (!mineError) setMyJobs(mine || []);

    // Mis descartes van en la misma tanda: la RLS ya limita a los míos.
    const [{ data, error: ordersError }, { data: dis, error: disError }] = await Promise.all([
      supabase
        .from("transport_requests")
        .select("id, status, service_type, vehicle_type, origin_address, destination_address, origin_lat, origin_lng, origin_floors, origin_has_lift, destination_floors, destination_has_lift, estimated_price, proposed_price, needs_help, package_weight, distance_km, payment_method, cargo_description, cargo_photos, items_count, extra_hours, help_description, notes, scheduled_at, created_date")
        .eq("status", "pending")
        .order("created_date", { ascending: false })
        .limit(50),
      supabase.from("driver_dismissals").select("request_id"),
    ]);

    // Lectura fallida: se queda la lista que había (o vacía si es la primera),
    // en vez de borrarla o de quedarse en "Buscando pedidos…" para siempre.
    if (ordersError || disError) {
      setOrders(prev => prev ?? []);
      return;
    }

    const hidden = new Set((dis || []).map(d => d.request_id));
    setDismissed(hidden);

    // Filtro de tipos de servicio del perfil (null/vacío = todos), además de
    // la regla de furgón grande y de los descartes.
    const wanted = Array.isArray(prof.service_keys) && prof.service_keys.length
      ? new Set(prof.service_keys)
      : null;
    const visibles = (data || []).filter(
      o =>
        (prof.vehicle_type === "large" || o.vehicle_type !== "large") &&
        !hidden.has(o.id) &&
        (!wanted || wanted.has(serviceOf(o).key)),
    );

    // Si entra una oferta que no estaba y el conductor está disponible, se le
    // avisa con vibración: es lo que pidió el negocio para no perder pedidos
    // por no estar mirando el móvil.
    setOrders(prev => {
      const conocidas = new Set((prev || []).map(o => o.id));
      const hayNuevas = prev != null && prof.is_available && visibles.some(o => !conocidas.has(o.id));
      if (hayNuevas) alertNewOffer();
      return visibles;
    });
  }, [user]);

  useEffect(() => {
    if (user) load();
  }, [user, load]);

  // Volver a la pestaña REFRESCA: tras terminar un viaje, el aviso de
  // "servicio en curso" y la lista no pueden quedarse viejos si Realtime
  // se cayó (bug real reportado el 2026-08-18).
  useFocusEffect(
    useCallback(() => {
      if (user) {
        // Al volver a la pestaña, la comisión vigente se relee (si el admin la
        // cambió, el neto que se enseña cambia con ella).
        load({ freshTariffs: true });
        loadMyOffers();
      }
    }, [user, load, loadMyOffers]),
  );
  useReloadOnReturn(() => {
    if (!user) return;
    load();
    loadMyOffers();
  });

  // Ofertas en vivo: cuando un pedido nuevo entra (o uno pendiente cambia de
  // manos), la lista se recarga sola — sin el polling de 10 s de la web. El
  // debounce agrupa ráfagas de eventos en una sola recarga.
  useEffect(() => {
    if (!user) return;
    let timer = null;
    const channel = supabase
      .channel(`ofertas-conductor-${Math.random().toString(36).slice(2, 10)}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "transport_requests" },
        () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            load();
            loadMyOffers(); // si el cliente aceptó/rechazó, mi estado cambia
          }, 400);
        },
      )
      // Mis contraofertas: si el cliente la rechaza, la tarjeta debe dejar
      // de decir «Tu contraoferta…» sin esperar a cambiar de pestaña.
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "price_offers", filter: `driver_id=eq.${user.id}` },
        () => {
          clearTimeout(timer);
          timer = setTimeout(() => {
            load();
            loadMyOffers();
          }, 400);
        },
      )
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [user, load, loadMyOffers]);

  const toggleAvailable = async (value) => {
    if (!profile) return;
    setSaving(true);
    const { error: err } = await supabase
      .from("driver_profiles")
      .update({ is_available: value })
      .eq("id", profile.id);
    if (!err) {
      setProfile(prev => ({ ...prev, is_available: value }));
      // Al desconectarse deja de compartir posición: seguir emitiendo cuando ya
      // no se trabaja es gastar batería y publicar dónde está sin motivo.
      // Pero SOLO si no tiene un servicio en marcha: «No disponible» es para
      // no recibir ofertas nuevas, y apagar el GPS a mitad de un servicio
      // dejaba al cliente con la furgoneta congelada (revisión 15-dic-2026).
      if (!value) await stopTrackingIfIdle(user?.id).catch(() => {});
    } else {
      // Antes no se decía nada: el interruptor volvía solo y parecía roto.
      setError("No se pudo cambiar tu disponibilidad. Revisa la conexión y vuelve a intentarlo.");
    }
    setSaving(false);
  };

  /**
   * Aceptar con update CONDICIONADO a que siga pendiente: si otro conductor se
   * adelantó, el update no afecta a ninguna fila y se avisa en vez de robarle
   * el servicio. Es la misma protección anti-carrera que la web.
   */
  const accept = async (order) => {
    setAccepting(order.id);
    setError("");
    try {
      const { data: updated, error: err } = await supabase
        .from("transport_requests")
        .update({
          status: "accepted",
          driver_id: user.id,
          // El nombre del PERFIL primero: en cuentas invitadas por email
          // profiles.full_name está vacío y el cliente veía el correo del
          // conductor como nombre.
          driver_name: profile?.full_name || user?.user_metadata?.full_name || "Conductor",
          accepted_at: new Date().toISOString(),
        })
        .eq("id", order.id)
        .eq("status", "pending")
        .select();
      if (err) throw err;

      if (!updated || updated.length === 0) {
        setError("Otro conductor ha aceptado este servicio antes que tú.");
        await load();
        return;
      }

      supabase.functions
        .invoke("send-push", { body: { mode: "driver_assigned", order_id: order.id } })
        .catch(() => {});

      router.push(`/(conductor)/job/${order.id}`);
    } catch (err) {
      setError("No se pudo aceptar: " + (err.message || "error de conexión"));
    } finally {
      setAccepting(null);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  // El pedido desapareció de la lista con la hoja abierta (otro conductor lo
  // aceptó o el cliente lo canceló): se cierra, en vez de dejar un «Enviar»
  // que no hace nada. (Antes de cualquier return: es un hook.)
  const counterGone = counterFor != null && orders != null && !orders.some(o => o.id === counterFor);
  useEffect(() => {
    if (counterGone && !negotiating) setCounterFor(null);
  }, [counterGone, negotiating]);

  // Primera carga fallida: se pinta la pantalla con el aviso de reintentar en
  // vez de dejar "Buscando pedidos…" para siempre.
  if (orders === null && !profileError) return <Loading label="Buscando pedidos…" />;
  const offers = orders || [];

  const incomplete = profile && isDriverProfileIncomplete(profile);
  // Solo bloquea un servicio EN MARCHA o a menos de 60 min de su hora; los
  // programados para más tarde no impiden aceptar otros (lib/activeJobs.js).
  const activeJob = myJobs.find(job => isActiveJob(job, now)) || null;
  const upcomingJobs = myJobs
    .filter(job => isUpcomingJob(job, now))
    .sort((a, b) => plannedStartOf(a) - plannedStartOf(b));
  const blocked = !!activeJob || incomplete || profile?.docs_expired || !profile?.is_available;
  const counterOrder = offers.find(o => o.id === counterFor);
  const counterService = counterOrder ? serviceOf(counterOrder) : null;
  const counterBase = counterOrder ? Number(counterOrder.proposed_price) : 0;
  // Comisión vigente: un pedido libre aún no tiene la suya (se sella al aceptar).
  const pct = commissionPctOf(null, tariffs);
  const counterNet = parseAmount(counterText);
  // Si el neto no se ha tocado desde «Cambiar», se reenvía el bruto original.
  const counterGross = Number.isFinite(counterNet) ? counterGrossOf(counterNet, pct, counterAnchor) : NaN;
  // Neto mínimo y máximo equivalentes a los límites del servidor (en céntimos
  // enteros: el mínimo se redondea hacia arriba y el máximo hacia abajo).
  const netMin = Math.ceil(OFFER_MIN_GROSS * (100 - pct)) / 100;
  const netMax = Math.floor(OFFER_MAX_GROSS * (100 - pct)) / 100;
  const counterValid =
    Number.isFinite(counterGross) && counterGross >= OFFER_MIN_GROSS && counterGross <= OFFER_MAX_GROSS;
  const counterLimitMsg = !Number.isFinite(counterNet)
    ? "Escribe cuánto quieres cobrar tú, por ejemplo 45 o 45,50."
    : counterGross < OFFER_MIN_GROSS
      ? `Lo mínimo que puedes pedir es ${euro(netMin, 2)} para ti (el cliente pagaría ${euro(OFFER_MIN_GROSS)}).`
      : counterGross > OFFER_MAX_GROSS
        ? `Lo máximo que puedes pedir es ${euro(netMax, 2)} para ti (el cliente pagaría ${euro(OFFER_MAX_GROSS)}).`
        : "";
  const counterDelta = Number.isFinite(counterGross) ? Math.round((counterGross - counterBase) * 100) / 100 : 0;
  const setCounterNet = n => setCounterText(amountText(Math.max(0, n)));
  // +/− un euro conservando los céntimos (42,50 → 43,50 / 41,50).
  const stepCounter = d => setCounterNet(stepNet(Number.isFinite(counterNet) ? counterNet : 0, d));

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={["top", "left", "right"]}>
      {/* Cabecera blanca fija del canvas 1i: título, avatar y disponibilidad */}
      <View style={styles.headerBlock}>
        <View style={styles.headerTop}>
          <Heading>Ofertas</Heading>
          <View style={styles.avatar}>
            <Text style={styles.avatarInitial}>
              {(profile?.full_name || user?.email || "C").slice(0, 1).toUpperCase()}
            </Text>
          </View>
        </View>

        {profile && (
          <View style={[styles.availability, !profile.is_available && styles.availabilityOff]}>
            <View
              style={[
                styles.availabilityDot,
                { backgroundColor: profile.is_available ? colors.success : colors.subtle },
              ]}
            />
            <View style={{ flex: 1 }}>
              <Text
                style={[styles.availabilityTitle, !profile.is_available && { color: colors.mutedForeground }]}
              >
                {profile.is_available ? "Disponible" : "No disponible"}
              </Text>
              <Text
                style={[styles.availabilityHint, !profile.is_available && { color: colors.subtle }]}
              >
                {profile.is_available
                  ? "Recibes avisos de nuevos portes"
                  : "No te llegarán ofertas mientras esté apagado"}
              </Text>
            </View>
            <Switch
              value={!!profile.is_available}
              onValueChange={toggleAvailable}
              disabled={saving || profile.status !== "verified"}
              trackColor={{ true: colors.success, false: colors.hairline }}
              thumbColor="#FFFFFF"
            />
          </View>
        )}
      </View>

      <ScrollView
        contentContainerStyle={{ padding: 16, paddingHorizontal: spacing.screen, gap: 12, paddingBottom: bottomPad }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
      >
        {activeJob && (
          <Card style={{ borderColor: colors.primary, borderWidth: 2 }}>
            <Title>Tienes un servicio en curso</Title>
            <Caption>{activeJob.origin_address} → {activeJob.destination_address}</Caption>
            <Button
              title="Continuar servicio"
              onPress={() => router.push(`/(conductor)/job/${activeJob.id}`)}
            />
          </Card>
        )}

        {/* Programados para más tarde: no bloquean, pero tienen que estar a mano */}
        {upcomingJobs.length > 0 && (
          <Card>
            <Title>{upcomingJobs.length === 1 ? "Tienes 1 servicio programado" : `Tienes ${upcomingJobs.length} servicios programados`}</Title>
            <Caption>Puedes aceptar otros pedidos mientras tanto. Una hora antes, el programado pasa a ser tu servicio en curso.</Caption>
            {upcomingJobs.map(job => (
              <Pressable
                key={job.id}
                onPress={() => router.push(`/(conductor)/job/${job.id}`)}
                style={styles.upcomingRow}
                accessibilityRole="button"
              >
                <View style={{ flex: 1 }}>
                  <Text style={styles.upcomingWhen}>
                    {plannedStartOf(job)?.toLocaleString("es-ES", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                  </Text>
                  <Caption numberOfLines={1}>{job.origin_address} → {job.destination_address}</Caption>
                </View>
                <Ionicons name="chevron-forward" size={18} color={colors.mutedForeground} />
              </Pressable>
            ))}
          </Card>
        )}

        <ErrorText>{error}</ErrorText>

        {profileError && (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body style={{ fontFamily: "DMSans_700Bold" }}>No se pudo cargar tu perfil.</Body>
            <Caption>Revisa la conexión y vuelve a intentarlo.</Caption>
            <Button title="Reintentar" icon="refresh" onPress={onRefresh} loading={refreshing} />
          </Card>
        )}

        {/* "Sin perfil" SOLO cuando la consulta salió bien y no encontró nada. */}
        {!profile && !profileError && (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body>Todavía no tienes perfil de conductor.</Body>
            <Caption>Completa tu alta en clicyvoy.es/ser-conductor o pídelo a la empresa.</Caption>
          </Card>
        )}

        {/* Cada estado con su mensaje: un perfil suspendido o rechazado no
            está "pendiente", y decírselo así lo dejaba esperando algo que no
            iba a llegar (petición 01/09). */}
        {profile && profile.status === "suspended" && (
          <Card style={{ backgroundColor: "#FEF2F2", borderColor: colors.destructive }}>
            <Body style={{ fontFamily: "DMSans_700Bold", color: colors.destructive }}>
              Tu perfil está suspendido.
            </Body>
            <Caption>
              No recibirás ofertas mientras siga así. Ponte en contacto con ClicyVoy para
              aclararlo: portemaniafurgo@gmail.com o el teléfono de la empresa.
            </Caption>
          </Card>
        )}
        {profile && profile.status === "rejected" && (
          <Card style={{ backgroundColor: "#FEF2F2", borderColor: colors.destructive }}>
            <Body style={{ fontFamily: "DMSans_700Bold", color: colors.destructive }}>
              Tu alta no ha sido aprobada.
            </Body>
            <Caption>Si crees que es un error, escribe a ClicyVoy y lo revisamos contigo.</Caption>
          </Card>
        )}
        {profile && !["verified", "suspended", "rejected"].includes(profile.status) && (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body>Tu perfil está pendiente de verificación.</Body>
            <Caption>
              La empresa está revisando tu documentación. En cuanto la apruebe empezarás a ver
              pedidos — también pasa por aquí cada vez que subes o sustituyes un documento.
            </Caption>
          </Card>
        )}

        {incomplete && (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body>Te faltan documentos obligatorios.</Body>
            <Caption>Complétalos en tu perfil para poder aceptar servicios.</Caption>
          </Card>
        )}

        {profile?.docs_expired && (
          <Card style={{ backgroundColor: "#FEF2F2", borderColor: colors.destructive }}>
            <Body style={{ fontFamily: "DMSans_700Bold", color: colors.destructive }}>
              Tienes documentación caducada.
            </Body>
            <Caption>
              No recibirás ofertas hasta subir el documento en vigor desde tu perfil.
            </Caption>
          </Card>
        )}

        {/* Cabecera de la lista: cuántas y en vivo (canvas 1i) */}
        {offers.length > 0 && (
          <View style={styles.sectionHeader}>
            <Text style={styles.overline}>
              {offers.length} {offers.length === 1 ? "oferta cerca de ti" : "ofertas cerca de ti"}
            </Text>
            <View style={styles.liveBadge}>
              <View style={styles.liveDot} />
              <Text style={styles.liveText}>En vivo</Text>
            </View>
          </View>
        )}

        {offers.length === 0 ? (
          // Sin datos por un fallo no se dice "no hay ofertas": ya lo explica
          // el aviso de arriba.
          profileError && orders === null ? null : (
            <EmptyState
              title="Aún no hay ofertas"
              hint="Te avisamos en cuanto entre un porte cerca. Mantén el GPS activo para aparecer primero."
            />
          )
        ) : (
          offers.map(order => {
            const service = serviceOf(order);
            const pickup =
              order.origin_lat && order.origin_lng
                ? { lat: order.origin_lat, lng: order.origin_lng }
                : null;
            const km = myPos && pickup ? distanceKm(myPos, pickup) : null;
            const negotiable = order.proposed_price != null;
            const mine = myOfferFor(order.id);
            return (
              <OfferCard
                key={order.id}
                order={order}
                service={service}
                publishedLabel={publishedAgo(order.created_date, now)}
                distanceLabel={km != null ? `a ${km.toFixed(1).replace(".", ",")} km de ti` : null}
                pickup={pickup}
                negotiable={negotiable}
                myOffer={mine}
                blocked={blocked}
                busy={accepting === order.id || negotiating}
                onAccept={() =>
                  withScheduleWarning(order, () => (negotiable ? acceptAtClientPrice(order) : accept(order)))
                }
                pct={pct}
                onCounter={() => {
                  setCounterFor(order.id);
                  // Se abre en lo que cobraría con la tarifa calculada: es el
                  // precio que la empresa considera justo para ese servicio.
                  setCounterAnchor(null);
                  setCounterNet(Math.round(netFromGross(order.estimated_price || order.proposed_price || 40, pct)));
                  setCounterMessage("");
                }}
                onDetails={() => setDetailFor(order.id)}
                onDismiss={() => dismiss(order)}
                onChangeCounter={() => {
                  setCounterFor(order.id);
                  const startNet = netFromGross(mine.amount, pct);
                  setCounterAnchor({ net: startNet, gross: Number(mine.amount) });
                  setCounterNet(startNet);
                  setCounterMessage("");
                }}
              />
            );
          })
        )}
      </ScrollView>
      {/* Todo lo que pidió el cliente, ANTES de aceptar */}
      {(() => {
        const order = offers.find(o => o.id === detailFor);
        if (!order) return null;
        const negotiable = order.proposed_price != null;
        return (
          <OfferDetailSheet
            order={order}
            service={serviceOf(order)}
            visible
            busy={accepting === order.id || negotiating}
            blocked={blocked}
            pct={pct}
            onClose={() => setDetailFor(null)}
            onAccept={() => {
              setDetailFor(null);
              // Puede sacar un aviso: en iPhone, cuando esta hoja ya se ha cerrado.
              afterModalClose(() =>
                withScheduleWarning(order, () => (negotiable ? acceptAtClientPrice(order) : accept(order))),
              );
            }}
            onCounter={() => {
              setDetailFor(null);
              afterModalClose(() => setCounterFor(order.id));
              setCounterAnchor(null);
              setCounterNet(Math.round(netFromGross(order.estimated_price || order.proposed_price || 40, pct)));
              setCounterMessage("");
            }}
          />
        );
      })()}

      {/* Hoja de contraoferta (canvas 1j): importe grande con +/−, atajos y motivo */}
      <Modal
        visible={counterFor != null}
        transparent
        animationType="slide"
        onRequestClose={() => !negotiating && setCounterFor(null)}
      >
        {/* «padding» en los dos sistemas, como el chat (ChatThread.js): con la
            app de borde a borde Android ya no encoge la ventana y el teclado
            tapaba el importe y el motivo. */}
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <Pressable style={styles.backdrop} onPress={() => !negotiating && setCounterFor(null)} />
          <View style={[styles.counterSheet, counterSheetPad]}>
            <View style={styles.sheetHandle} />

            {/* Con scroll: en iPhone, con el teclado abierto la hoja no cabe y
                «Enviar» quedaba debajo del teclado, sin forma de cerrarlo (el
                numérico no trae tecla para eso). */}
            <ScrollView
              style={{ flexShrink: 1, flexGrow: 0 }}
              contentContainerStyle={{ gap: spacing.md }}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={KEYBOARD_DISMISS}
              showsVerticalScrollIndicator={false}
            >
              {counterOrder ? (
                <View style={styles.header}>
                  <Caption>
                    {counterService?.label || "Servicio"}
                    {counterOrder.needs_help ? " · con ayuda" : ""}
                  </Caption>
                  <View style={{ alignItems: "flex-end" }}>
                    <Text style={styles.counterClientPrice}>{euro(netFromGross(counterBase, pct), 2)} para ti</Text>
                    <Caption>el cliente ofrece {euro(counterBase, 2)}</Caption>
                  </View>
                </View>
              ) : null}

              <Title>Tu contraoferta</Title>
              <Caption>
                Escribe lo que quieres cobrar TÚ. Te enseñamos lo que pagaría el cliente (con la comisión
                de ClicyVoy del {pct} %). Di también por qué: con motivo se acepta el doble de veces.
              </Caption>

              {/* Importe que cobra el conductor: se teclea o con +/−. Debajo, lo
                  que pagaría el cliente, que es lo que se envía. */}
              <View style={styles.counterRow}>
                <Pressable
                  onPress={() => stepCounter(-1)}
                  style={styles.stepper}
                  hitSlop={6}
                  accessibilityLabel="Un euro menos"
                >
                  <Ionicons name="remove" size={22} color={colors.primary} />
                </Pressable>
                <View style={{ alignItems: "center", flex: 1 }}>
                  <Caption>Tú cobras</Caption>
                  <View style={styles.counterInputRow}>
                    <TextInput
                      value={counterText}
                      onChangeText={t => setCounterText(t.replace(/[^0-9.,]/g, ""))}
                      keyboardType="decimal-pad"
                      inputMode="decimal"
                      selectTextOnFocus
                      maxLength={7}
                      style={styles.counterBigInput}
                      accessibilityLabel="Lo que quieres cobrar tú, en euros"
                    />
                    <Text style={styles.counterBig}>€</Text>
                  </View>
                  {Number.isFinite(counterGross) ? (
                    <Caption style={{ textAlign: "center" }}>
                      El cliente pagará {euro(counterGross, 2)}
                      {counterDelta !== 0
                        ? ` (${counterDelta > 0 ? "+" : "−"}${euro(Math.abs(counterDelta), 2)} sobre su oferta)`
                        : " (igual que su oferta)"}
                    </Caption>
                  ) : null}
                </View>
                <Pressable
                  onPress={() => stepCounter(1)}
                  style={styles.stepper}
                  hitSlop={6}
                  accessibilityLabel="Un euro más"
                >
                  <Ionicons name="add" size={22} color={colors.primary} />
                </Pressable>
              </View>
              {counterLimitMsg ? <ErrorText>{counterLimitMsg}</ErrorText> : null}

              {/* Atajos: lo que cobrarías con la tarifa y dos escalones por encima */}
              <View style={styles.chips}>
                {[0, 2, 5].map(extra => {
                  const value = Math.round(netFromGross(counterOrder?.estimated_price || counterBase, pct) + extra);
                  const active = counterNet === value;
                  return (
                    <Pressable
                      key={extra}
                      onPress={() => setCounterNet(value)}
                      style={[styles.chip, active && styles.chipOn]}
                    >
                      <Text style={[styles.chipText, active && { color: colors.primary }]}>
                        {euro(value)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.overline}>Motivo (opcional)</Text>
              <View style={styles.chips}>
                {COUNTER_REASONS.map(reason => {
                  const active = counterMessage.includes(reason);
                  return (
                    <Pressable
                      key={reason}
                      onPress={() =>
                        setCounterMessage(prev =>
                          prev.includes(reason)
                            ? prev.replace(reason, "").replace(/\s*·\s*$/, "").trim()
                            : prev
                              ? `${prev} · ${reason}`
                              : reason,
                        )
                      }
                      style={[styles.chip, active && styles.chipOn]}
                    >
                      <Text style={[styles.chipText, active && { color: colors.primary }]}>{reason}</Text>
                    </Pressable>
                  );
                })}
              </View>
              <TextInput
                value={counterMessage}
                onChangeText={setCounterMessage}
                placeholder="Y si quieres, cuéntaselo con tus palabras…"
                placeholderTextColor={colors.subtle}
                style={styles.counterInput}
                multiline
              />

              <Button
                title={
                  counterValid
                    ? `Enviar · cobras ${euro(counterNet, 2)}`
                    : "Enviar contraoferta"
                }
                loading={negotiating}
                disabled={!counterValid}
                onPress={() => counterOrder && sendCounterOffer(counterOrder)}
              />
              <Button title="Cancelar" variant="plain" disabled={negotiating} onPress={() => setCounterFor(null)} />
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  upcomingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.hairline,
    marginTop: spacing.xs,
  },
  upcomingWhen: { fontSize: 14, fontFamily: "DMSans_700Bold", color: colors.foreground, textTransform: "capitalize" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  // Cabecera blanca del canvas 1i
  headerBlock: {
    backgroundColor: colors.card,
    paddingHorizontal: spacing.screen,
    paddingTop: 10,
    paddingBottom: 18,
    gap: 16,
  },
  headerTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitial: { fontSize: 15, fontFamily: "Poppins_600SemiBold", color: colors.primary },
  availability: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.successBg,
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  availabilityOff: { backgroundColor: colors.background },
  availabilityDot: { width: 10, height: 10, borderRadius: 5 },
  availabilityTitle: { fontSize: 15, fontFamily: "Poppins_600SemiBold", color: "#0B6E4F" },
  availabilityHint: { fontSize: 12, fontFamily: "DMSans_400Regular", color: "#0B8C63", marginTop: 2 },
  sectionHeader: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between" },
  overline: { fontSize: 12, fontFamily: "DMSans_500Medium", color: colors.subtle, textTransform: "uppercase" },
  liveBadge: { flexDirection: "row", alignItems: "center", gap: 5 },
  liveDot: { width: 7, height: 7, borderRadius: radius.full, backgroundColor: colors.success },
  liveText: { fontSize: 11.5, fontFamily: "DMSans_500Medium", color: "#0B8C63" },
  myOfferBox: { backgroundColor: colors.primarySoft, borderRadius: radius.md, padding: spacing.md, gap: 4 },
  backdrop: { flex: 1, minHeight: 64, backgroundColor: "#00000066" },
  counterSheet: {
    flexShrink: 1,
    backgroundColor: colors.card,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    padding: spacing.lg,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  sheetHandle: {
    alignSelf: "center",
    width: 44,
    height: 4,
    borderRadius: radius.full,
    backgroundColor: colors.border,
  },
  counterClientPrice: { fontSize: 17, fontFamily: "Poppins_700Bold", color: colors.foreground },
  counterRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  stepper: {
    width: 46,
    height: 46,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  counterBig: { fontSize: 34, fontFamily: "Poppins_700Bold", color: colors.foreground },
  counterInputRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 4 },
  counterBigInput: {
    fontSize: 34,
    fontFamily: "Poppins_700Bold",
    color: colors.foreground,
    minWidth: 70,
    textAlign: "center",
    paddingVertical: 0,
    borderBottomWidth: 2,
    borderBottomColor: colors.primarySoft,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  chipText: { fontSize: 13, fontFamily: "DMSans_500Medium", color: colors.mutedForeground },
  counterInput: {
    backgroundColor: colors.secondary,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: 14,
    fontFamily: "DMSans_400Regular",
    color: colors.foreground,
    minHeight: 60,
  },
});
