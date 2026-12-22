import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Dimensions, Image, Linking, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { format } from "date-fns";
import { es } from "date-fns/locale";
import { supabase } from "../../../lib/supabase";
import { useAuth } from "../../../lib/auth";
import { fetchMyDriverProfile } from "../../../lib/driverProfile";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { STATUS_LABELS, useOrder } from "../../../lib/orders";
import { serviceOf } from "../../../lib/services";
import { euro } from "../../../lib/money";
import { DEFAULT_TARIFFS, fetchTariffs } from "../../../lib/tariffs";
import { bizumToPlatform, commissionOf, driverNetOf, isCashLike } from "../../../lib/commission";
import { useBizum } from "../../../lib/bizum";
import { geocodeAlbacete } from "../../../lib/eta";
import {
  clearArrivalTarget,
  setArrivalTarget,
  startTracking,
  stopTrackingIfIdle,
  trackingHealth,
} from "../../../lib/tracking";
import { isActiveJob } from "../../../lib/activeJobs";
import { phaseDone } from "../../../lib/phases";
import { requestForegroundLocation, showIosTrackingDisclosure } from "../../../lib/locationDisclosure";
import TrackingMap from "../../../components/TrackingMap";
import { isStillRepeat, pickFix } from "../../../lib/geo";
import ChatBubbleButton from "../../../components/ChatBubbleButton";
import { useDialog } from "../../../components/Dialog";
import { uploadProofPhoto, uploadSignature } from "../../../lib/deliveryProof";
import { countUnread } from "../../../lib/unread";
import { takePhoto } from "../../../lib/photos";
import SignaturePad from "../../../components/SignaturePad";
import PickupAuthorization from "../../../components/PickupAuthorization";
import DateTimeSheet from "../../../components/DateTimeSheet";
import { Body, Button, Caption, Card, ErrorText, Field, Loading, Title } from "../../../components/ui";
import { KEYBOARD_DISMISS, useBottomPadding } from "../../../lib/layout";
import { colors, radius, spacing } from "../../../theme";
import { openMail } from "../../../lib/openMail";

/**
 * Trabajo activo del conductor: avanzar estados, navegar, chatear y —lo que la
 * web no puede— emitir posición con el móvil bloqueado.
 *
 * Los pasos son los mismos que en la web, sin atajos: aceptado → en camino →
 * recogido → entregado, y la cancelación solo antes de recoger.
 */
/**
 * Las seis fases del servicio, tal y como se trabaja de verdad.
 *
 * Las intermedias («he llegado», «iniciar viaje a destino») no cambian el
 * estado del pedido: son marcas de tiempo. Así el cliente y el panel siguen
 * viendo el ciclo de siempre y el conductor tiene el detalle que necesita.
 *
 * `phase` es lo que se manda al servidor; él decide si toca y si ha pasado el
 * margen de 2 minutos.
 */
const STEPS = [
  { phase: "start_to_pickup", label: "Iniciar viaje", is: o => o.status === "accepted" },
  {
    phase: "arrived_pickup",
    label: "He llegado",
    is: o => o.status === "in_transit" && !o.arrived_pickup_at,
  },
  {
    phase: "picked_up",
    label: "Carga recogida",
    is: o => o.status === "in_transit" && !!o.arrived_pickup_at,
  },
  {
    phase: "start_to_destination",
    label: "Iniciar viaje a destino",
    is: o => o.status === "picked_up" && !o.to_destination_at,
  },
  {
    phase: "arrived_dropoff",
    label: "He llegado",
    is: o => o.status === "picked_up" && !!o.to_destination_at && !o.arrived_dropoff_at,
  },
  {
    phase: "finish",
    label: "Trabajo finalizado",
    is: o => o.status === "picked_up" && !!o.arrived_dropoff_at,
  },
];

/**
 * Aviso al cliente de un cambio de fase. La vía normal (el servidor confirmó
 * la fase) avisa SIEMPRE y lo apunta; la de recuperación (la fase se guardó
 * pero se perdió la respuesta) solo avisa si este móvil no lo había hecho ya:
 * sin la marca, un segundo toque cuando el primero ya había avanzado (y
 * avisado) lo mandaría dos veces. En memoria del módulo: sobrevive a cerrar y
 * reabrir la pantalla mientras la app siga viva.
 */
const phasePushesSent = new Set();
function sendPhasePush(orderId, phase, { onlyIfNotSent = false } = {}) {
  if (!orderId) return;
  const key = `${orderId}:${phase}`;
  if (onlyIfNotSent && phasePushesSent.has(key)) return;
  phasePushesSent.add(key);
  supabase.functions
    .invoke("send-push", { body: { mode: "status_changed", order_id: orderId } })
    .catch(() => {});
}

/** Qué está haciendo ahora mismo, para la banda de estado. */
function phaseTitle(order) {
  if (order.status === "accepted") return "Servicio aceptado";
  if (order.status === "in_transit") {
    return order.arrived_pickup_at ? "En el punto de recogida" : "De camino a recoger";
  }
  if (order.status === "picked_up") {
    if (order.arrived_dropoff_at) return "En el punto de entrega";
    return order.to_destination_at ? "De camino a la entrega" : "Carga recogida";
  }
  return null;
}

// Mismas etiquetas que la web: el admin ya las tiene tabuladas.
const FEEDBACK_TAGS = ["Precio justo", "Precio injusto", "Mucho tiempo de espera"];

/** «3ª con ascensor» / «2ª sin ascensor», como rotula el canvas las plantas. */
function floorLabel(floors, hasLift) {
  if (!floors) return null;
  return `${floors}ª ${hasLift ? "con" : "sin"} ascensor`;
}

const CANCEL_REASONS = [
  "Avería o problema con la furgoneta",
  "No puedo llegar a tiempo",
  "La carga no es la descrita",
  "Motivo personal",
];

