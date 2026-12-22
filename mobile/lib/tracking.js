import { Platform } from "react-native";
import * as Location from "expo-location";
import * as TaskManager from "expo-task-manager";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { requestForegroundLocation, requestTrackingBackgroundLocation } from "./locationDisclosure";
import { supabase } from "./supabase";
import { isParked, isParkedRepeat, isStillRepeat, metersBetween, pickFix } from "./geo";
import { ACTIVE_STATUSES, isActiveJob } from "./activeJobs";

/**
 * Posición del conductor en SEGUNDO PLANO. Es la funcionalidad que justifica la
 * app: en la web el GPS solo emite con la pestaña abierta y en primer plano, así
 * que al bloquear el móvil o abrir Google Maps para navegar la posición se
 * congelaba en la BD y el cliente la seguía viendo como actual.
 *
 * Solo corre mientras hay un servicio en curso: se arranca al aceptar/continuar
 * un trabajo y se para al finalizarlo, cancelarlo o pasar a No disponible.
 */
const TASK = "clicyvoy-driver-location";
const PROFILE_KEY = "driver_profile_id";
// Aviso de llegada: destino de la fase actual y radio a partir del cual se
// considera "está llegando". 150 m es una manzana: da tiempo a bajar.
const ARRIVAL_KEY = "driver_arrival_target";
const ARRIVAL_RADIUS_M = 150;
// Último fix ESCRITO en la BD ({ lat, lng, ts }): con él se descartan fixes
// viejos y saltos imposibles. Vive en AsyncStorage porque la tarea puede
// arrancar en un proceso nuevo (app cerrada) sin estado de módulo.
const LAST_FIX_KEY = "driver_last_fix";
// Última comprobación de «¿sigue haciendo falta el GPS?» (checkStillNeeded).
const NEED_CHECK_KEY = "driver_tracking_need_check";
const NEED_CHECK_MS = 5 * 60 * 1000;
// Ids de los servicios activos vistos en la última comprobación: si luego la
// lista vuelve vacía, se releen uno a uno antes de parar (hasActiveJob).
const TRACKED_JOBS_KEY = "driver_tracking_jobs";
// Versión de las opciones de captura. Si un conductor está a mitad de servicio
// cuando llega una actualización, el seguimiento ya está arrancado con las
// opciones viejas: al ver otra versión se le pasan las nuevas (startTracking).
const OPTIONS_VERSION_KEY = "driver_tracking_options_v";
// "4" (diciembre 2026): captura cada 6 s en vez de 4 (ahorro de batería).
const OPTIONS_VERSION = "4";
// Última renovación forzada de la sesión. En AsyncStorage y no solo en
// memoria: Android recrea a menudo el contexto JS sin interfaz y el límite de
// una cada 2 min se reiniciaría con él.
const FORCED_REFRESH_KEY = "driver_last_forced_refresh";
// iPhone: separación mínima entre dos escrituras de posición (ver handleLocations).
const IOS_MIN_WRITE_GAP_MS = 5500;

/**
 * Opciones de captura.
 *
 * - `High` y no `BestForNavigation`: en Android las dos (y `Highest`) acaban
 *   en la misma prioridad nativa, PRIORITY_HIGH_ACCURACY (LocationHelpers.kt
 *   de expo-location); solo cambian el intervalo y la distancia por defecto,
 *   que aquí se fijan a mano. Con `Balanced` (lo de antes) Android tiraba de
 *   wifi y antenas: posiciones a 50-100 m, en otra calle.
 * - (Noviembre; desde diciembre cada 6 s, ver abajo.) Cada 4 s, sin distancia mínima: el cliente ve avanzar la furgoneta de
 *   verdad, también a 120 km/h por la autovía (antes, cada 10 s, eran saltos
 *   de 300 m). Sin distancia mínima, un conductor parado sigue dando señal;
 *   la tarea solo escribe una vez cada 20 s mientras no se mueva (ver
 *   isStillRepeat en lib/geo.js), así consta como viva sin reptar.
 * - Gasta más batería, pero el seguimiento SOLO corre con un servicio en
 *   curso (se para al finalizar, cancelar o pasar a No disponible) y el
 *   conductor suele ir con el móvil cargando en el coche: compensa.
 *
 * Diciembre 2026 (queja de batería del dueño, 1-dic), sin volver a los saltos:
 * - Precisión alta igual, pero cada 6 s en vez de 4: un tercio menos de
 *   despertares del GPS y de escrituras en marcha. A 120 km/h son 200 m entre
 *   posiciones; el mapa del cliente las une deslizándose (glidePlan, tope 7 s).
 * - Distancia mínima 0 a propósito, y no 10 m: con distancia mínima Android e
 *   iOS NO entregan nada mientras el conductor está quieto, la posición dejaría
 *   de constar como «en vivo» en el mapa del cliente mientras carga, y la tarea
 *   no podría ni enviar el latido. Los «10 m» se aplican al ENVIAR: un fix a
 *   menos de 10 m (o de su precisión) del último enviado no se envía
 *   (isStillRepeat).
 * - Parado de verdad (velocidad ~0 en 3 lecturas seguidas): solo se envía una
 *   posición cada 30 s (isParked / isParkedRepeat en lib/geo.js).
 * - Si ya no queda ningún servicio que lo necesite (el cliente canceló con la
 *   app del conductor cerrada, el admin lo reasignó…), la propia tarea se para
 *   sola (comprobación cada 5 min, ver checkStillNeeded).
 */
