import { useEffect, useRef, useState } from "react";
import { Dimensions, Modal, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import MapView, { PROVIDER_GOOGLE } from "react-native-maps";
import { Ionicons } from "@expo/vector-icons";
import { addressFromCoords } from "../lib/addresses";
import { regionFor } from "../lib/mapRegion";
import { Button, Caption, Title } from "./ui";
import { colors, radius, spacing } from "../theme";

/**
 * "Ajustar en el mapa": el pin queda FIJO en el centro y lo que se arrastra es
 * el mapa — el patrón de Uber/Glovo, más fino que arrastrar un marcador con el
 * dedo gordo. Al confirmar, el centro se convierte en dirección con el mismo
 * geocodificador inverso del resto de la app.
 *
 * Mapa de Google en Android (react-native-maps, clave en app.config.js) y el
 * de Apple en iPhone, que no tiene clave de Google.
 */
const PROVIDER = Platform.OS === "android" ? PROVIDER_GOOGLE : undefined;

const ALBACETE = { lat: 38.9943, lng: -1.8585 };

// Zoom inicial, el de antes: 17 (portal) con punto de partida, 13 (ciudad) sin él.
const ZOOM_POINT = 17;
const ZOOM_CITY = 13;

export default function MapPicker({ visible, initial, zone = "albacete", onConfirm, onClose }) {
  const start = initial?.lng ? { lat: initial.lat, lng: initial.lng } : ALBACETE;
  // Centro actual del mapa, como { lat, lng }; se actualiza al soltar el mapa.
  const center = useRef(start);
  const [resolving, setResolving] = useState(false);
  const [hint, setHint] = useState("");
  // El componente sigue montado entre aperturas: al abrir, el mapa vuelve a
  // empezar en la dirección elegida (o en el centro), no donde se quedó.
  if (visible && !center.opened) {
    center.current = start;
    center.opened = true;
  } else if (!visible) {
    center.opened = false;
  }
  useEffect(() => {
    if (visible) setHint("");
  }, [visible]);
  // iPhone: la ventana a pantalla completa empieza bajo la muesca y acaba bajo
  // la barra de inicio; sin esto el título quedaba tapado. En Android, igual
  // que antes (sin relleno extra).
  const insets = useSafeAreaInsets();
  const iosSafe =
    Platform.OS === "ios" ? { paddingTop: insets.top, paddingBottom: insets.bottom } : null;

  const confirm = async () => {
    setResolving(true);
    setHint("");
    try {
      const { lat, lng } = center.current;
      const address = await addressFromCoords({ lat, lng }, { zone });
      if (!address) {
        setHint("No hay dirección reconocible en ese punto. Acércalo a un portal.");
        return;
      }
      onConfirm(address);
    } finally {
      setResolving(false);
    }
  };

  // El mapa ocupa casi toda la pantalla: con su tamaño aproximado basta.
  const { width, height } = Dimensions.get("window");
  // initialRegion solo cuenta al montar el mapa (cada vez que se abre).
  const initialRegion = regionFor(center.current, initial?.lng ? ZOOM_POINT : ZOOM_CITY, width, height * 0.7);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={[styles.container, iosSafe]}>
        <View style={styles.header}>
          <Title>Coloca el punto exacto</Title>
          <Caption>Mueve el mapa hasta dejar el pin sobre el portal.</Caption>
        </View>

        <View style={{ flex: 1 }}>
          <MapView
            provider={PROVIDER}
            style={{ flex: 1 }}
            // Solo al montar; después la cámara es del usuario.
            initialRegion={initialRegion}
            rotateEnabled={false}
            pitchEnabled={false}
            toolbarEnabled={false}
            showsMyLocationButton={false}
            onRegionChangeComplete={region => {
              if (Number.isFinite(region?.latitude) && Number.isFinite(region?.longitude)) {
                center.current = { lat: region.latitude, lng: region.longitude };
              }
            }}
          />
          {/* El pin vive FUERA del mapa, clavado en el centro de la pantalla. */}
          <View pointerEvents="none" style={styles.pinWrap}>
            <Ionicons name="location" size={46} color={colors.primary} style={styles.pin} />
          </View>
        </View>

        <View style={styles.footer}>
          {hint ? <Caption style={{ color: colors.warning }}>{hint}</Caption> : null}
          <Button title="Usar este punto" onPress={confirm} loading={resolving} />
          <Button title="Cancelar" variant="plain" onPress={onClose} disabled={resolving} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  header: { padding: spacing.lg, gap: spacing.xs },
  footer: { padding: spacing.lg, gap: spacing.sm },
  pinWrap: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  // El emoji apunta con la punta abajo: se sube media altura para que la punta
  // caiga en el centro real del mapa.
  pin: { marginBottom: 46 },
});
