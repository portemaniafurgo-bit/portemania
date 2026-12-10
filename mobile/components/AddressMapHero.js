import { useEffect, useRef, useState } from "react";
import { Dimensions, Platform, StyleSheet, View } from "react-native";
import MapView, { Marker, PROVIDER_GOOGLE } from "react-native-maps";
import { Ionicons } from "@expo/vector-icons";
import { regionFor } from "../lib/mapRegion";
import { colors, radius } from "../theme";

/**
 * Mapa de fondo del paso de direcciones (canvas 1c: «Direcciones sobre el
 * mapa, hoja arrastrable»). Muestra Albacete y, en cuanto existen, los pines
 * de recogida (morado) y entrega (negro). Es contexto visual: la edición
 * ocurre en la hoja que va por encima.
 *
 * Google Maps en Android (react-native-maps, clave en app.config.js); en
 * iPhone, el mapa de Apple, que no necesita clave.
 *
 * `vans` (opcional): furgonetas de conductores disponibles en posición
 * APROXIMADA (ya difuminada por el servidor, public_available_drivers, 0037),
 * para el inicio del pedido. Sin datos de nadie: solo puntos.
 */
const PROVIDER = Platform.OS === "android" ? PROVIDER_GOOGLE : undefined;

const ALBACETE = { lat: 38.9943, lng: -1.8585 };

// Los zooms de antes: 14 con dirección, 12,5 sin ella. El mapa va a todo el
// ancho de la pantalla, con la altura que le pasen.
const regionOf = (focus, hasAddress, height) =>
  regionFor(focus, hasAddress ? 14 : 12.5, Dimensions.get("window").width, height);

/**
 * Pin hecho con vistas. En Android Google lo pinta como una foto: se siguen
 * sus cambios un momento al montar (para que cargue el icono) y luego se
 * congela, que es más barato.
 */
function HeroMarker({ coordinate, children }) {
  const [tracking, setTracking] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setTracking(false), 600);
    return () => clearTimeout(timer);
  }, []);
  return (
    <Marker coordinate={coordinate} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={tracking}>
      {children}
    </Marker>
  );
}

export default function AddressMapHero({ origin, destination, height = 210, vans = [] }) {
  const focus = origin || destination || ALBACETE;
  const hasAddress = !!(origin || destination);
  const mapRef = useRef(null);
  const [initialRegion] = useState(() => regionOf(focus, hasAddress, height));

  // La cámara sigue a la dirección (como hacía el mapa anterior): al elegir la
  // recogida o la entrega, el mapa se va a ella. Por ref, nunca con una región
  // controlada, que pelearía con los dedos.
  const focusKey = `${focus.lat},${focus.lng},${hasAddress}`;
  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    mapRef.current?.animateToRegion(regionOf(focus, hasAddress, height), 500);
  }, [focusKey]);

  return (
    <View style={[styles.wrap, { height }]}>
      {/* scrollEnabled explícito: con él, en Android el mapa pide al scroll
          padre que no le robe los dedos (ver TrackingMap). */}
      <MapView
        ref={mapRef}
        provider={PROVIDER}
        style={{ flex: 1 }}
        initialRegion={initialRegion}
        scrollEnabled
        zoomEnabled
        rotateEnabled={false}
        pitchEnabled={false}
        toolbarEnabled={false}
        moveOnMarkerPress={false}
        showsMyLocationButton={false}
      >
        {(vans || []).map((van, i) => (
          <HeroMarker key={`van-${i}`} coordinate={{ latitude: van.lat, longitude: van.lng }}>
            <View style={[styles.van]}>
              <Ionicons name="car" size={13} color={colors.primary} />
            </View>
          </HeroMarker>
        ))}
        {origin ? (
          <HeroMarker key="hero-origin" coordinate={{ latitude: origin.lat, longitude: origin.lng }}>
            <View style={[styles.pin, { backgroundColor: colors.primary }]}>
              <Ionicons name="arrow-up" size={13} color="#FFFFFF" />
            </View>
          </HeroMarker>
        ) : null}
        {destination ? (
          <HeroMarker key="hero-destination" coordinate={{ latitude: destination.lat, longitude: destination.lng }}>
            <View style={[styles.pin, { backgroundColor: colors.foreground }]}>
              <Ionicons name="flag" size={12} color="#FFFFFF" />
            </View>
          </HeroMarker>
        ) : null}
      </MapView>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { overflow: "hidden" },
  van: {
    width: 26,
    height: 26,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 2,
    borderColor: colors.primary,
  },
  pin: {
    width: 28,
    height: 28,
    borderRadius: radius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "#FFFFFF",
  },
});