const CAPTURE_OPTIONS = {
  accuracy: Location.Accuracy.High,
  timeInterval: 6000,
  distanceInterval: 0,
  pausesUpdatesAutomatically: false,
  // Android exige una notificación persistente para el servicio en primer
  // plano; además le dice al conductor que está compartiendo su posición, que
  // es lo honesto.
  foregroundService: {
    notificationTitle: "ClicyVoy · servicio en curso",
    notificationBody: "Compartiendo tu posición con el cliente",
    notificationColor: "#7145d6",
  },
  // iPhone: sin servicio en primer plano ni notificación. Lo equivalente es
  // decirle al sistema que es navegación en coche (filtra mejor y no corta en
  // los semáforos), enseñar el indicador azul de «usando tu ubicación» (con él
  // iOS sigue enviando posiciones en segundo plano aunque solo haya permiso
  // «Al usar la app») y no pausar nunca: con pausa automática iOS puede dejar
  // de enviar posiciones en un semáforo largo o mientras carga y, con permiso
  // «Al usar la app», no las reanuda hasta que se abre la app (la furgoneta se
  // congelaría en el mapa del cliente). El ahorro en iPhone viene de
  // AutomotiveNavigation (filtra lecturas inútiles) y del envío espaciado.
  // Con la app en segundo plano iOS da una posición por segundo: se juntan en
  // lotes de 6 s, como en Android.
  // Solo se añade en iOS: las opciones de Android no cambian (ni su versión).
  ...(Platform.OS === "ios"
    ? {
        activityType: Location.ActivityType.AutomotiveNavigation,
        showsBackgroundLocationIndicator: true,
        pausesUpdatesAutomatically: false,
        deferredUpdatesInterval: 6000,
      }
    : {}),
};

let lastFixCache = null;

// Una marca en el futuro (reloj del móvil cambiado) congelaría el mapa para
// siempre: todo fix nuevo parecería "más viejo". Vale para la copia en
// memoria y para la guardada.
const plausibleStamp = fix => !!fix && Number.isFinite(fix.ts) && fix.ts <= Date.now() + 60_000;

