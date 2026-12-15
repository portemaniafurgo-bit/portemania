import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Dimensions, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker, Polyline, PROVIDER_GOOGLE } from "react-native-maps";
import { Ionicons } from "@expo/vector-icons";
import { useIsFocused } from "expo-router";
import { fetchRouteEta, straightLineEta } from "../lib/eta";
import { distanceToPolyline, glidePlan, lerpPoint } from "../lib/geo";
import { regionFor } from "../lib/mapRegion";
import { locationFreshness } from "../lib/orders";
import { Caption } from "./ui";
import { colors, radius, spacing } from "../theme";

/**
 * Mapa de seguimiento con Google Maps (react-native-maps). En Android, Google
 * con la clave de EXPO_PUBLIC_GOOGLE_MAPS_KEY (ver app.config.js); en iPhone,
 * el mapa de Apple que trae el sistema: no hay clave de Google para iOS.
 *
 * Muestra al conductor, el destino, la ruta por carretera y —lo que la web no
 * tiene— la FRESCURA de la posición: una posición congelada no puede
 * presentarse como si fuera actual.
 */
const PROVIDER = Platform.OS === "android" ? PROVIDER_GOOGLE : undefined;

// Encuadre de los dos puntos: nunca más cerca que este zoom (el de antes)
// aunque la furgoneta esté a 30 m de la puerta, ni con menos separación que
// esta (grados) se usa el encuadre de Google, que acercaría hasta el edificio.
const MAX_FIT_ZOOM = 16;
const MIN_FIT_SPAN = 0.003;

/** Región aproximada que abarca dos puntos con margen (solo para montar). */
function regionForTwo(a, b) {
  return {
    latitude: (a.lat + b.lat) / 2,
    longitude: (a.lng + b.lng) / 2,
    latitudeDelta: Math.max(Math.abs(a.lat - b.lat) * 1.6, 0.005),
    longitudeDelta: Math.max(Math.abs(a.lng - b.lng) * 1.6, 0.005),
  };
}

const toLatLng = ({ lat, lng }) => ({ latitude: lat, longitude: lng });

// Furgoneta (morada en vivo, naranja si la posición es vieja). Metro elige
// @2x/@3x según la pantalla.
const VAN_PIN = require("../assets/map/van-pin.png");
const VAN_PIN_STALE = require("../assets/map/van-pin-stale.png");
// Canvas 2l: recogida morada, entrega negra con bandera amarilla.
const PICKUP_PIN = require("../assets/map/pickup-pin.png");
const DROPOFF_PIN = require("../assets/map/dropoff-pin.png");

/**
 * Cuándo se vuelve a pedir la ruta (Google Routes y, de respaldo, el servidor
 * público de OSRM: no se le puede pedir en cada posición, y antes cada
 * respuesta redibujaba la línea):
 * - al cambiar el destino (de la recogida a la entrega);
 * - si el conductor se aparta más de 150 m de la línea dibujada;
 * - y, aunque vaya por ella, cada 45 s, para recalibrar el tiempo.
 * Nunca dos peticiones a la vez ni con menos de 10 s entre ellas. Mientras
 * llega la nueva, o si falla, se sigue viendo la anterior.
 */
const OFF_ROUTE_M = 150;
const ROUTE_REFRESH_MS = 45_000;
const ROUTE_MIN_GAP_MS = 10_000;
// Sin ninguna ruta buena todavía (Google y OSRM caídos), se reintenta cada 15 s.
const ROUTE_RETRY_MS = 15_000;
// Una petición sin respuesta en 25 s se da por muerta y no bloquea las
// siguientes. eta.js corta Google a los 10 s y OSRM a otros 10 s: con los
// dos colgados son 20 s, y esto es la red de seguridad por encima.
const ROUTE_DEAD_MS = 25_000;
// La etiqueta «en vivo / hace N min» se recalcula sola cada 15 s: si dejan de
// llegar posiciones, tiene que acabar diciéndolo.
const FRESHNESS_TICK_MS = 15_000;

