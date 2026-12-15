import { useEffect, useState } from "react";
import { Image, Linking, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { supabase } from "../lib/supabase";
import { pickPhotos, takePhoto } from "../lib/photos";
import {
  PICKUP_AUTH_MAX,
  isPdfRef,
  resolveProofUrl,
  uploadPickupAuthorization,
} from "../lib/deliveryProof";
import { useDialog } from "./Dialog";
import { Button, Caption, Card, Title } from "./ui";
import { colors, radius, spacing } from "../theme";

/**
 * Compra en tienda (migración 0034): autorización para que el conductor
 * recoja la compra en nombre del cliente (foto del ticket/justificante de
 * compra o de una autorización firmada).
 *
 *  - mode="client": el dueño la sube (cámara o galería), la ve y la quita
 *    mientras el pedido está abierto. Opcional: no bloquea nada.
 *  - mode="driver": el conductor ASIGNADO la ve en su trabajo activo. Los
 *    ficheros están en el bucket privado delivery-proofs: la RLS de Storage
 *    solo deja abrirlos al dueño, al conductor asignado y al staff.
 *
 * Un PDF (solo se puede subir desde la web) se abre fuera de la app.
 */
export default function PickupAuthorization({ order, mode = "client", onChange }) {
  const dialog = useDialog();
  const refs = Array.isArray(order?.pickup_authorization) ? order.pickup_authorization : [];
  const key = refs.join("|");
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(null);

  useEffect(() => {
    let active = true;
    const list = key ? key.split("|") : [];
    Promise.all(list.map(async r => [r, await resolveProofUrl(r)])).then(pairs => {
      if (active) setUrls(Object.fromEntries(pairs));
    });
    return () => {
      active = false;
    };
  }, [key]);

  if (order?.service_type !== "porte_tienda") return null;
  const open = !["delivered", "cancelled"].includes(order.status);
  if (mode === "driver" && refs.length === 0) return null;
  if (mode === "client" && !open && refs.length === 0) return null;

  const save = async next => {
    const { data, error } = await supabase
      .from("transport_requests")
      .update({ pickup_authorization: next })
      .eq("id", order.id)
      .select("pickup_authorization")
      .maybeSingle();
    if (error) throw error;
    // 0 filas (sesión caducada, pedido que ya no es mío) no da error: antes se
    // enseñaba como guardado sin estarlo.
    if (!data) throw new Error("No se ha podido guardar. Vuelve a abrir el pedido e inténtalo de nuevo.");
    onChange?.({ pickup_authorization: data.pickup_authorization ?? next });
  };

  const add = async source => {
    const uris = source === "camera" ? await takePhoto() : await pickPhotos(PICKUP_AUTH_MAX - refs.length);
    if (!uris.length) return;
    setBusy(true);
    try {
      const added = [];
      for (const uri of uris.slice(0, PICKUP_AUTH_MAX - refs.length)) {
        added.push(await uploadPickupAuthorization(order.id, uri));
      }
      await save([...refs, ...added]);
    } catch (err) {
      dialog.show({ title: "No se pudo subir", message: err?.message || "Inténtalo de nuevo." });
    } finally {
      setBusy(false);
    }
  };

  const remove = ref => {
    dialog.show({
      title: "¿Quitar este archivo?",
      message: "El conductor dejará de verlo.",
      actions: [
        {
          text: "Quitar",
          style: "destructive",
          onPress: async () => {
            setBusy(true);
            try {
              await save(refs.filter(r => r !== ref));
            } catch (err) {
              dialog.show({ title: "No se pudo quitar", message: err?.message || "Inténtalo de nuevo." });
            } finally {
              setBusy(false);
            }
          },
        },
        { text: "Volver", style: "cancel" },
      ],
    });
  };

  const openRef = ref => {
    const url = urls[ref];
    if (!url) return;
    if (isPdfRef(ref)) Linking.openURL(url).catch(() => {});
    else setZoom(url);
  };

  return (
    <Card>
      <View style={styles.head}>
        <Ionicons name="storefront-outline" size={18} color={colors.primary} />
        <Title style={{ flex: 1 }}>Autorización de recogida</Title>
      </View>

      {mode === "client" ? (
        <>
          <Caption>
            Opcional. Si la tienda lo pide, sube una foto del ticket o justificante de compra, o de una
            autorización firmada, para que el conductor recoja tu compra en tu nombre. Solo la verá el
            conductor asignado.
          </Caption>
          <View style={styles.warning}>
            <Ionicons name="alert-circle-outline" size={16} color={colors.warning} />
            <Text style={styles.warningText}>No subas tu DNI ni documentos con datos sensibles.</Text>
          </View>
        </>
      ) : (
        <Caption>
          El cliente ha subido esto para que recojas la compra en su nombre. Enséñalo en la tienda si te lo
          piden.
        </Caption>
      )}

      {refs.length > 0 ? (
        <View style={styles.grid}>
          {refs.map((ref, i) => (
            <View key={ref} style={styles.tile}>
              <Pressable onPress={() => openRef(ref)} style={styles.tilePress}>
                {!urls[ref] ? (
                  <Caption>Cargando…</Caption>
                ) : isPdfRef(ref) ? (
                  <View style={styles.pdf}>
                    <Ionicons name="document-text-outline" size={28} color={colors.primary} />
                    <Caption>PDF · abrir</Caption>
                  </View>
                ) : (
                  <Image source={{ uri: urls[ref] }} style={styles.thumb} resizeMode="cover" />
                )}
              </Pressable>
              {mode === "client" && open ? (
                <Pressable
                  onPress={() => remove(ref)}
                  disabled={busy}
                  style={styles.remove}
                  accessibilityLabel={`Quitar el archivo ${i + 1}`}
                >
                  <Ionicons name="trash-outline" size={16} color={colors.destructive} />
                </Pressable>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}

      {mode === "client" && open && refs.length < PICKUP_AUTH_MAX ? (
        <View style={styles.actions}>
          <Button
            title="Hacer foto"
            icon="camera-outline"
            variant="plain"
            onPress={() => add("camera")}
            loading={busy}
            style={{ flex: 1 }}
          />
          <Button
            title="Galería"
            icon="images-outline"
            variant="plain"
            onPress={() => add("gallery")}
            disabled={busy}
            style={{ flex: 1 }}
          />
        </View>
      ) : null}

      <Modal visible={!!zoom} transparent animationType="fade" onRequestClose={() => setZoom(null)}>
        <Pressable style={styles.zoomBackdrop} onPress={() => setZoom(null)}>
          <Image source={{ uri: zoom }} style={styles.zoomImage} resizeMode="contain" />
          <View style={styles.zoomClose}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </View>
        </Pressable>
      </Modal>
    </Card>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  warning: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    backgroundColor: colors.warningBg,
    borderRadius: radius.md,
    padding: spacing.sm,
  },
  warningText: { flex: 1, fontSize: 13, fontFamily: "DMSans_500Medium", color: colors.foreground },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  tile: { width: 96, height: 96 },
  tilePress: {
    flex: 1,
    borderRadius: radius.md,
    overflow: "hidden",
    backgroundColor: colors.secondary,
    alignItems: "center",
    justifyContent: "center",
  },
  thumb: { width: "100%", height: "100%" },
  pdf: { alignItems: "center", gap: 2 },
  remove: {
    position: "absolute",
    top: 4,
    right: 4,
    backgroundColor: colors.card,
    borderRadius: radius.full,
    padding: 5,
  },
  actions: { flexDirection: "row", gap: spacing.sm },
  zoomBackdrop: { flex: 1, backgroundColor: "#000000E6", alignItems: "center", justifyContent: "center" },
  zoomImage: { width: "100%", height: "80%" },
  zoomClose: { position: "absolute", top: 40, right: 24 },
});
