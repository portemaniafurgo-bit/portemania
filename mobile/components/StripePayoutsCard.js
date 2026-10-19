import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { fetchStripeStatus, openStripeDashboard, runStripeOnboarding } from "../lib/driverPayouts";
import { Body, Button, Caption, Card, ErrorText, Title } from "./ui";
import { colors, spacing } from "../theme";

/**
 * Tarjeta «Cobros automáticos» del conductor (Stripe Connect), igual que la
 * web (src/components/driver/StripePayoutsCard.jsx):
 *  · sin cuenta → conectar la cuenta bancaria en Stripe;
 *  · datos enviados pero sin activar → «Stripe está revisando tus datos»;
 *  · activa → cobros automáticos activos + abrir su panel de Stripe.
 */
export default function StripePayoutsCard() {
  const [status, setStatus] = useState(null); // null = cargando
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await fetchStripeStatus());
    } catch (err) {
      setStatus({ connected: false, payouts_enabled: false, details_submitted: false });
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const { expired: linkExpired } = await runStripeOnboarding();
      setExpired(linkExpired);
      // Al volver de Stripe (o al cerrar el navegador), se mira cómo quedó.
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const dashboard = async () => {
    setBusy(true);
    setError("");
    try {
      await openStripeDashboard();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card style={{ gap: spacing.md }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
        <Ionicons name="card-outline" size={20} color={colors.primary} />
        <Title>Cobros automáticos</Title>
      </View>

      {status === null ? (
        <ActivityIndicator color={colors.primary} />
      ) : status.payouts_enabled ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <Ionicons name="checkmark-circle" size={18} color={colors.success} />
            <Body style={{ color: colors.success, fontFamily: "DMSans_700Bold" }}>Cobros automáticos activos</Body>
          </View>
          <Caption>
            Cuando entregues un servicio pagado con tarjeta, tu parte y las propinas te llegan solas a tu cuenta.
          </Caption>
          <Button title="Ver mis pagos en Stripe" icon="open-outline" variant="plain" onPress={dashboard} loading={busy} />
        </>
      ) : status.details_submitted ? (
        <>
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.sm }}>
            <Ionicons name="time-outline" size={18} color={colors.warning} />
            <Body style={{ fontFamily: "DMSans_700Bold" }}>Stripe está revisando tus datos</Body>
          </View>
          <Caption>Suele tardar poco. Mientras tanto, te pagamos como siempre.</Caption>
          <Button title="Comprobar de nuevo" variant="plain" onPress={load} disabled={busy} />
          <Button title="Completar mis datos" variant="plain" onPress={connect} loading={busy} />
        </>
      ) : (
        <>
          <Caption>
            {expired
              ? "El enlace de Stripe caducó. Pulsa otra vez para seguir donde lo dejaste."
              : "Conecta tu cuenta bancaria y cobra tus servicios con tarjeta automáticamente al entregarlos. Lo gestiona Stripe: ClicyVoy no ve tus datos bancarios."}
          </Caption>
          <Button title="Conectar mi cuenta bancaria con Stripe" icon="card-outline" onPress={connect} loading={busy} />
        </>
      )}

      {error ? <ErrorText>{error}</ErrorText> : null}
    </Card>
  );
}