/** «1 h 25 min» / «40 min», para la duración del servicio terminado. */
function durationLabel(fromIso, toIso) {
  if (!fromIso || !toIso) return null;
  const minutes = Math.round((new Date(toIso) - new Date(fromIso)) / 60000);
  if (minutes < 1) return null;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min`;
}

/** Dato suelto de la ficha de carga: etiqueta arriba, valor debajo. */
function Detail({ label, value }) {
  return (
    <View style={styles.detailItem}>
      <Caption>{label}</Caption>
      <Text style={styles.detailValue}>{value}</Text>
    </View>
  );
}

/** Espera `promise` como mucho `ms` milisegundos. Nunca lanza. */
function withTimeoutSafe(promise, ms) {
  return Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise(resolve => setTimeout(resolve, ms)),
  ]);
}

export default function TrabajoActivo() {
  // Aire al final para que ningun boton quede bajo la barra del sistema.
  const bottomPad = useBottomPadding();
  const { id } = useLocalSearchParams();
  const router = useRouter();
  const dialog = useDialog();
  // Bizum al conductor o a ClicyVoy, según el ajuste del admin (0036).
  const bizum = useBizum();
  const { user } = useAuth();
  const { order, loading, patchOrder, reload } = useOrder(id);
  // Comisión vigente, solo por si el pedido aún no tiene la suya sellada.
  const [tariffs, setTariffs] = useState(DEFAULT_TARIFFS);
  useEffect(() => {
    fetchTariffs().then(setTariffs).catch(() => {});
  }, []);

  const [profile, setProfile] = useState(null);
  // La última lectura del perfil falló (no es "sin perfil"). profileRetry
  // fuerza una nueva lectura.
  const [profileError, setProfileError] = useState(false);
  const [profileRetry, setProfileRetry] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [error, setError] = useState("");
  // ETA hacia el destino de ahora, que pinta la banda de estado (canvas 1k).
  const [eta, setEta] = useState({ route: null, freshness: null });
  /**
   * Espera entre fases.
   *
   * Se guarda la HORA LÍMITE, no un contador que baja: un contador se congela
   * al salir de la app y al volver marcaba el tiempo que faltaba cuando la
   * cerraste (bug real, 25/08/2026). Con una hora límite, salir y volver da
   * siempre el tiempo correcto — y el servidor lo comprueba igualmente.
   */
  const [deadline, setDeadline] = useState(0);
  const [waitSeconds, setWaitSeconds] = useState(0);
  // Foto de la carga ampliada: en miniatura no se distingue un sofá de dos plazas.
  const [zoomPhoto, setZoomPhoto] = useState(null);
  const [saving, setSaving] = useState(false);
  // iPhone: hoja propia para proponer día y hora (ver components/DateTimeSheet).
  const [iosStartOpen, setIosStartOpen] = useState(false);
  // iPhone: firmando, la pantalla no rueda (SignaturePad solo lo avisa en iOS,
  // así que en Android vale siempre false y nada cambia).
  const [signingOnIos, setSigningOnIos] = useState(false);
  const [feedbackTags, setFeedbackTags] = useState([]);
  const [feedbackText, setFeedbackText] = useState("");
  const [showProof, setShowProof] = useState(false);
  // Al pulsar «Finalizar», la firma aparece MUY abajo en la página y el
  // conductor no la veía: el pedido se quedaba pendiente de firma. Se baja
  // sola hasta ella UNA vez cada vez que se abre (ver onLayout de la tarjeta).
  const scrollRef = useRef(null);
  const contentTopRef = useRef(0);
  const scrollToProofRef = useRef(false);
  const [proofPhotoUri, setProofPhotoUri] = useState(null);
  const [recipientName, setRecipientName] = useState("");
  // Mi posición para el mapa EMBEBIDO (estilo Uber): sale del GPS del propio
  // móvil en primer plano, no de la BD — es más fresca y no gasta consultas.
  const [myPos, setMyPos] = useState(null);
  const [fallbackTarget, setFallbackTarget] = useState(null);
  const trackingStarted = useRef(false);
  // Un arranque en curso (puede estar esperando a un aviso de permisos): el
  // vigilante no lanza otro encima.
  const beginningRef = useRef(false);
  const [trackingPermissionChecked, setTrackingPermissionChecked] = useState(false);
  // El seguimiento no arrancó (aviso rechazado, permiso denegado, error): se
  // ofrece «Activar seguimiento» y se reintenta solo al cambiar de fase.
  const [trackingFailed, setTrackingFailed] = useState(false);
  // En ref para el vigilante: si el conductor dijo «Ahora no», no se le vuelve
  // a preguntar cada minuto (para eso está el botón «Activar seguimiento»).
  const trackingFailedRef = useRef(false);
  trackingFailedRef.current = trackingFailed;
  // Último fix aceptado para el mapa propio (filtro de lib/geo.js).
  const lastFixRef = useRef(null);

  useEffect(() => {
    let active = true;
    let subscription = null;
    (async () => {
      try {
        const { granted } = Platform.OS === "ios"
          ? await requestForegroundLocation("driver")
          : await Location.getForegroundPermissionsAsync();
        if (!granted || !active) return;
        // La última posición CONOCIDA llega al instante (el fix del GPS tarda
        // varios segundos): así el mapa encuadra la ruta entera desde el
        // primer momento, no primero el destino y luego el reencuadre.
        Location.getLastKnownPositionAsync().then(pos => {
          if (active && pos) {
            setMyPos(prev =>
              prev || {
                lat: pos.coords.latitude,
                lng: pos.coords.longitude,
                updatedAt: new Date(pos.timestamp || Date.now()).toISOString(),
              },
            );
          }
        }).catch(() => {});
        // Misma calidad que lo que ve el cliente (lib/tracking.js): GPS de
        // alta precisión, cada ~5 s, y el mismo filtro de fixes malos, para
        // que las dos pantallas pinten la furgoneta en la misma calle. Parado,
        // el ruido del GPS no la mueve (isStillRepeat) y cada 20 s se refresca.
        subscription = await Location.watchPositionAsync(
          // 5 s (antes 3): mismo GPS que lo que ve el cliente, que va cada 6 s
          // desde diciembre (batería). Solo corre con esta pantalla abierta.
          { accuracy: Location.Accuracy.High, timeInterval: 5000, distanceInterval: 0 },
          pos => {
            if (!active) return;
            const fix = pickFix([pos], lastFixRef.current, Date.now());
            if (!fix || isStillRepeat(lastFixRef.current, fix)) return;
            const ts = Math.min(fix.ts, Date.now());
            lastFixRef.current = { lat: fix.lat, lng: fix.lng, ts, acc: fix.acc };
            // La etiqueta «Tu última posición…» se mide con la hora de LLEGADA
            // a este móvil, no con la del GPS: la del GPS es la hora real y,
            // si el reloj del móvil va adelantado, cada posición recién
            // llegada salía «de hace 3 min» con la ubicación puesta
            // (bug real, 15-dic-2026).
            setMyPos({
              lat: fix.lat,
              lng: fix.lng,
              updatedAt: new Date(ts).toISOString(),
              seenAt: new Date().toISOString(),
            });
          },
        );
        if (!active) subscription.remove();
      } catch {
        // Sin permiso o sin GPS: el mapa se muestra sin mi posición, y los
        // botones de Maps/Waze siguen funcionando.
      }
    })();
    return () => {
      active = false;
      subscription?.remove();
    };
  }, [trackingPermissionChecked]);

  const sendFeedback = async () => {
    setSaving(true);
    try {
      // supabase-js no lanza en un fallo: hay que mirar `error` (revisión 15-dic-2026).
      const { error: feedbackError } = await supabase
        .from("transport_requests")
        .update({
          driver_feedback_tags: feedbackTags,
          driver_feedback_text: feedbackText.trim() || null,
        })
        .eq("id", id);
      if (feedbackError) throw feedbackError;
      patchOrder({ driver_feedback_tags: feedbackTags, driver_feedback_text: feedbackText.trim() || null });
    } catch (err) {
      setError("No se pudo enviar la opinión: " + (err.message || "error de conexión"));
    } finally {
      setSaving(false);
    }
  };

  // El id del perfil hace falta para arrancar el seguimiento GPS: sin él el
  // cliente no ve la furgoneta. Si la lectura falla se conserva el último
  // perfil bueno y se reintenta solo cada 5 s mientras la pantalla esté abierta.
  useEffect(() => {
    if (!user) return;
    let active = true;
    let timer = null;
    (async () => {
      try {
        const prof = await fetchMyDriverProfile(user);
        if (!active) return;
        setProfile(prof);
        setProfileError(false);
      } catch {
        if (!active) return;
        setProfileError(true);
        timer = setTimeout(() => setProfileRetry(n => n + 1), 5000);
      }
    })();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [user, profileRetry]);

  // Cuánto falta para la siguiente fase, según el SERVIDOR. Se pregunta al
  // entrar, tras cada cambio y al volver a la pantalla.
  const refreshWait = useCallback(async () => {
    if (!id) return;
    const { data } = await supabase.rpc("phase_wait_seconds", { p_request_id: id });
    const seconds = Number(data) || 0;
    setDeadline(seconds > 0 ? Date.now() + seconds * 1000 : 0);
    setWaitSeconds(seconds);
  }, [id]);

  useEffect(() => {
    refreshWait();
  }, [refreshWait, order?.status, order?.phase_changed_at]);

  // Al volver de segundo plano se recalcula contra el reloj, no se reanuda un
  // contador: el tiempo sigue corriendo aunque la app esté cerrada.
  useFocusEffect(
    useCallback(() => {
      refreshWait();
    }, [refreshWait]),
  );

  useEffect(() => {
    if (!deadline) return;
    const tick = () => setWaitSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [deadline]);

  // Aviso de mensajes sin leer en la fila del chat. Se recalcula al volver de
  // la pantalla de chat (que es donde se marcan como leídos).
  useFocusEffect(
    useCallback(() => {
      let active = true;
      if (id && user?.id) {
        countUnread([id], user.id).then(counts => {
          if (active) setUnreadCount(counts[id] || 0);
        });
      }
      return () => {
        active = false;
      };
    }, [id, user?.id]),
  );

  // Geocodificación de respaldo del destino del mapa (solo si el pedido no
  // trae coordenadas). Va ANTES de los return tempranos: es un hook.
  // Si falla (sin red, servicio caído), se reintenta cada 45 s mientras siga
  // faltando: antes era un solo intento y el mapa se quedaba sin destino.
  useEffect(() => {
    // Cambia la fase o la dirección: el destino de respaldo anterior ya no vale
    // (si no, el de la recogida se pintaría como entrega).
    setFallbackTarget(null);
    if (!order || !["accepted", "in_transit", "picked_up"].includes(order.status)) return;
    const toPickup = ["accepted", "in_transit"].includes(order.status);
    const lat = toPickup ? order.origin_lat : order.destination_lat;
    const address = toPickup ? order.origin_address : order.destination_address;
    if (lat || !address) return;

    let active = true;
    let timer = null;
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const attempt = () => {
      geocodeAlbacete(address)
        .then(coords => {
          if (!active || !coords) return;
          setFallbackTarget(coords);
          stop();
        })
        .catch(() => {});
    };
    attempt();
    timer = setInterval(attempt, 45_000);
    return () => {
      active = false;
      stop();
    };
  }, [
    order?.status,
    order?.origin_address,
    order?.destination_address,
    order?.origin_lat,
    order?.destination_lat,
  ]);

  // El seguimiento vive mientras el trabajo esté vivo. Al salir de la pantalla
  // NO se para: el conductor va a estar en Google Maps, que es justo cuando más
  // falta hace. Se para al terminar, al cancelar o desde el toggle de
  // disponibilidad.
  const beginTracking = useCallback(async ({ fromButton = false } = {}) => {
    if (!profile?.id || trackingStarted.current) return;
    trackingStarted.current = true;
    beginningRef.current = true;
    setTrackingFailed(false);
    try {
      await showIosTrackingDisclosure(dialog);
      const result = await startTracking(profile.id);
      if (!result.ok) {
        setError(result.reason);
        // Permiso denegado para siempre: el sistema ya no pregunta, así que el
        // botón «Activar seguimiento» no hacía nada. Se ofrece abrir Ajustes.
        if (fromButton && result.needsSettings) {
          dialog.show({
            title: "Permiso de ubicación desactivado",
            message:
              Platform.OS === "ios"
                ? "Tienes la ubicación de ClicyVoy desactivada. Actívala en Ajustes › ClicyVoy › Ubicación para que el cliente pueda seguirte."
                : "Tienes la ubicación de ClicyVoy desactivada. Actívala en Ajustes › Permisos › Ubicación («Permitir todo el tiempo») para que el cliente pueda seguirte.",
            actions: [
              { text: "Abrir Ajustes", onPress: () => Linking.openSettings().catch(() => {}) },
              { text: "Ahora no", style: "cancel" },
            ],
          });
        }
        // Sin esto, un «Ahora no» dejaba el seguimiento apagado para todo el
        // servicio: no se volvía a preguntar ni había forma de reintentarlo.
        trackingStarted.current = false;
        setTrackingFailed(true);
      } else {
        setError(prev => (prev && /seguimiento|ubicación|Permitir todo el tiempo/.test(prev) ? "" : prev));
      }
    } catch {
      setError("No se pudo iniciar el seguimiento de ubicación.");
      trackingStarted.current = false;
      setTrackingFailed(true);
    } finally {
      beginningRef.current = false;
      if (Platform.OS === "android") setTrackingPermissionChecked(true);
    }
  }, [profile?.id, dialog]);

  // Una vez por fase: el efecto solo vuelve a correr si cambia el estado del
  // pedido o el perfil, así que un rechazo no provoca un bucle de avisos.
  // Un servicio aceptado para más adelante (programado a más de 60 min) no
  // ARRANCA el seguimiento por sí solo (no gasta batería por él). Ojo: la
  // posición es una por conductor, no por servicio; si el GPS ya corre por
  // otro servicio en marcha, se escribe igual, y el servidor no impide que el
  // cliente del programado la lea (solo lo evitan las pantallas nuevas del
  // cliente, que no enseñan el mapa hasta que se acerca la hora). Se revisa
  // cada minuto por si llega la hora.
  const [dueNow, setDueNow] = useState(() => isActiveJob(order));
  useEffect(() => {
    setDueNow(isActiveJob(order));
    if (!order || order.status !== "accepted" || isActiveJob(order)) return;
    const timer = setInterval(() => setDueNow(isActiveJob(order)), 60_000);
    return () => clearInterval(timer);
  }, [order?.status, order?.scheduled_at, order?.agreed_start_at, order?.agreed_start_status]);

  useEffect(() => {
    const active = order && ["accepted", "in_transit", "picked_up"].includes(order.status) && dueNow;
    if (!active || !profile?.id || trackingStarted.current) return;
    beginTracking();
  }, [order?.status, profile?.id, dueNow]);

  // Vigilante del seguimiento (casos reales, 15-dic-2026). Arrancarlo una vez
  // no basta: el sistema puede pararlo (ahorro de batería, app cerrada a la
  // fuerza), el conductor puede apagar el GPS desde la barra rápida o haber
  // dado solo la «ubicación aproximada». En todos esos casos la pantalla
  // seguía diciendo «tu posición se sigue enviando» y el cliente veía la
  // furgoneta quieta. Cada minuto y al volver a la app se mira: si la tarea
  // se paró y los permisos siguen dados, se rearranca sola (sin preguntar
  // nada); si falta algo que solo el conductor puede arreglar, se le dice.
  const [gpsWarning, setGpsWarning] = useState(null);
  useEffect(() => {
    const active = order && ["accepted", "in_transit", "picked_up"].includes(order.status) && dueNow;
    if (!active || !profile?.id) {
      setGpsWarning(null);
      return;
    }
    let alive = true;
    const check = async () => {
      // Mientras se pregunta el permiso (aviso o diálogo abiertos) no se mira.
      if (beginningRef.current) return;
      const health = await trackingHealth().catch(() => null);
      if (!alive || !health) return;
      if (!health.servicesOn) {
        setGpsWarning("gps-off");
        return;
      }
      if (!health.granted) {
        setGpsWarning("no-permission");
        return;
      }
      if (!health.precise) {
        setGpsWarning("approximate");
        return;
      }
      setGpsWarning(null);
      // Parado con los permisos dados (también si se dio por arrancado y el
      // sistema lo paró después): se rearranca. Sin permisos no se insiste:
      // para eso está el botón «Activar seguimiento».
      if (
        !health.running &&
        health.backgroundOk &&
        !beginningRef.current &&
        !trackingFailedRef.current
      ) {
        trackingStarted.current = false;
        beginTracking();
      }
    };
    // Primera mirada con margen: el arranque normal (efecto de arriba) va antes.
    const first = setTimeout(check, 8_000);
    const timer = setInterval(check, 60_000);
    const sub = AppState.addEventListener("change", state => {
      if (state === "active") check();
    });
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
      sub.remove();
    };
  }, [order?.status, profile?.id, dueNow, beginTracking]);

  // Destino de la fase actual, para que el seguimiento avise al cliente cuando
  // el conductor esté llegando (a la recogida primero, a la entrega después).
  // El destino es UNO para todo el móvil: solo lo fija un servicio activo
  // (isActiveJob: en marcha, o aceptado sin hora o a menos de 60 min), sin
  // pisar el de otro servicio en marcha; y abrir un servicio terminado o
  // programado para más tarde solo borra el destino si era el SUYO.
  useEffect(() => {
    if (!order) return;
    const toPickup = ["accepted", "in_transit"].includes(order.status);
    const lat = toPickup ? order.origin_lat : order.destination_lat;
    const lng = toPickup ? order.origin_lng : order.destination_lng;
    // isActiveJob decide (dueNow solo hace que el efecto se repita al llegar
    // la hora); con !dueNow aquí, el primer render tras cargar borraba el
    // destino justo antes de volver a fijarlo.
    if (!isActiveJob(order) || !lat || !lng) {
      clearArrivalTarget(order.id);
      return;
    }
    setArrivalTarget(order.id, { lat, lng }, toPickup ? "pickup" : "dropoff");
  }, [order?.id, order?.status, order?.origin_lat, order?.destination_lat, dueNow]);

  if (loading) return <Loading label="Cargando el servicio…" />;
  if (!order) {
    return (
      <SafeAreaView style={styles.screen}>
        <Card style={{ margin: spacing.lg }}>
          <Body>No hemos encontrado este servicio.</Body>
        </Card>
      </SafeAreaView>
    );
  }

  const service = serviceOf(order);
  // Lo pactado manda sobre lo calculado: es lo que va a cobrar.
  const pactado = order.final_price ?? order.estimated_price ?? null;
  // Lo que cobra el conductor de ese importe (con la comisión de ESTE pedido)
  // y lo que ClicyVoy descuenta si cobra en mano.
  const myNet = pactado != null ? driverNetOf(order, tariffs) : null;
  const myFee = pactado != null ? commissionOf(order, tariffs) : null;
  const step = STEPS.find(s => s.is(order));
  const finished = ["delivered", "cancelled"].includes(order.status);
  // Política de cancelación, la misma que Uber, Bolt o inDrive:
  //  - Asignado y aún sin salir: se cancela sin más, vuelve a la bolsa.
  //  - Ya en camino: no es una cancelación normal, es un imprevisto — se pide
  //    motivo, queda registrado con el nombre y se avisa a la empresa.
  //  - Con la carga recogida: NO se cancela. La mercancía es del cliente y
  //    soltarla a medias no es una opción de la app, se llama a la empresa.
  const canCancel = order.status === "accepted";
  const startedTrip = order.status === "in_transit";
  // Hasta recoger, el destino de la navegación es la recogida.
  const goingToPickup = ["accepted", "in_transit"].includes(order.status);
  const navTarget = goingToPickup ? order.origin_address : order.destination_address;

  // Destino del mapa embebido. Si el pedido no trae coordenadas (dirección
  // tecleada a mano sin geocodificar), se geocodifica UNA vez y se cachea.
  const targetLat = goingToPickup ? order.origin_lat : order.destination_lat;
  const targetLng = goingToPickup ? order.origin_lng : order.destination_lng;
  const mapTarget =
    targetLat && targetLng ? { lat: targetLat, lng: targetLng } : fallbackTarget;

  /**
   * Fecha y hora REAL del servicio, puesta por el conductor al aceptar
   * (petición de Renato, 31/08). Diálogos nativos encadenados, como al
   * programar un pedido. El servidor guarda y el cron avisa a los dos cuando
   * queda media hora.
   */
  /** Manda la PROPUESTA al servidor; el cliente la acepta o rechaza. */
  const proposeStart = async chosen => {
    setSaving(true);
    setError("");
    try {
      const { data, error: err } = await supabase.rpc("set_agreed_start", {
        p_request_id: id,
        p_when: chosen.toISOString(),
      });
      if (err) throw err;
      patchOrder(data);
      supabase.functions
        .invoke("send-push", { body: { mode: "service_scheduled", order_id: id } })
        .catch(() => {});
    } catch (err) {
      setError("No se pudo proponer la fecha: " + (err.message || "error de conexión"));
    } finally {
      setSaving(false);
    }
  };

  const pickAgreedStart = () => {
    if (Platform.OS === "ios") {
      // Si llega desde un diálogo, Dialog.js ya ha esperado a que se cierre.
      setIosStartOpen(true);
      return;
    }
    const now = new Date();
    const current = order.agreed_start_at ? new Date(order.agreed_start_at) : now;
    DateTimePickerAndroid.open({
      value: current,
      mode: "date",
      minimumDate: now,
      onChange: (event, date) => {
        if (event.type !== "set" || !date) return;
        DateTimePickerAndroid.open({
          value: current,
          mode: "time",
          is24Hour: true,
          onChange: (timeEvent, time) => {
            if (timeEvent.type !== "set" || !time) return;
            const chosen = new Date(date);
            chosen.setHours(time.getHours(), time.getMinutes(), 0, 0);
            proposeStart(chosen);
          },
        });
      },
    });
  };

  /** El conductor confirma que YA tiene el dinero (efectivo o Bizum). */
  const confirmCollected = async () => {
    setSaving(true);
    setError("");
    try {
      const { data, error: err } = await supabase.rpc("confirm_payment_collected", {
        p_request_id: id,
      });
      if (err) throw err;
      patchOrder(data);
    } catch (err) {
      setError("No se pudo confirmar el cobro: " + (err.message || "error de conexión"));
    } finally {
      setSaving(false);
    }
  };

  const advance = async () => {
    if (!step) return;
    // Finalizar pasa SIEMPRE por la prueba de entrega (foto + firma). En los
    // servicios sin firma obligatoria se puede omitir, pero se ofrece: es lo
    // que protege al conductor y a la empresa ante una disputa.
    if (step.phase === "finish") {
      scrollToProofRef.current = true;
      setShowProof(true);
      return;
    }
    setSaving(true);
    setError("");
    try {
      // El servidor decide si toca esta fase y si han pasado los 2 minutos.
      const { data, error: err } = await supabase.rpc("advance_job_phase", {
        p_request_id: id,
        p_phase: step.phase,
      });
      if (err) throw err;
      // Desde aquí la fase YA está guardada: nada de lo que sigue (pintar,
      // cronómetro, aviso al cliente) puede salir como error de la acción.
      try {
        patchOrder(data); // sin esperar a Realtime: la pantalla avanza YA
      } catch {}
      // La espera de la siguiente fase la vuelve a decir el servidor. Se
      // espera ANTES de soltar el botón: así no queda un instante en el que un
      // segundo toque pida otra fase y salga «Espera N segundos».
      await withTimeoutSafe(refreshWait(), 5000);

      sendPhasePush(id, step.phase);
    } catch (err) {
      // ¿Se guardó igualmente? (respuesta perdida por la red, o un segundo
      // toque cuando el primero ya había avanzado). Entonces no es un error.
      const { data: fresh } = await supabase
        .from("transport_requests")
        .select("*")
        .eq("id", id)
        .maybeSingle()
        .then(r => r, () => ({ data: null }));
      if (fresh && phaseDone(fresh, step.phase)) {
        try {
          patchOrder(fresh);
        } catch {}
        refreshWait().catch(() => {});
        // Mismo aviso al cliente que en la vía normal: si la respuesta se
        // perdió, nadie lo había mandado. Si es un segundo toque y el primero
        // ya lo mandó desde este móvil, no se repite.
        sendPhasePush(id, step.phase, { onlyIfNotSent: true });
        return;
      }
      const message = err.message || "error de conexión";
      // El servidor no deja salir antes de la hora acordada/programada sin el
      // OK del cliente: se le ofrece proponer la nueva hora ahí mismo.
      if (message.includes("autorización del cliente")) {
        dialog.show({
          title: "Todavía no es la hora",
          message,
          actions: [
            { text: "Proponer hacerlo ahora", onPress: () => proposeStart(new Date()) },
            { text: "Proponer otra hora", onPress: pickAgreedStart },
            { text: "Volver", style: "cancel" },
          ],
        });
      } else {
        setError("No se pudo actualizar el estado: " + message);
      }
    } finally {
      setSaving(false);
    }
  };

  /**
   * Entrega con prueba. La firma (y la foto) se suben ANTES de marcar
   * entregado, para que no quede un pedido cerrado sin su justificante — mismo
   * orden que decidió la web.
   */
  const finishDelivery = async ({ signatureBase64 = null } = {}) => {
    setSaving(true);
    setError("");
    try {
      const patch = { status: "delivered", delivery_time: new Date().toISOString() };

      if (proofPhotoUri) {
        patch.proof_photo_url = await uploadProofPhoto(id, proofPhotoUri);
      }
      if (signatureBase64) {
        patch.proof_signature_url = await uploadSignature(id, signatureBase64);
        patch.delivered_signature_at = new Date().toISOString();
        if (recipientName.trim()) patch.recipient_name = recipientName.trim();
      }

      let { data, error: err } = await supabase
        .from("transport_requests")
        .update(patch)
        .eq("id", id)
        .select()
        .single();
      if (err) {
        // ¿Se guardó igualmente? (respuesta perdida al cambiar de antena, o un
        // segundo toque). Si ya consta entregado, no es un error: antes el
        // conductor veía «No se pudo registrar la entrega» con el servicio
        // ya cerrado y repetía la firma (revisión 15-dic-2026).
        const { data: fresh } = await supabase
          .from("transport_requests")
          .select("*")
          .eq("id", id)
          .maybeSingle()
          .then(r => r, () => ({ data: null }));
        if (fresh?.status !== "delivered") throw err;
        data = fresh;
      }
      patchOrder(data); // el viaje queda TERMINADO en pantalla al instante

      // Solo si no queda otro servicio mío en marcha o a punto (programados).
      // Con tope: sin red no se bloquea la pantalla (la parada sigue sola después).
      await withTimeoutSafe(stopTrackingIfIdle(user?.id), 8000);
      setShowProof(false);
      supabase.functions
        .invoke("send-push", { body: { mode: "status_changed", order_id: id } })
        .catch(() => {});

      // Cobro en mano: ya no se marca pagado solo (decisión de Renato, 31/08).
      // El conductor confirma que TIENE el dinero; si aún no, la pantalla de
      // terminado deja el aviso y el botón para confirmarlo después.
      if (isCashLike(data, bizum) && data.payment_status !== "paid") {
        const amount = euro(data.final_price ?? data.estimated_price ?? 0, 2);
        const via = data.payment_method === "bizum" ? "por Bizum" : "en efectivo";
        dialog.show({
          title: "¿Has cobrado el servicio?",
          message: `${amount} ${via}. Confírmalo solo si ya tienes el dinero: es lo que deja el recibo del cliente como PAGADO.`,
          actions: [
            { text: "Sí, cobrado", onPress: confirmCollected },
            { text: "Todavía no", style: "cancel" },
          ],
        });
      }
    } catch (err) {
      setError("No se pudo registrar la entrega: " + (err.message || "error de conexión"));
    } finally {
      setSaving(false);
    }
  };

  /**
   * Cancelar antes de recoger devuelve el pedido a pendientes con el motivo
   * registrado, igual que en la web, y avisa a la empresa.
   */
  const cancel = (reason) => {
    dialog.show({
      title: "Cancelar el servicio",
      message: `Motivo: ${reason}\n\nEl pedido volverá a la lista de pendientes.`,
      actions: [
      { text: "Seguir con el servicio", style: "cancel" },
      {
        text: "Cancelar servicio",
        style: "destructive",
        onPress: async () => {
          setSaving(true);
          try {
            // Se comprueba la respuesta: supabase-js no lanza en un fallo, y
            // antes un error (sin red, sesión caducada) se tragaba en
            // silencio: se apagaba el GPS, se avisaba al cliente de una
            // cancelación que no había ocurrido y el pedido seguía a nombre
            // del conductor (revisión 15-dic-2026).
            // Solo si sigue siendo mío y en marcha: si el cliente ya canceló o
            // el admin lo reasignó mientras la pantalla estaba desfasada, no
            // se puede devolver a la bolsa (otro conductor iría a casa de un
            // cliente que ya canceló). count, sin .select(): la fila deja de
            // ser mía al actualizarla y RETURNING podría fallar por la RLS.
            const { error: cancelError, count } = await supabase
              .from("transport_requests")
              .update(
                {
                  status: "pending",
                  driver_id: null,
                  driver_name: null,
                  accepted_at: null,
                  driver_cancel_reason: reason,
                  driver_cancel_name: profile?.full_name || user?.email || "Conductor",
                  driver_cancel_at: new Date().toISOString(),
                },
                { count: "exact" },
              )
              .eq("id", id)
              .eq("driver_id", user?.id)
              .in("status", ["accepted", "in_transit"]);
            if (cancelError) throw cancelError;
            if (count === 0) {
              reload?.();
              throw new Error("Este servicio ya no está activo (lo canceló el cliente o se reasignó)");
            }
            // Solo si no queda otro servicio mío en marcha o a punto (programados).
            // Con tope: sin red no se bloquea la pantalla (la parada sigue sola después).
            await withTimeoutSafe(stopTrackingIfIdle(user?.id), 8000);
            supabase.functions
              .invoke("send-push", { body: { mode: "driver_cancelled", order_id: id } })
              .catch(() => {});
            router.replace("/(conductor)/ofertas");
          } catch (err) {
            setError("No se pudo cancelar: " + (err.message || "error de conexión"));
          } finally {
            setSaving(false);
          }
        },
      },
      ],
    });
  };

  /** Primero el motivo, luego la confirmación: cancelar es cosa seria y la
   *  empresa necesita saber por qué. Ya en camino, el aviso es más serio y el
   *  motivo se marca como imprevisto en viaje. */
  const chooseCancelReason = () => {
    dialog.show({
      title: startedTrip ? "No puedo continuar" : "Cancelar el servicio",
      message: startedTrip
        ? "Ya has salido hacia la recogida: esto se registra como imprevisto, se avisa a la empresa y el cliente vuelve a buscar conductor. ¿Qué ha pasado?"
        : "¿Qué ha pasado?",
      actions: [
        ...CANCEL_REASONS.map(reason => ({
          text: reason,
          onPress: () => cancel(startedTrip ? `En viaje — ${reason}` : reason),
        })),
        { text: "Volver", style: "cancel" },
      ],
    });
  };

  const navigate = (app) => {
    const destination = encodeURIComponent(navTarget || "");
    const url =
      app === "waze"
        ? `https://waze.com/ul?q=${destination}&navigate=yes`
        : Platform.select({
            android: `google.navigation:q=${destination}`,
            default: `https://www.google.com/maps/dir/?api=1&destination=${destination}`,
          });
    Linking.openURL(url).catch(() =>
      setError("No se pudo abrir la aplicación de navegación."),
    );
  };

  return (
    <SafeAreaView style={styles.screen} edges={["top", "left", "right"]}>
      {/* Sin cabecera nativa: robaba una franja entera sobre el mapa y el
          «atrás» ya vive en la banda morada. */}
      <Stack.Screen options={{ headerShown: false }} />
      {/* UNA sola página que rueda entera (petición del 31/08): banda, mapa y
          contenido en el mismo scroll — al subir, el mapa se va hacia arriba
          con todo lo demás, en vez de quedarse fijo con la lista colándose por
          debajo. */}
      <ScrollView
        ref={scrollRef}
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: bottomPad }}
        // Solo iPhone (Android lo ignora): sitio para el teclado.
        automaticallyAdjustKeyboardInsets
        keyboardDismissMode={KEYBOARD_DISMISS}
        scrollEnabled={!signingOnIos}
      >
      <View style={styles.statusBand}>
        {/* Sin cabecera nativa: el atrás vive en la propia banda */}
        <Pressable onPress={() => router.back()} hitSlop={10} style={{ marginBottom: 6 }}>
          <Ionicons name="arrow-back" size={22} color="#FFFFFF" />
        </Pressable>
          {!finished && order.status !== "cancelled" ? (
            <View style={styles.stepper}>
              {["accepted", "in_transit", "picked_up", "delivered"].map((s, i) => {
                const currentIndex = ["accepted", "in_transit", "picked_up", "delivered"].indexOf(order.status);
                return (
                  <View
                    key={s}
                    style={[styles.stepperBar, { backgroundColor: i <= currentIndex ? colors.accent : "#9A78E0" }]}
                  />
                );
              })}
            </View>
          ) : null}
          <Text style={styles.statusBandService}>
            {service?.label || "Servicio"}
            {pactado != null ? ` · cobras ${euro(myNet, 2)} (el cliente paga ${euro(pactado, 2)})` : ""}
          </Text>
          <Text style={styles.statusBandTitle}>
            {phaseTitle(order) || STATUS_LABELS[order.status] || order.status}
          </Text>
          {step && !finished ? (
            <Text style={styles.statusBandNext}>Siguiente: {step.label.toLowerCase()}</Text>
          ) : null}
        </View>

      {/* Mapa grande dentro del scroll: al arrastrar SOBRE el mapa se mueve el
          mapa; al arrastrar el contenido de abajo, sube la página entera. */}
      {!finished && (
        <TrackingMap
          driverLocation={myPos}
          target={mapTarget}
          height={Math.round(Dimensions.get("window").height * 0.62)}
          self
          bare
          targetKind={goingToPickup ? "pickup" : "dropoff"}
          onInfo={setEta}
        />
      )}

      <View
        style={{ padding: spacing.screen, gap: spacing.lg }}
        // Dónde empieza este bloque dentro del scroll: la tarjeta de la firma
        // mide su posición respecto a él, no respecto a la página.
        onLayout={e => {
          contentTopRef.current = e.nativeEvent.layout.y;
        }}
      >
        {/* Tiempo restante y a dónde se va, debajo del mapa (antes flotaba) */}
        {!finished && (
          <View style={styles.etaRow}>
            <View>
              <Text style={styles.etaBig}>{eta?.route ? `${eta.route.minutes} min` : "—"}</Text>
              <Text style={styles.etaKm}>
                {eta?.route
                  ? `${String(eta.route.km).replace(".", ",")} km`
                  : !mapTarget
                    ? goingToPickup
                      ? "sin ubicación de la recogida"
                      : "sin ubicación de la entrega"
                    : "calculando"}
              </Text>
            </View>
            <View style={styles.etaDivider} />
            <View style={{ flex: 1 }}>
              <Text style={styles.etaAddress}>
                {(goingToPickup ? order.origin_address : order.destination_address) || "—"}
              </Text>
              <Text style={styles.etaMeta}>
                {[
                  goingToPickup
                    ? floorLabel(order.origin_floors, order.origin_has_lift)
                    : floorLabel(order.destination_floors, order.destination_has_lift),
                  order.needs_help ? "con ayuda" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
            </View>
          </View>
        )}

        {/* El botón de fase, lo primero al asomar la hoja: es la acción */}
        {step && !showProof && (
          <View style={{ gap: spacing.sm }}>
            <Button
              title={
                waitSeconds > 0
                  ? `${step.label} · en ${Math.floor(waitSeconds / 60)}:${String(waitSeconds % 60).padStart(2, "0")}`
                  : step.label
              }
              onPress={advance}
              loading={saving}
              disabled={waitSeconds > 0}
            />
            {waitSeconds > 0 ? (
              <Caption style={{ textAlign: "center" }}>
                Entre fase y fase pasan 2 minutos: así el historial del servicio se sostiene si
                alguien reclama.
              </Caption>
            ) : null}
          </View>
        )}

        {!finished && (
          <View style={{ flexDirection: "row", gap: spacing.sm }}>
            <Button
              title="Google Maps"
              icon="navigate-outline"
              variant="plain"
              onPress={() => navigate("gmaps")}
              style={{ flex: 1 }}
            />
            <Button
              title="Waze"
              icon="car-outline"
              variant="plain"
              onPress={() => navigate("waze")}
              style={{ flex: 1 }}
            />
          </View>
        )}

        {/* CUÁNDO se hará de verdad: lo fija el conductor al aceptar, el
            cliente lo ve en su pedido y a los dos les avisa el servidor cuando
            queda media hora. */}
        {/* Programado por el CLIENTE: es su hora. Adelantarla exige su OK. */}
        {order.status === "accepted" && order.scheduled_at && (
          <Card style={{ backgroundColor: colors.primarySoft, borderColor: colors.primary }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
              <Ionicons name="time-outline" size={20} color={colors.primary} />
              <View style={{ flex: 1, gap: 2 }}>
                <Title>
                  Programado para el{" "}
                  {format(new Date(order.scheduled_at), "EEEE d 'de' MMMM 'a las' HH:mm", { locale: es })}
                </Title>
                <Caption>
                  Lo eligió el cliente. Si quieres hacerlo antes, propón la hora abajo y espera a
                  que lo autorice.
                </Caption>
              </View>
            </View>
          </Card>
        )}

        {order.status === "accepted" && (() => {
          const status = order.agreed_start_status;
          const when = order.agreed_start_at
            ? format(new Date(order.agreed_start_at), "EEEE d 'de' MMMM 'a las' HH:mm", { locale: es })
            : null;
          const title = !when
            ? "¿Cuándo harás el servicio?"
            : status === "confirmed"
              ? `Confirmado: ${when}`
              : status === "rejected"
                ? `No aceptado: ${when}`
                : `Propuesto: ${when}`;
          const caption = !when
            ? "Propón fecha y hora aproximada: el cliente la confirma y a los dos os avisaremos cuando quede poco."
            : status === "confirmed"
              ? "El cliente ha aceptado. Toca si necesitas proponer otra."
              : status === "rejected"
                ? "Al cliente no le viene bien. Toca para proponer otra hora."
                : "Esperando la respuesta del cliente. Toca para cambiarla.";
          const tone =
            status === "confirmed"
              ? { backgroundColor: colors.successBg, borderColor: colors.success }
              : status === "rejected"
                ? { backgroundColor: colors.warningBg, borderColor: colors.warning }
                : when
                  ? null
                  : { borderColor: colors.primary, borderWidth: 1.5 };
          return (
            <Pressable onPress={pickAgreedStart} disabled={saving}>
              <Card style={tone}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.md }}>
                  <Ionicons
                    name={status === "confirmed" ? "checkmark-circle-outline" : "calendar-outline"}
                    size={20}
                    color={status === "confirmed" ? colors.success : colors.primary}
                  />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Title>{title}</Title>
                    <Caption>{caption}</Caption>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.subtle} />
                </View>
              </Card>
            </Pressable>
          );
        })()}

        {/* La otra punta del viaje, para tenerla a mano sin salir de aquí. */}
        <Card>
          <Caption>{goingToPickup ? "Después, entrega en" : "Se recogió en"}</Caption>
          <Body>{(goingToPickup ? order.destination_address : order.origin_address) || "—"}</Body>
          {finished ? (
            <>
              <View style={styles.divider} />
              <Caption>Recogida</Caption>
              <Body>{order.origin_address || "—"}</Body>
            </>
          ) : null}
        </Card>

        {/* CÓMO SE COBRA. Sin esto, el conductor podía pedir en efectivo un
            servicio ya pagado con tarjeta, o marcharse sin cobrar. */}
        {!finished && pactado != null && (() => {
          // Efectivo y Bizum se cobran EN MANO y los confirma el conductor;
          // la tarjeta la confirma Stripe.
          // Bizum a ClicyVoy (0036): no se cobra en mano; ClicyVoy paga su parte.
          const inHand = isCashLike(order, bizum);
          const bizumPlatform = bizumToPlatform(order, bizum);
          const paid = order.payment_status === "paid";
          return (
            <View
              style={[
                styles.paymentBox,
                paid
                  ? { backgroundColor: colors.successBg, borderColor: colors.success }
                  : inHand
                    ? { backgroundColor: colors.warningBg, borderColor: colors.warning }
                    : { backgroundColor: colors.primarySoft, borderColor: colors.primary },
              ]}
            >
              <Ionicons
                name={
                  order.payment_method === "cash"
                    ? "cash-outline"
                    : order.payment_method === "bizum"
                      ? "phone-portrait-outline"
                      : "card-outline"
                }
                size={20}
                color={paid ? colors.success : inHand ? "#B27700" : colors.primary}
              />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={styles.paymentTitle}>
                  {bizumPlatform
                    ? paid
                      ? "Bizum recibido por ClicyVoy"
                      : "El cliente paga por Bizum a ClicyVoy: no cobres en mano"
                    : paid
                    ? inHand
                      ? "Cobro ya confirmado"
                      : "Ya pagado con tarjeta"
                    : order.payment_method === "cash"
                      ? `Cobra ${euro(pactado, 2)} en efectivo`
                      : order.payment_method === "bizum"
                        ? `Cobra ${euro(pactado, 2)} por Bizum`
                        : "Pago con tarjeta pendiente"}
                </Text>
                <Caption>
                  {bizumPlatform
                    ? paid
                      ? "ClicyVoy ya ha recibido el Bizum. Te paga tu parte como con tarjeta."
                      : "El cliente paga el Bizum al número de ClicyVoy. Te pagamos tu parte como con tarjeta."
                    : paid
                    ? "No le cobres nada más al cliente."
                    : order.payment_method === "cash"
                      ? "En mano. Al terminar te pediremos confirmar que lo tienes."
                      : order.payment_method === "bizum"
                        ? "A tu móvil, cuando acordéis: antes, durante o al terminar. Confírmalo cuando lo recibas."
                        : "Lo paga desde su app; no aceptes efectivo."}
                </Caption>
                {/* En mano cobra el total y debe la comisión: que no se confunda. */}
                {inHand && !paid && myNet != null ? (
                  <Caption>
                    Tu parte es {euro(myNet, 2)}; ClicyVoy descontará {euro(myFee, 2)} en la liquidación.
                  </Caption>
                ) : null}
              </View>
            </View>
          );
        })()}

        {/* Compra en tienda: autorización del cliente para recoger en su nombre
            (0034). Solo el conductor asignado, con el trabajo en curso. */}
        {!finished && order.driver_id === user?.id ? (
          <PickupAuthorization order={order} mode="driver" />
        ) : null}

        {/* TODO lo que el cliente rellenó: es lo que el conductor necesita para
            saber si le cabe, si hay que subir y qué se lleva. */}
        <Card>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <Ionicons name="cube-outline" size={18} color={colors.primary} />
            <Title style={{ flex: 1 }}>Qué hay que mover</Title>
          </View>

          {order.cargo_description ? (
            <Body>{order.cargo_description}</Body>
          ) : (
            <Caption>El cliente no ha descrito la carga.</Caption>
          )}

          {/* Fotos de la carga, a tamaño mirable y ampliables */}
          {order.cargo_photos?.length ? (
            <>
              <Caption>
                {order.cargo_photos.length} foto{order.cargo_photos.length === 1 ? "" : "s"} · toca
                para ampliar
              </Caption>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={{ flexDirection: "row", gap: spacing.sm }}>
                  {order.cargo_photos.map(url => (
                    <Pressable key={url} onPress={() => setZoomPhoto(url)}>
                      <Image source={{ uri: url }} style={styles.cargoPhoto} />
                    </Pressable>
                  ))}
                </View>
              </ScrollView>
            </>
          ) : null}

          <View style={styles.detailGrid}>
            {order.items_count ? (
              <Detail label="Objetos" value={String(order.items_count)} />
            ) : null}
            {order.package_weight ? <Detail label="Peso" value={`${order.package_weight} kg`} /> : null}
            {order.extra_hours ? <Detail label="Horas extra" value={`${order.extra_hours} h`} /> : null}
            <Detail
              label="Recogida"
              value={floorLabel(order.origin_floors, order.origin_has_lift) || "A pie de calle"}
            />
            <Detail
              label="Entrega"
              value={floorLabel(order.destination_floors, order.destination_has_lift) || "A pie de calle"}
            />
            <Detail label="Ayuda" value={order.needs_help ? "Sí, contratada" : "No"} />
          </View>

          {order.needs_help && order.help_description ? (
            <View style={styles.helpBox}>
              <Caption style={{ fontFamily: "DMSans_700Bold", color: colors.foreground }}>
                Con qué necesita ayuda
              </Caption>
              <Body>{order.help_description}</Body>
            </View>
          ) : null}

          {order.notes ? (
            <View style={styles.helpBox}>
              <Caption style={{ fontFamily: "DMSans_700Bold", color: colors.foreground }}>
                Notas del cliente
              </Caption>
              <Body>{order.notes}</Body>
            </View>
          ) : null}

          {order.recipient_name ? (
            <Caption>
              Recibe: {order.recipient_name}
              {order.recipient_phone ? ` · ${order.recipient_phone}` : ""}
            </Caption>
          ) : null}
        </Card>

        {/* El cliente y su carga, como en el canvas: quién es y qué se mueve. */}
        <Card>
          <View style={styles.clientRow}>
            <View style={styles.clientAvatar}>
              <Text style={styles.clientInitial}>
                {(order.client_name || "C").slice(0, 1).toUpperCase()}
              </Text>
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Title>{order.client_name || "Cliente"}</Title>
              <Caption>
                {[
                  order.cargo_description,
                  order.cargo_photos?.length
                    ? `${order.cargo_photos.length} foto${order.cargo_photos.length === 1 ? "" : "s"}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Sin descripción de la carga"}
              </Caption>
            </View>
            {order.client_phone ? (
              <Pressable
                onPress={() => Linking.openURL(`tel:${order.client_phone}`).catch(() => {})}
                style={styles.callButton}
                hitSlop={8}
              >
                <Ionicons name="call" size={18} color={colors.primary} />
              </Pressable>
            ) : null}
          </View>
        </Card>

        {gpsWarning && !finished ? (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body style={{ fontFamily: "DMSans_700Bold" }}>
              {gpsWarning === "gps-off"
                ? "Tienes la ubicación del móvil apagada"
                : gpsWarning === "no-permission"
                  ? "ClicyVoy no tiene permiso de ubicación"
                  : "Tienes la ubicación en modo aproximado"}
            </Body>
            <Caption>
              {gpsWarning === "gps-off"
                ? Platform.OS === "ios"
                  ? "El cliente no ve dónde estás. Enciende la localización en Ajustes › Privacidad y seguridad › Localización."
                  : "El cliente no ve dónde estás. Enciende la ubicación (GPS) desde la barra de arriba del móvil."
                : gpsWarning === "no-permission"
                  ? Platform.OS === "ios"
                    ? "El cliente no ve dónde estás. Da permiso de ubicación a ClicyVoy («Siempre») en Ajustes."
                    : "El cliente no ve dónde estás. Da permiso de ubicación a ClicyVoy («Permitir todo el tiempo») en Ajustes."
                  : Platform.OS === "ios"
                    ? "El cliente no puede seguirte con una posición aproximada. En Ajustes › ClicyVoy › Localización, activa «Ubicación exacta»."
                    : "El cliente no puede seguirte con una posición aproximada. Activa «Usar ubicación precisa» en los permisos de ClicyVoy."}
            </Caption>
            {gpsWarning !== "gps-off" ? (
              <Button
                title="Abrir ajustes"
                icon="settings-outline"
                variant="plain"
                onPress={() => Linking.openSettings().catch(() => {})}
              />
            ) : null}
          </Card>
        ) : null}

        {/* Solo se dice que se envía la posición si de verdad se envía. */}
        {!finished && !gpsWarning && !trackingFailed && profile ? (
          <Caption>
            {dueNow
              ? "Tu posición se sigue enviando aunque salgas de la app o bloquees el móvil."
              : "Servicio programado: abre este servicio cuando falte menos de 1 hora y tu posición empezará a compartirse."}
          </Caption>
        ) : null}

        <ErrorText>{error}</ErrorText>

        {trackingFailed && !finished ? (
          <Button title="Activar seguimiento" icon="navigate-outline" variant="plain" onPress={() => beginTracking({ fromButton: true })} />
        ) : null}

        {profileError && !profile && !finished ? (
          <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
            <Body style={{ fontFamily: "DMSans_700Bold" }}>No se pudo cargar tu perfil.</Body>
            <Caption>
              Hasta que cargue no se envía tu posición al cliente. Lo seguimos intentando solos.
            </Caption>
            <Button title="Reintentar" icon="refresh" onPress={() => setProfileRetry(n => n + 1)} />
          </Card>
        ) : null}

        {/* Prueba de entrega: foto de lo entregado + firma del receptor.
            Obligatoria en paquetes y compras en tienda; opcional en el resto. */}
        {showProof && !finished && (
          <View
            onLayout={e => {
              // Solo la primera vez tras pulsar «Finalizar»: si después cambia
              // de tamaño (foto hecha, un error encima) no se le mueve la
              // pantalla al conductor mientras el receptor firma.
              if (!scrollToProofRef.current) return;
              scrollToProofRef.current = false;
              const y = contentTopRef.current + e.nativeEvent.layout.y - spacing.md;
              scrollRef.current?.scrollTo({ y: Math.max(0, y), animated: true });
            }}
          >
          <Card>
            <Title>Prueba de entrega</Title>
            <Caption>
              {service?.signatureRequired
                ? "En este servicio la firma del receptor es obligatoria."
                : "Opcional, pero te protege si hay una disputa."}
            </Caption>

            <Button
              title={proofPhotoUri ? "Foto hecha ✓ (repetir)" : "Foto de lo entregado"}
              variant="plain"
              onPress={async () => {
                const uris = await takePhoto();
                if (uris[0]) setProofPhotoUri(uris[0]);
              }}
            />

            <Field
              label="¿Quién recibe?"
              value={recipientName}
              onChangeText={setRecipientName}
              placeholder="Nombre de la persona que firma"
            />

            <SignaturePad
              capturing={saving}
              onSigningChange={setSigningOnIos}
              onCapture={base64 => {
                // En envíos de paquete la foto es obligatoria (propuesta §2.3):
                // el remitente no suele estar en la entrega y la foto es la
                // mitad de la prueba.
                if (service?.key === "paquete" && !proofPhotoUri) {
                  setError("En envíos de paquete la foto de la entrega es obligatoria.");
                  return;
                }
                finishDelivery({ signatureBase64: base64 });
              }}
            />

            {!service?.signatureRequired && (
              <Button
                title="Finalizar sin firma"
                variant="plain"
                loading={saving}
                onPress={() => finishDelivery()}
              />
            )}
            <Button title="Volver" variant="plain" onPress={() => setShowProof(false)} disabled={saving} />
          </Card>
          </View>
        )}

        {finished && (
          <Card style={{ backgroundColor: colors.successBg, borderColor: colors.success }}>
            <Body>Servicio terminado. Ya no se comparte tu posición.</Body>
            {/* La duración medida del servicio: base para la conversación del
                tiempo de cortesía (se mide antes de decidir si se cobra). */}
            {order.status === "delivered" && durationLabel(order.pickup_time, order.delivery_time) ? (
              <Caption>
                Tiempo con la carga: {durationLabel(order.pickup_time, order.delivery_time)}
                {durationLabel(order.accepted_at, order.delivery_time)
                  ? ` · desde que aceptaste: ${durationLabel(order.accepted_at, order.delivery_time)}`
                  : ""}
              </Caption>
            ) : null}
          </Card>
        )}

        {/* Cobro en mano AÚN sin confirmar tras terminar: el aviso no se va
            hasta que el conductor diga que tiene el dinero. */}
        {order.status === "delivered" &&
          isCashLike(order, bizum) &&
          order.payment_status !== "paid" && (
            <Card style={{ backgroundColor: colors.warningBg, borderColor: colors.warning }}>
              <Title>Cobro pendiente de confirmar</Title>
              <Caption>
                {`${euro(pactado ?? 0, 2)} ${order.payment_method === "bizum" ? "por Bizum" : "en efectivo"}. Hasta que lo confirmes, el recibo del cliente sale como PENDIENTE.`}
              </Caption>
              <Button title="Ya lo he cobrado" loading={saving} onPress={confirmCollected} />
            </Card>
          )}

        {/* Opinión del conductor: la lee la empresa en el panel de admin. */}
        {order.status === "delivered" && !order.driver_feedback_tags && !order.driver_feedback_text && (
          <Card>
            <Title>¿Cómo fue el servicio?</Title>
            <Caption>Opcional. Lo lee la empresa, no el cliente.</Caption>
            <View style={styles.chips}>
              {FEEDBACK_TAGS.map(tag => {
                const on = feedbackTags.includes(tag);
                return (
                  <Pressable
                    key={tag}
                    onPress={() =>
                      setFeedbackTags(prev =>
                        prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag],
                      )
                    }
                    style={[styles.chip, on && styles.chipOn]}
                  >
                    <Text style={[styles.chipText, on && { color: colors.primary }]}>{tag}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Field
              value={feedbackText}
              onChangeText={setFeedbackText}
              placeholder="Lo que quieras contarle a la empresa sobre este servicio…"
              multiline
            />
            <Button
              title="Enviar opinión"
              disabled={feedbackTags.length === 0 && !feedbackText.trim()}
              loading={saving}
              onPress={sendFeedback}
            />
          </Card>
        )}

        {/* Un solo enlace discreto (canvas 1k): el motivo se elige después, en
            una lista, no con cuatro botones compitiendo con el principal. */}
        {(canCancel || startedTrip) && (
          <Pressable onPress={chooseCancelReason} disabled={saving} style={{ paddingVertical: spacing.sm }}>
            <Text style={styles.cancelLink}>
              {startedTrip ? "No puedo continuar" : "Cancelar servicio"}
            </Text>
          </Pressable>
        )}

        {/* Con la carga ya recogida no se cancela desde la app: se resuelve
            hablando, como en cualquier plataforma seria. */}
        {order.status === "picked_up" && (
          <Card>
            <Title>¿Un problema con este servicio?</Title>
            <Caption>
              Con la carga recogida el servicio ya no se puede cancelar desde la app. Llama a la
              empresa y lo resolvemos contigo.
            </Caption>
            <Button
              title="Avisar a la empresa"
              variant="plain"
              icon="mail-outline"
              onPress={() => openMail(`Incidencia en servicio ${order.id.slice(0, 8)}`)}
            />
          </Card>
        )}
      </View>
      </ScrollView>

      <DateTimeSheet
        visible={iosStartOpen}
        title="¿Cuándo empiezas el servicio?"
        value={order.agreed_start_at ? new Date(order.agreed_start_at) : new Date()}
        minimumDate={new Date()}
        onConfirm={chosen => {
          setIosStartOpen(false);
          const picked = new Date(chosen);
          picked.setSeconds(0, 0);
          proposeStart(picked);
        }}
        onCancel={() => setIosStartOpen(false)}
      />

      {/* Chat flotante con el cliente */}
      <Modal visible={!!zoomPhoto} transparent animationType="fade" onRequestClose={() => setZoomPhoto(null)}>
        <Pressable style={styles.zoomBackdrop} onPress={() => setZoomPhoto(null)}>
          <Image source={{ uri: zoomPhoto }} style={styles.zoomImage} resizeMode="contain" />
        </Pressable>
      </Modal>

      <ChatBubbleButton
        orderId={order.id}
        partnerName={(order.client_name || "").split(" ")[0]}
        bottom={24}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primarySoft },
  chipText: { fontSize: 13, color: colors.mutedForeground },
  // Banda fija arriba, compacta: con el mapa al 70 % cada punto de alto cuenta.
  statusBand: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.screen,
    paddingTop: 6,
    paddingBottom: 12,
  },
  // La fila de tiempo y destino, ahora BAJO el mapa (antes flotaba encima).
  etaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: colors.card,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 13,
    paddingHorizontal: 16,
  },
  // Canvas 1k: rótulo lila, titular blanco de 27 y la siguiente acción debajo.
  statusBandService: { fontSize: 12.5, fontFamily: "DMSans_400Regular", color: "#C9B4F0" },
  statusBandTitle: {
    fontSize: 20,
    lineHeight: 25,
    fontFamily: "Poppins_600SemiBold",
    color: "#FFFFFF",
    letterSpacing: -0.3,
    marginTop: 4,
  },
  statusBandNext: { fontSize: 13, fontFamily: "DMSans_400Regular", color: "#E4D8FA", marginTop: 8 },
  mapWrap: { marginHorizontal: -spacing.screen, position: "relative" },
  floatingEta: {
    position: "absolute",
    left: spacing.screen,
    right: spacing.screen,
    top: 16,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: colors.card,
    borderRadius: 18,
    paddingVertical: 13,
    paddingHorizontal: 16,
    elevation: 3,
  },
  etaBig: { fontSize: 20, lineHeight: 22, fontFamily: "Poppins_700Bold", color: colors.foreground },
  etaKm: { fontSize: 11, fontFamily: "DMSans_400Regular", color: colors.subtle, marginTop: 3 },
  etaDivider: { width: 1, height: 32, backgroundColor: colors.hairline },
  etaAddress: { fontSize: 13.5, lineHeight: 19, fontFamily: "DMSans_500Medium", color: colors.foreground },
  etaMeta: { fontSize: 11.5, fontFamily: "DMSans_400Regular", color: colors.subtle, marginTop: 2 },
  floatingNav: {
    position: "absolute",
    left: spacing.screen,
    right: spacing.screen,
    bottom: 16,
    flexDirection: "row",
    gap: 10,
  },
  navPill: {
    flex: 1,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.card,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    elevation: 3,
  },
  navPillText: { fontSize: 13.5, fontFamily: "Poppins_600SemiBold", color: colors.foreground },
  divider: { height: 1, backgroundColor: colors.border },
  zoomBackdrop: { flex: 1, backgroundColor: "#000000E6", alignItems: "center", justifyContent: "center" },
  zoomImage: { width: "100%", height: "80%" },
  cargoPhoto: { width: 130, height: 110, borderRadius: 12, backgroundColor: colors.secondary },
  detailGrid: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  detailItem: { minWidth: 96, gap: 2 },
  detailValue: { fontSize: 14, fontFamily: "DMSans_700Bold", color: colors.foreground },
  helpBox: { backgroundColor: colors.background, borderRadius: 12, padding: 12, gap: 2 },
  paymentBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 16,
  },
  paymentTitle: { fontSize: 15, fontFamily: "Poppins_600SemiBold", color: colors.foreground },
  clientRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  clientAvatar: {
    width: 42,
    height: 42,
    borderRadius: radius.full,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  clientInitial: { fontSize: 17, fontFamily: "Poppins_700Bold", color: colors.primary },
  callButton: {
    width: 40,
    height: 40,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelLink: { fontSize: 13.5, fontFamily: "DMSans_500Medium", color: colors.destructive, textAlign: "center" },
  stepper: { flexDirection: "row", gap: spacing.xs, marginTop: spacing.xs },
  stepperBar: { flex: 1, height: 4, borderRadius: radius.full },
});