// Margen (dp) alrededor de la ruta al encuadrar los dos puntos.
const FIT_PAD = 70;

function timeOf(iso) {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/**
 * La furgoneta, deslizándose de una posición a la siguiente en vez de saltar.
 *
 * Va en su propio componente para que cada fotograma de la animación
 * re-renderice SOLO este marcador, no el mapa entero ni la ruta. Cambiar la
 * `coordinate` de un Marker solo lo recoloca sobre el mapa: su dibujo no se
 * rehace. Como mucho ~30 repintados por segundo: de sobra para el ojo y la
 * mitad de trabajo en móviles modestos.
 *
 * Sin pegarla a la ruta a propósito: si el GPS dice que va por otra calle, se
 * enseña por donde va.
 */
const DriverMarker = memo(function DriverMarker({ position, stale }) {
  const [shown, setShown] = useState(() => ({ lat: position.lat, lng: position.lng }));
  const shownRef = useRef(shown);
  const prevFixRef = useRef({
    lat: position.lat,
    lng: position.lng,
    ms: timeOf(position.updatedAt),
    receivedAt: Date.now(),
  });
  const frameRef = useRef(null);
  // Con otra pantalla encima (el chat), sin animación: se coloca de golpe y
  // no corre ningún fotograma que nadie ve.
  const focused = useIsFocused();
  const focusedRef = useRef(focused);
  focusedRef.current = focused;

  const stop = () => {
    if (frameRef.current != null) globalThis.cancelAnimationFrame(frameRef.current);
    frameRef.current = null;
  };

  useEffect(() => {
    const prev = prevFixRef.current;
    const to = { lat: position.lat, lng: position.lng };
    if (prev.lat === to.lat && prev.lng === to.lng) return;
    const nextMs = timeOf(position.updatedAt);
    const receivedAt = Date.now();
    // Tiempo entre los dos fixes según el GPS; si falta alguna marca, el que
    // pasó entre que llegaron.
    const gapMs = prev.ms != null && nextMs != null ? nextMs - prev.ms : receivedAt - prev.receivedAt;
    prevFixRef.current = { ...to, ms: nextMs, receivedAt };

    // Siempre desde donde está pintada AHORA (quizá a mitad de un
    // deslizamiento), no desde el fix anterior: así no hay tirones.
    stop();
    const from = shownRef.current;
    const plan = glidePlan(from, to, gapMs);
    const paint = point => {
      shownRef.current = point;
      setShown(point);
    };
    if (plan.instant || !focusedRef.current) {
      paint(to);
      return;
    }
    const start = Date.now();
    let lastPaint = 0;
    const step = () => {
      const now = Date.now();
      const t = (now - start) / plan.durationMs;
      if (t >= 1) {
        frameRef.current = null;
        paint(to);
        return;
      }
      if (now - lastPaint >= 33) {
        lastPaint = now;
        paint(lerpPoint(from, to, t));
      }
      frameRef.current = globalThis.requestAnimationFrame(step);
    };
    frameRef.current = globalThis.requestAnimationFrame(step);
  }, [position.lat, position.lng, position.updatedAt]);

  // Al perder el foco a mitad de deslizamiento, a su sitio y sin fotogramas.
  useEffect(() => {
    if (focused || frameRef.current == null) return;
    stop();
    const { lat, lng } = prevFixRef.current;
    shownRef.current = { lat, lng };
    setShown({ lat, lng });
  }, [focused]);

  // Al desmontar, ni un fotograma más.
  useEffect(() => stop, []);

  // Imagen PNG y no una vista: en Android (nueva arquitectura) Google pinta
  // los marcadores hechos con vistas como una «foto» y, a veces, la foto sale
  // vacía o se pierde al moverse: la furgoneta desaparecía y solo quedaba la
  // línea (bug real, 11-dic-2026). Una imagen la dibuja el propio mapa y no
  // depende de fuentes de iconos ni de cuándo se congela la vista.
  // Una `key` por color: al pasar de «en vivo» a «vieja» (o al revés) se
  // pone un marcador NUEVO en vez de cambiarle la imagen al que hay. En
  // Android cambiar `image` a un marcador ya pintado lo dejaba, a veces, sin
  // dibujo: la furgoneta desaparecía y solo quedaba la línea (15-dic-2026).
  return (
    <Marker
      key={stale ? "driver-stale" : "driver-live"}
      identifier="driver"
      coordinate={toLatLng(shown)}
      // Pin redondo: el punto es su centro (Google ancla abajo por defecto).
      anchor={{ x: 0.5, y: 0.5 }}
      image={stale ? VAN_PIN_STALE : VAN_PIN}
      tracksViewChanges={false}
      zIndex={2}
    />
  );
});

/**
 * Recogida (punto morado) o entrega (negro con bandera amarilla). Imagen PNG,
 * por lo mismo que la furgoneta (ver DriverMarker).
 */
function TargetMarker({ target, targetKind }) {
  return (
    <Marker
      key={targetKind === "pickup" ? "target-pickup" : "target-dropoff"}
      identifier="target"
      coordinate={toLatLng(target)}
      anchor={{ x: 0.5, y: 0.5 }}
      image={targetKind === "pickup" ? PICKUP_PIN : DROPOFF_PIN}
      tracksViewChanges={false}
      zIndex={1}
    />
  );
}

export default function TrackingMap({
  driverLocation,
  target,
  height = 260,
  self = false,
  // "pickup" pinta el destino como recogida (morado); cualquier otra cosa, como
  // entrega (negro con bandera).
  targetKind = "dropoff",
  // Modo canvas 1h: solo el mapa (la hoja de encima pinta ETA y frescura por
  // su cuenta vía onInfo), sin borde ni radios.
  bare = false,
  onInfo,
}) {
  // Última ruta BUENA hacia el destino actual (null si aún no hay):
  // { coords: [[lat, lng]...], points: [{ lat, lng }...], minutes, km, seconds, meters }.
  const [route, setRoute] = useState(null);
  // Ya se preguntó al menos una vez por este destino: distingue «calculando»
  // de «no hay ruta, va la estimación en línea recta».
  const [routeTried, setRouteTried] = useState(false);
  /**
   * Cámara: la colocación inicial va en `initialRegion` (se aplica UNA vez al
   * montar) y los reencuadres posteriores por REF (`fitToCoordinates` /
   * `animateToRegion`). Nunca una región controlada por props: re-aplicaría
   * la cámara mientras el usuario pellizca.
   */
  const [initialFrame, setInitialFrame] = useState(null);
  const mapRef = useRef(null);
  const mapReadyRef = useRef(false);
  // Ancho real del mapa (para el cálculo del zoom); mientras no se mida, el
  // de la pantalla, que es su caso habitual.
  const [mapWidth, setMapWidth] = useState(Dimensions.get("window").width);

  // Mini-mapa de las ofertas (112 px, sin conductor): solo una foto del
  // punto de recogida. En Android, «modo ligero» de Google (una imagen, no un
  // mapa vivo: barato en una lista de tarjetas) y, en los dos sistemas, sin
  // gestos ni toques: la tarjeta tiene que seguir siendo pulsable y la lista
  // desplazable.
  const mini = !driverLocation && height < 200;

  // Lo último conocido, en refs: decidir si toca pedir ruta no debe rehacer
  // efectos ni cerrar sobre valores viejos.
  const driverRef = useRef(driverLocation);
  driverRef.current = driverLocation;
  const targetRef = useRef(target);
  targetRef.current = target;
  const routeRef = useRef(null);
  const fetchRef = useRef({ inFlight: false, lastAt: 0, reqId: 0 });
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const maybeFetchRoute = () => {
    const from = driverRef.current;
    const to = targetRef.current;
    if (!from?.lat || !to?.lat) return;
    const st = fetchRef.current;
    const now = Date.now();
    const sinceLast = now - st.lastAt;
    if (st.inFlight && sinceLast < ROUTE_DEAD_MS) return;
    const current = routeRef.current;
    let due;
    if (!current) {
      due = st.lastAt === 0 || sinceLast >= ROUTE_RETRY_MS;
    } else {
      const off = distanceToPolyline(from, current.points)?.distanceM ?? Infinity;
      due = sinceLast >= ROUTE_REFRESH_MS || (off > OFF_ROUTE_M && sinceLast >= ROUTE_MIN_GAP_MS);
    }
    if (!due) return;

    st.inFlight = true;
    st.lastAt = now;
    st.reqId += 1;
    const id = st.reqId;
    fetchRouteEta(from, to)
      .then(result => {
        // Respuesta para un destino anterior, o pantalla cerrada: se tira.
        if (!mountedRef.current || id !== st.reqId) return;
        st.inFlight = false;
        setRouteTried(true);
        // La recta de respaldo nunca sustituye a una ruta buena.
        if (result && !result.approximate && result.coords?.length > 1) {
          const next = { ...result, points: result.coords.map(([lat, lng]) => ({ lat, lng })) };
          routeRef.current = next;
          setRoute(next);
        }
      })
      .catch(() => {
        if (id === st.reqId) st.inFlight = false;
      });
  };

  // Destino nuevo (o el primero): la línea vieja lleva a otro sitio, fuera.
  const targetKey = target?.lat ? `${target.lat},${target.lng}` : "";
  useEffect(() => {
    const st = fetchRef.current;
    st.reqId += 1; // invalida la petición en vuelo hacia el destino anterior
    st.inFlight = false;
    st.lastAt = 0;
    routeRef.current = null;
    setRoute(null);
    setRouteTried(false);
    maybeFetchRoute();
  }, [targetKey]);

  // Cada posición nueva solo COMPRUEBA si toca pedir ruta; casi nunca toca.
  useEffect(() => {
    maybeFetchRoute();
  }, [driverLocation?.lat, driverLocation?.lng, driverLocation?.updatedAt]);

  // Reloj de la etiqueta de frescura, solo si hay conductor que vigilar (el
  // mini-mapa de las ofertas no tiene y no gasta temporizador).
  const hasDriver = !!driverLocation;
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!hasDriver) return;
    // El mismo tic reintenta la ruta: con el conductor parado no llegan
    // posiciones nuevas y un primer intento fallido no se repetiría.
    // (maybeFetchRoute solo lee refs, así que vale la de este render.)
    const timer = setInterval(() => {
      setTick(n => n + 1);
      maybeFetchRoute();
    }, FRESHNESS_TICK_MS);
    return () => clearInterval(timer);
  }, [hasDriver]);

  // `tick` no se usa dentro: está en las dependencias para recalcular la
  // antigüedad aunque no llegue posición nueva.
  const freshness = useMemo(
    // seenAt: la hora del fix corregida si el reloj del conductor va desfasado
    // (lib/orders.js, seenAtFor). En la pantalla del conductor no hace falta.
    () => (driverLocation ? locationFreshness(driverLocation.seenAt || driverLocation.updatedAt) : null),
    [hasDriver, driverLocation?.seenAt, driverLocation?.updatedAt, tick],
  );

  /**
   * Tiempo y distancia que QUEDAN. Con ruta buena, se proyecta la posición
   * sobre ella y se descuenta lo ya recorrido (en proporción a lo que dijo
   * el router): el texto baja con cada posición sin volver a preguntar. Sin
   * ruta tras haberlo intentado, la estimación en línea recta de siempre; y
   * antes del primer intento, nada («Calculando ruta…»).
   */
  const routeInfo = useMemo(() => {
    if (!driverLocation?.lat || !target?.lat) return null;
    if (route) {
      const proj = distanceToPolyline(driverLocation, route.points);
      const total = proj?.totalM || 0;
      const frac = proj && total > 0 ? Math.max(0, total - proj.alongM) / total : 1;
      const seconds = (Number.isFinite(route.seconds) ? route.seconds : route.minutes * 60) * frac;
      const meters = (Number.isFinite(route.meters) ? route.meters : route.km * 1000) * frac;
      return {
        minutes: Math.max(1, Math.round(seconds / 60)),
        km: Math.round(meters / 100) / 10,
        coords: route.coords,
      };
    }
    if (!routeTried) return null;
    return straightLineEta(driverLocation, target);
  }, [route, routeTried, driverLocation?.lat, driverLocation?.lng, target?.lat, target?.lng]);

  // ETA y frescura para la hoja de encima, en cada posición y cada tic (antes
  // solo al responder el router: con peticiones espaciadas se quedarían viejas).
  useEffect(() => {
    onInfo?.({ route: routeInfo, freshness });
  }, [routeInfo, freshness]);

  /**
   * Línea de la ruta. `eta.js` devuelve [lat, lng] (la web usa Leaflet);
   * react-native-maps las quiere como { latitude, longitude }. Sin ruta buena
   * todavía, una recta a trazos de la furgoneta al destino: ver solo el
   * vehículo suelto no dice nada, y una línea aproximada ya orienta. La ruta
   * buena no se recorta por detrás: la furgoneta se desliza con unos segundos
   * de retraso y un recorte al último fix la dejaría fuera de su línea.
   */
  // Recorte por detrás: la línea empieza donde estaba la furgoneta UNA
  // posición antes (ella se desliza entre esa y la última, así que la línea
  // siempre queda debajo de ella). Sin recorte, la línea arrancaba en el punto
  // donde se pidió la ruta y solo «saltaba» al pedir otra (cada 45 s, ~500 m
  // en ciudad): se veía un trazado que se actualizaba a tirones.
  const prevFixRef = useRef({ last: null, prev: null });
  if (driverLocation?.lat) {
    const fx = prevFixRef.current;
    if (!fx.last || fx.last.lat !== driverLocation.lat || fx.last.lng !== driverLocation.lng) {
      fx.prev = fx.last;
      fx.last = { lat: driverLocation.lat, lng: driverLocation.lng };
    }
  }
  const trimFrom = prevFixRef.current.prev;
  const routedCoords = useMemo(() => {
    if (!route) return null;
    const all = route.coords.map(([lat, lng]) => ({ latitude: lat, longitude: lng }));
    const proj = trimFrom ? distanceToPolyline(trimFrom, route.points) : null;
    // Fuera de la ruta (otra calle) no se recorta: se verá entera hasta que
    // llegue la nueva.
    if (!proj || proj.distanceM > OFF_ROUTE_M) return all;
    const a = route.points[proj.index];
    const b = route.points[proj.index + 1];
    const cut = lerpPoint(a, b, proj.t);
    return [toLatLng(cut), ...all.slice(proj.index + 1)];
  }, [route, trimFrom?.lat, trimFrom?.lng]);
  const straightCoords = useMemo(
    () =>
      !route && driverLocation?.lat && target?.lat
        ? [toLatLng(driverLocation), toLatLng(target)]
        : null,
    [route, driverLocation?.lat, driverLocation?.lng, target?.lat, target?.lng],
  );

  const center = driverLocation || target;

  /** Encuadre por ref: con los dos puntos, los abarca; con uno, zoom de calle. */
  const applyFrame = (animated = true) => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    if (driverLocation?.lat && target?.lat) {
      const near =
        Math.abs(driverLocation.lat - target.lat) < MIN_FIT_SPAN &&
        Math.abs(driverLocation.lng - target.lng) < MIN_FIT_SPAN;
      if (near) {
        const mid = { lat: (driverLocation.lat + target.lat) / 2, lng: (driverLocation.lng + target.lng) / 2 };
        map.animateToRegion(regionFor(mid, MAX_FIT_ZOOM, mapWidth, height), animated ? 600 : 0);
        return;
      }
      // El margen nunca más de un cuarto del alto: en un mapa bajo, 70 dp por
      // arriba y por abajo dejarían sin sitio para la ruta.
      const pad = Math.min(FIT_PAD, Math.floor(height / 4), Math.floor(mapWidth / 4));
      map.fitToCoordinates([toLatLng(driverLocation), toLatLng(target)], {
        edgePadding: { top: pad, right: pad, bottom: pad, left: pad },
        animated,
      });
      return;
    }
    const point = driverLocation || target;
    if (point?.lat) map.animateToRegion(regionFor(point, 15, mapWidth, height), animated ? 600 : 0);
  };

  // Colocación inicial (una sola vez); y si el segundo punto llega DESPUÉS de
  // montar (el GPS suele tardar más que el destino), un único reencuadre.
  const framedBoth = useRef(false);
  // Mapa nuevo (al pasar de mini a completo se monta otro): hasta su
  // onMapReady no se le puede mover la cámara, y el encuadre de los dos
  // puntos lo hará él al estar listo.
  useEffect(() => {
    mapReadyRef.current = false;
    framedBoth.current = false;
  }, [mini]);
  useEffect(() => {
    const both = !!(driverLocation?.lat && target?.lat);
    if (!initialFrame) {
      const point = driverLocation || target;
      if (!point?.lat) return;
      // Con los dos puntos, una región aproximada para montar; el encuadre
      // fino (fitToCoordinates) se hace en cuanto el mapa está listo.
      setInitialFrame(both ? regionForTwo(driverLocation, target) : regionFor(point, 15, mapWidth, height));
      return;
    }
    if (both && !framedBoth.current && mapReadyRef.current) {
      framedBoth.current = true;
      applyFrame(true);
    }
  }, [initialFrame, driverLocation?.lat, driverLocation?.lng, target?.lat, target?.lng]);

  const onMapReady = () => {
    mapReadyRef.current = true;
    if (driverLocation?.lat && target?.lat && !framedBoth.current) {
      framedBoth.current = true;
      applyFrame(false);
    }
  };

  if (!center?.lat) {
    return (
      <View style={[styles.placeholder, { height }]}>
        <Caption>Cuando el conductor empiece el servicio verás su posición aquí.</Caption>
      </View>
    );
  }

  return (
    <View style={{ gap: spacing.sm }}>
      <View
        style={[bare ? styles.mapBare : styles.map, { height }]}
        onLayout={e => {
          const w = e?.nativeEvent?.layout?.width;
          if (w) setMapWidth(w);
        }}
      >
        {/* Sin encuadre todavía no se pinta: montar el mapa sin coordenadas es
            justo lo que enseñaba el planisferio. */}
        {!initialFrame ? null : (
          <View style={{ flex: 1 }} pointerEvents={mini ? "none" : "auto"}>
            <MapView
              // El modo ligero solo se puede elegir al crear el mapa: si el
              // mapa deja de ser «mini» (llega el conductor), se monta de nuevo.
              key={mini ? "mini" : "full"}
              ref={mapRef}
              provider={PROVIDER}
              style={{ flex: 1 }}
              initialRegion={initialFrame}
              onMapReady={onMapReady}
              liteMode={mini && Platform.OS === "android"}
              // scrollEnabled EXPLÍCITO: en Android, react-native-maps pide al
              // ScrollView padre «no me interceptes los dedos» al tocar el
              // mapa solo si el arrastre está activo. Así, dentro del scroll
              // de la página se puede arrastrar y pellizcar el mapa (el mismo
              // arreglo que tenía el mapa anterior, bug real del 31/08/2026).
              scrollEnabled={!mini}
              zoomEnabled={!mini}
              rotateEnabled={false}
              pitchEnabled={false}
              toolbarEnabled={false}
              moveOnMarkerPress={false}
              showsMyLocationButton={false}
            >
              {/* Dos líneas distintas (cada una con su key) y no una que cambia
                  de estilo: así los trazos de la recta no se quedan pegados a
                  la ruta buena (bug real con el mapa anterior, 10/12/2026). */}
              {routedCoords ? (
                <Polyline
                  key="route-good"
                  coordinates={routedCoords}
                  strokeColor={colors.primary}
                  strokeWidth={6}
                  lineCap="round"
                  lineJoin="round"
                  zIndex={1}
                />
              ) : straightCoords ? (
                <Polyline
                  key="route-straight"
                  coordinates={straightCoords}
                  // Más clara y a trazos: se tiene que ver que es aproximada.
                  strokeColor={`${colors.primary}8C`}
                  strokeWidth={3}
                  lineDashPattern={[8, 8]}
                  zIndex={1}
                />
              ) : null}

              {target?.lat ? <TargetMarker target={target} targetKind={targetKind} /> : null}

              {driverLocation ? <DriverMarker position={driverLocation} stale={!freshness?.fresh} /> : null}
            </MapView>
          </View>
        )}

        {/* Centrar: el mapa se mueve y se hace zoom con los dedos, así que
            hace falta una forma de volver a lo importante. En el mini-mapa,
            que no se mueve, no hace falta. */}
        {!mini ? (
          <Pressable onPress={() => applyFrame(true)} style={styles.recenterButton} hitSlop={8}>
            <Ionicons name="locate" size={18} color={colors.primary} />
          </Pressable>
        ) : null}
      </View>

      {freshness && !bare ? (
        <View style={styles.freshness}>
          <View style={[styles.dot, { backgroundColor: freshness.fresh ? colors.success : colors.warning }]} />
          <Caption style={{ color: freshness.fresh ? colors.success : colors.warning }}>
            {/* `self`: quien mira es el propio conductor viendo SU posición. */}
            {freshness.fresh
              ? self
                ? "Tu posición en vivo"
                : "Posición del conductor en vivo"
              : self
                ? `Tu última posición ${freshness.label}`
                : `Última posición del conductor ${freshness.label}`}
          </Caption>
        </View>
      ) : null}

      {routeInfo && !bare ? (
        <Caption>
          {routeInfo.km} km por carretera · unos {routeInfo.minutes} min
        </Caption>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  recenterButton: {
    position: "absolute",
    right: 12,
    bottom: 12,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.card,
    alignItems: "center",
    justifyContent: "center",
    elevation: 3,
  },
  etaBadge: {
    position: "absolute",
    left: 12,
    top: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    backgroundColor: colors.card,
    borderRadius: radius.full,
    paddingHorizontal: 12,
    paddingVertical: 6,
    elevation: 3,
  },
  etaBadgeText: { fontSize: 12.5, fontFamily: "DMSans_700Bold", color: colors.foreground },
  map: { borderRadius: radius.lg, overflow: "hidden", borderWidth: 1, borderColor: colors.border },
  mapBare: { overflow: "hidden" },
  placeholder: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.secondary,
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.lg,
  },
  driverPin: {
    width: 36,
    height: 36,
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  driverPinText: { fontSize: 16 },
  targetPin: {
    width: 18,
    height: 18,
    borderRadius: radius.full,
    backgroundColor: colors.primary,
    borderWidth: 3,
    borderColor: "#fff",
  },
  dropoffPin: {
    width: 26,
    height: 26,
    borderRadius: radius.full,
    backgroundColor: colors.foreground,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#fff",
  },
  freshness: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: radius.full },
});