async function readLastFix() {
  if (lastFixCache && plausibleStamp(lastFixCache)) return lastFixCache;
  lastFixCache = null;
  try {
    const raw = await AsyncStorage.getItem(LAST_FIX_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (plausibleStamp(parsed)) {
      lastFixCache = parsed;
      return parsed;
    }
  } catch {
    /* marca ilegible: como si no hubiera */
  }
  return null;
}

async function saveLastFix(fix) {
  lastFixCache = fix;
  await AsyncStorage.setItem(LAST_FIX_KEY, JSON.stringify(fix)).catch(() => {});
}

async function clearLastFix() {
  lastFixCache = null;
  await AsyncStorage.removeItem(LAST_FIX_KEY).catch(() => {});
}

/**
 * Avisa al cliente cuando el conductor entra en el radio de llegada, UNA sola
 * vez por pedido y fase. La marca vive en el dispositivo porque esta tarea
 * corre sin interfaz y no puede consultar estado de React.
 */
async function maybeNotifyArrival(position) {
  const orderRaw = await AsyncStorage.getItem(ARRIVAL_KEY);
  if (!orderRaw) return;
  const arrival = JSON.parse(orderRaw); // { orderId, lat, lng, phase, notified }
  if (arrival.notified) return;

  const distance = metersBetween(position, { lat: arrival.lat, lng: arrival.lng });
  if (distance > ARRIVAL_RADIUS_M) return;

  // Marcar ANTES de llamar: si el push falla, no se reintenta en bucle cada
  // pocos segundos mientras el conductor espera en el portal.
  // Se marca como avisado en vez de borrar: al borrarlo, reabrir la pantalla
  // del servicio volvía a fijar el destino y el cliente recibía otro aviso.
  await AsyncStorage.setItem(ARRIVAL_KEY, JSON.stringify({ ...arrival, notified: true }));
  await supabase.functions
    .invoke("send-push", { body: { mode: "driver_arriving", order_id: arrival.orderId } })
    .catch(() => {});
}

async function readArrivalTarget() {
  try {
    const raw = await AsyncStorage.getItem(ARRIVAL_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // marca ilegible: como si no hubiera
  }
}

const STARTED_STATUSES = ["in_transit", "picked_up"];

/**
 * El destino guardado es de OTRO servicio: ¿hay que respetarlo? Sí si ese
 * servicio sigue activo (lib/activeJobs.js) y no va por detrás de este (un
 * servicio ya empezado manda sobre uno solo aceptado). Si no se puede saber
 * (sin red, sin sesión), tampoco se pisa.
 */
async function otherTargetWins(otherId, orderId) {
  try {
    const { data, error } = await supabase
      .from("transport_requests")
      .select("id, status, scheduled_at, agreed_start_at, agreed_start_status")
      .in("id", [otherId, orderId]);
    if (error || !data) return true;
    const mine = data.find(row => row.id === orderId);
    const other = data.find(row => row.id === otherId);
    if (!mine) return true; // ni el mío se ve: sesión dudosa, no se toca
    if (!other || !isActiveJob(other)) return false; // ya no es mío o ya no está en marcha
    const rank = job => (STARTED_STATUSES.includes(job.status) ? 1 : 0);
    return rank(other) >= rank(mine);
  } catch {
    return true;
  }
}

/**
 * Fija a qué punto se está yendo, para el aviso de llegada. Lo llama la
 * pantalla del servicio cada vez que cambia la fase (a recoger / a entregar),
 * y solo con el servicio ACTIVO. Hay un único destino para todo el móvil: no
 * se pisa el de otro servicio que siga en marcha (ver otherTargetWins).
 */
export async function setArrivalTarget(orderId, target, phase) {
  if (!orderId || !target?.lat) {
    await AsyncStorage.removeItem(ARRIVAL_KEY).catch(() => {});
    return;
  }
  const current = await readArrivalTarget();
  if (current?.orderId) {
    // Si ya está fijado ESTE destino, no se toca: reescribirlo reactivaría un
    // aviso ya enviado en la misma fase.
    if (current.orderId === orderId && current.phase === phase) return;
    if (current.orderId !== orderId && (await otherTargetWins(current.orderId, orderId))) return;
  }
  await AsyncStorage.setItem(
    ARRIVAL_KEY,
    JSON.stringify({ orderId, lat: target.lat, lng: target.lng, phase }),
  ).catch(() => {});
}

/** Quita el destino de llegada SOLO si es de este servicio (no el de otro). */
export async function clearArrivalTarget(orderId) {
  if (!orderId) return;
  const current = await readArrivalTarget();
  if (current?.orderId === orderId) await AsyncStorage.removeItem(ARRIVAL_KEY).catch(() => {});
}

let lastForcedRefreshAt = 0;

async function readLastForcedRefresh() {
  let stored = Number(await AsyncStorage.getItem(FORCED_REFRESH_KEY).catch(() => null)) || 0;
  // Un sello en el futuro (reloj del móvil corregido) no puede bloquear el refresco.
  if (stored > Date.now()) stored = 0;
  lastForcedRefreshAt = Math.max(lastForcedRefreshAt, stored);
  return lastForcedRefreshAt;
}

/**
 * Promesa con tope de tiempo: resuelve `fallback` si tarda más de `ms`. Las
 * ejecuciones de la tarea van en fila, así que una petición colgada (cambio de
 * antena en la autovía, socket muerto) no puede dejar paradas todas las
 * posiciones que vienen detrás.
 */
function withTimeout(promise, ms, fallback) {
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Escribe la posición en la fila del conductor. Devuelve true si se guardó. */
async function writeFix(profileId, fix) {
  // Cada intento se corta a los 8 s (abortSignal de postgrest-js).
  const update = () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    return supabase
      .from("driver_profiles")
      .update({
        current_lat: fix.lat,
        current_lng: fix.lng,
        // Marca de frescura: la hora del FIX, no la de escritura. Un lote que
        // llega con retraso no debe presentarse como posición de ahora mismo.
        // Requiere la migración 0011.
        location_updated_at: new Date(fix.ts).toISOString(),
      })
      .eq("id", profileId)
      // Pedir la fila de vuelta: si la sesión caducó y no se pudo renovar, la
      // petición sale con la clave anónima, la RLS no deja tocar nada y el
      // update "va bien" con 0 filas. Así se nota.
      .select("id")
      .abortSignal(controller.signal)
      .then(
        result => result,
        err => ({ data: null, error: err, status: 0 }),
      )
      .finally(() => clearTimeout(timer));
  };

  // Cada petición de supabase-js ya pasa por auth.getSession(), que renueva el
  // token si está a punto de caducar: no hace falta llamarlo en cada fix. Solo
  // si la escritura falla por sesión se fuerza la renovación y se reintenta
  // UNA vez.
  let { data, error, status } = await update();
  const authProblem =
    status === 401 ||
    status === 403 ||
    /jwt|token|auth/i.test(error?.message || "") ||
    (!error && !data?.length);
  // Como mucho una renovación forzada cada 2 min: si el fallo no es de sesión
  // (fila borrada, sin red), no se machaca al servidor de auth cada 4 s.
  if (authProblem && Date.now() - (await readLastForcedRefresh()) > 120_000) {
    lastForcedRefreshAt = Date.now();
    await AsyncStorage.setItem(FORCED_REFRESH_KEY, String(lastForcedRefreshAt)).catch(() => {});
    await withTimeout(supabase.auth.refreshSession().catch(() => {}), 8000);
    ({ data, error } = await update());
  }
  return !error && !!data?.length;
}

/** Velocidades (m/s) de las últimas lecturas del GPS, la más nueva al final.
 *  En memoria: si Android recrea la tarea se empieza de cero (= «en marcha»,
 *  que es lo prudente: se envía más, nunca menos). */
let recentSpeeds = [];
function rememberSpeeds(locations) {
  const sorted = [...(locations || [])].sort((a, b) => (a?.timestamp || 0) - (b?.timestamp || 0));
  for (const loc of sorted) {
    const speed = loc?.coords?.speed;
    recentSpeeds.push(typeof speed === "number" && Number.isFinite(speed) ? speed : NaN);
  }
  recentSpeeds = recentSpeeds.slice(-5);
}

async function handleLocations(locations) {
  // Sin servicio que lo necesite, la tarea se para sola (cada 5 min se mira).
  await withTimeout(checkStillNeeded(), 10_000).catch(() => {});
  // El id del perfil se guardó al arrancar: esta tarea se ejecuta fuera de
  // React (incluso con la app cerrada), así que no puede rehacer el lookup por
  // email ni leer estado de la interfaz.
  const profileId = await AsyncStorage.getItem(PROFILE_KEY);
  if (!profileId) return;
  // TODAS las lecturas cuentan para saber si está parado, también las que
  // luego no se envían (si no, solo se verían las que pasan los filtros).
  rememberSpeeds(locations);

  // Del lote, el fix más reciente con buena precisión, no a ciegas el último:
  // ver pickFix en lib/geo.js.
  const last = await readLastFix();
  const fix = pickFix(locations, last, Date.now());
  if (!fix) return;
  // Parado: dentro del ruido del GPS y hace menos de 20 s de lo escrito. No se
  // escribe ni se toca lo guardado, para que la cuenta de 20 s siga corriendo.
  if (isStillRepeat(last, fix)) return;
  // Parado de verdad (velocidad ~0 en las últimas lecturas): latido cada 30 s.
  if (isParkedRepeat(last, fix, isParked(recentSpeeds))) return;
  // iPhone: con la app delante iOS entrega una posición por segundo sin
  // agruparlas (el lote de 6 s solo vale en segundo plano). Como mucho una
  // escritura cada ~5,5 s, como en Android; lo saltado no se pierde, el
  // siguiente fix trae la posición más nueva. Va después de isStillRepeat
  // para no tocar el latido del conductor parado (cada 20 s).
  if (Platform.OS === "ios" && last && fix.ts - last.ts < IOS_MIN_WRITE_GAP_MS) return;
  // El GPS puede ir unos segundos por delante del reloj del móvil: nunca se
  // escribe una hora futura, y siempre posterior a la anterior.
  const ts = Math.max(Math.min(fix.ts, Date.now()), (last?.ts || 0) + 1);
  // La precisión se guarda para el filtro de saltos del siguiente lote.
  const accepted = { lat: fix.lat, lng: fix.lng, ts, acc: fix.acc };

  if (!(await writeFix(profileId, accepted))) return;
  await saveLastFix(accepted);

  try {
    await withTimeout(maybeNotifyArrival({ lat: accepted.lat, lng: accepted.lng }), 8000);
  } catch {
    /* el aviso de llegada nunca debe tumbar el seguimiento */
  }
}

/**
 * Cola de UNA sola tanda pendiente. Los lotes que Android entrega mientras se
 * escribe se juntan, y el siguiente turno elige el mejor fix de todo lo
 * acumulado: con mala cobertura no se escriben uno a uno fixes ya viejos
 * antes de llegar a los frescos. Una sola escritura a la vez, en orden.
 */
let pendingLocations = [];
let worker = null;

async function drainPending() {
  try {
    while (pendingLocations.length) {
      const batch = pendingLocations;
      pendingLocations = [];
      // Cada turno, como mucho 25 s (dos intentos de escritura, una
      // renovación de sesión y el aviso de llegada caben de sobra). Nunca se
      // lanza fuera: un error suelto no puede dejar al cliente sin furgoneta.
      await withTimeout(handleLocations(batch), 25_000).catch(() => {});
    }
  } finally {
    worker = null;
  }
}

TaskManager.defineTask(TASK, ({ data, error }) => {
  if (error || !data?.locations?.length) return worker || Promise.resolve();
  pendingLocations = pendingLocations.concat(data.locations);
  if (!worker) worker = drainPending();
  return worker;
});

/**
 * Pide permiso de ubicación en segundo plano y arranca el seguimiento.
 * Devuelve el motivo si no se pudo, para que la pantalla lo explique en vez de
 * fallar en silencio.
 */
export async function startTracking(profileId) {
  if (!profileId) return { ok: false, reason: "Sin perfil de conductor." };

  const foreground = await requestForegroundLocation("driver");
  if (!foreground.granted) {
    return {
      ok: false,
      declined: !!foreground.declined,
      // Denegado «para siempre»: el sistema ya no vuelve a preguntar y solo
      // se arregla desde los Ajustes del teléfono (la pantalla ofrece abrirlos).
      needsSettings: !foreground.declined && foreground.canAskAgain === false,
      reason: foreground.declined
        ? "Has elegido «Ahora no» en el aviso de ubicación: el cliente no puede seguirte. Pulsa «Activar seguimiento» cuando quieras."
        : "Necesitamos tu ubicación para que el cliente te siga.",
    };
  }

  // Android pide el permiso de segundo plano por separado y solo después del de
  // primer plano. Sin él, la posición se congela al bloquear la pantalla.
  //
  // iPhone: se pide «Siempre» como mejora (el sistema ofrece el cambio una sola
  // vez), pero NO es imprescindible: con «Al usar la app», el modo de fondo
  // «location» y el indicador azul, el seguimiento arrancado aquí, con la app
  // delante, sigue enviando posiciones con la pantalla bloqueada o en Google
  // Maps (expo-location en iOS solo exige el permiso de primer plano para
  // startLocationUpdatesAsync). Lo que sin «Siempre» no hay es relanzar la app
  // si el sistema la cierra. Por eso en iOS un «no» aquí no bloquea.
  // En iPhone, con tope: el seguimiento no puede quedarse esperando a un aviso
  // que el sistema quizá no enseñe.
  const background =
    Platform.OS === "ios"
      ? await withTimeout(requestTrackingBackgroundLocation(), 30_000, { granted: false })
      : await requestTrackingBackgroundLocation();
  if (!background.granted && Platform.OS !== "ios") {
    // Si lo que rechazó fue nuestro aviso (y el permiso SÍ está), decir que
    // falta el permiso le mandaría a buscar algo que ya tiene.
    return {
      ok: false,
      declined: !!background.declined,
      needsSettings: !background.declined && background.canAskAgain === false,
      reason: background.declined
        ? "Has elegido «Ahora no» en el aviso de ubicación: el cliente no puede seguirte. Pulsa «Activar seguimiento» cuando quieras."
        : "Falta el permiso «Permitir todo el tiempo». Sin él tu posición deja de actualizarse al bloquear el móvil.",
    };
  }

  await AsyncStorage.setItem(PROFILE_KEY, String(profileId));

  if (await Location.hasStartedLocationUpdatesAsync(TASK)) {
    // Ya en marcha (p. ej. el conductor reabre el servicio). Si se arrancó con
    // opciones de otra versión de la app, se le pasan las nuevas: volver a
    // llamar a startLocationUpdatesAsync sobre una tarea ya registrada solo
    // actualiza sus opciones y reinicia la captura en el sitio, sin parar el
    // servicio ni la notificación (TaskService.registerTask → setOptions).
    // Solo se puede con la app delante, que es justo cuando se llama esto.
    const version = await AsyncStorage.getItem(OPTIONS_VERSION_KEY).catch(() => null);
    if (version !== OPTIONS_VERSION) {
      try {
        await Location.startLocationUpdatesAsync(TASK, CAPTURE_OPTIONS);
        await AsyncStorage.setItem(OPTIONS_VERSION_KEY, OPTIONS_VERSION).catch(() => {});
      } catch {
        // Sigue con las opciones de antes: peor posición, pero posición.
      }
    }
    return { ok: true };
  }

  // Arranque desde cero: lo escrito en un servicio anterior no cuenta.
  await clearLastFix();
  await Location.startLocationUpdatesAsync(TASK, CAPTURE_OPTIONS);
  await AsyncStorage.setItem(OPTIONS_VERSION_KEY, OPTIONS_VERSION).catch(() => {});

  return { ok: true };
}

export async function stopTracking() {
  if (await Location.hasStartedLocationUpdatesAsync(TASK)) {
    await Location.stopLocationUpdatesAsync(TASK);
  }
  await AsyncStorage.removeItem(PROFILE_KEY);
  await AsyncStorage.removeItem(OPTIONS_VERSION_KEY).catch(() => {});
  await AsyncStorage.removeItem(NEED_CHECK_KEY).catch(() => {});
  await AsyncStorage.removeItem(TRACKED_JOBS_KEY).catch(() => {});
  recentSpeeds = [];
  await clearLastFix();
}

/**
 * Para el seguimiento SOLO si no queda otro servicio mío que lo necesite.
 * Desde que los programados no bloquean, el conductor puede tener varios
 * aceptados: al terminar o cancelar uno, el GPS no debe apagarse si hay otro
 * en marcha o a menos de 60 min (lib/activeJobs.js). Solo se para con una
 * respuesta clara (hasActiveJob === false): sin sesión, sin red o con error
 * sigue, y la comprobación de cada 5 min (checkStillNeeded) lo parará cuando
 * se pueda confirmar. Apagarlo por error dejaría al cliente de OTRO servicio
 * en marcha sin furgoneta en el mapa.
 */
export async function stopTrackingIfIdle(userId) {
  if ((await hasActiveJob(userId)) !== false) return false;
  await stopTracking();
  return true;
}

const JOB_FIELDS = "id, status, driver_id, scheduled_at, agreed_start_at, agreed_start_status";

async function readTrackedJobs() {
  try {
    const parsed = JSON.parse((await AsyncStorage.getItem(TRACKED_JOBS_KEY)) || "[]");
    return Array.isArray(parsed) ? parsed.filter(id => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/**
 * ¿Tengo algún servicio que necesite el GPS? true / false / null (no se sabe).
 *
 * Una lista vacía NO basta para parar: con la sesión caducada la consulta
 * sale sin usuario, la RLS no deja ver nada y la respuesta llega vacía y sin
 * error (como en writeFix). Por eso se apuntan los servicios activos vistos
 * (TRACKED_JOBS_KEY) y, si la lista vuelve vacía, se relee cada uno por id:
 *   · alguno sigue activo y mío → true (no se para);
 *   · todos llegan y ya no están activos o ya no son míos → false;
 *   · alguno no llega (sesión dudosa, o ya no lo puedo ver) → solo se da por
 *     terminado si la sesión está viva de verdad: se lee mi propio perfil
 *     (PROFILE_KEY); si no sale, null (no se para).
 * Sin servicios apuntados, la misma comprobación de sesión decide.
 */
async function hasActiveJob(userId) {
  if (!userId) return null;
  try {
    const { data, error } = await supabase
      .from("transport_requests")
      .select(JOB_FIELDS)
      .eq("driver_id", userId)
      .in("status", ACTIVE_STATUSES)
      .limit(20);
    if (error) return null;
    const active = (data || []).filter(job => isActiveJob(job));
    if (active.length) {
      await AsyncStorage.setItem(TRACKED_JOBS_KEY, JSON.stringify(active.map(job => job.id))).catch(() => {});
      return true;
    }

    const tracked = await readTrackedJobs();
    if (tracked.length) {
      const { data: rows, error: err } = await supabase.from("transport_requests").select(JOB_FIELDS).in("id", tracked);
      if (err || !rows) return null;
      if (rows.some(job => job.driver_id === userId && isActiveJob(job))) return true;
      if (rows.length === tracked.length) return false;
    }
    return (await sessionIsLive()) ? false : null;
  } catch {
    return null;
  }
}

/** ¿La sesión funciona de verdad? Se lee la fila de mi perfil de conductor. */
async function sessionIsLive() {
  const profileId = await AsyncStorage.getItem(PROFILE_KEY).catch(() => null);
  if (!profileId) return false;
  const { data, error } = await supabase.from("driver_profiles").select("id").eq("id", profileId).limit(1);
  return !error && !!data?.length;
}

/**
 * Red de seguridad de batería: la tarea mira cada 5 min si sigue haciendo
 * falta. Si el servicio se cerró sin pasar por la pantalla del conductor
 * (cancelación del cliente o reasignación del admin con la app cerrada), se
 * para sola. Solo se para con una respuesta clara: sin red (túnel) sigue.
 */
async function checkStillNeeded() {
  const lastCheck = Number(await AsyncStorage.getItem(NEED_CHECK_KEY).catch(() => null)) || 0;
  if (lastCheck <= Date.now() && Date.now() - lastCheck < NEED_CHECK_MS) return;
  await AsyncStorage.setItem(NEED_CHECK_KEY, String(Date.now())).catch(() => {});
  const { data } = await supabase.auth.getSession().catch(() => ({ data: null }));
  const userId = data?.session?.user?.id;
  if ((await hasActiveJob(userId)) === false) await stopTracking();
}

export async function isTracking() {
  return Location.hasStartedLocationUpdatesAsync(TASK);
}

/**
 * ¿Está el seguimiento en condiciones de llegar al cliente? Para el vigilante
 * de la pantalla del servicio (casos reales, 15-dic-2026): el GPS del móvil
 * apagado desde la barra rápida, el permiso dado como «ubicación aproximada»
 * (Android 12+: posiciones a 2-3 km que el filtro descarta, y el cliente no
 * ve moverse nada) o la tarea parada por el sistema (ahorro de batería, app
 * cerrada a la fuerza). Nunca lanza: lo que no se puede saber cuenta como bien.
 */
export async function trackingHealth() {
  const safe = (promise, fallback) => promise.catch(() => fallback);
  const [running, servicesOn, foreground, background] = await Promise.all([
    safe(Location.hasStartedLocationUpdatesAsync(TASK), true),
    safe(Location.hasServicesEnabledAsync(), true),
    safe(Location.getForegroundPermissionsAsync(), null),
    safe(Location.getBackgroundPermissionsAsync(), null),
  ]);
  return {
    running,
    servicesOn,
    granted: !!foreground?.granted,
    // Si solo se dio la aproximada, Android dice «coarse» e iPhone «reduced».
    precise: foreground?.android?.accuracy !== "coarse" && foreground?.ios?.accuracy !== "reduced",
    // En iPhone «Siempre» no es imprescindible (ver startTracking).
    backgroundOk: Platform.OS === "ios" || !!background?.granted,
  };
}
