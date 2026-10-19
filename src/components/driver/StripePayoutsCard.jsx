"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Banknote, CheckCircle, Clock, ExternalLink, Loader2 } from "lucide-react";
import { fetchStripeStatus, startStripeOnboarding } from "@/lib/driverPayouts";

/**
 * Tarjeta «Cobros automáticos» del conductor (Stripe Connect).
 *
 *  · Sin cuenta → botón para conectar su cuenta bancaria en Stripe.
 *  · Datos enviados pero Stripe aún no deja pagarle → «revisando tus datos».
 *  · Activa → los servicios con tarjeta se le pagan solos al entregar, y un
 *    botón abre su panel de Stripe (pagos recibidos, IBAN).
 *
 * Stripe devuelve al conductor a esta misma página; al cargarla se consulta
 * el estado, así que no hace falta nada más para «volver».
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
      if (err.message !== "Stripe no está configurado") setError(err.message);
    }
  }, []);

  useEffect(() => {
    (async () => {
      await load();
      // ?stripe=reintentar → el enlace de Stripe caducó: se ofrece de nuevo.
      setExpired(new URLSearchParams(window.location.search).get("stripe") === "reintentar");
    })();
  }, [load]);

  const connect = async () => {
    setBusy(true);
    setError("");
    try {
      const here = `${window.location.origin}${window.location.pathname}`;
      const url = await startStripeOnboarding({
        returnUrl: `${here}?stripe=vuelta`,
        refreshUrl: `${here}?stripe=reintentar`,
      });
      window.location.href = url;
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const openDashboard = async () => {
    setBusy(true);
    setError("");
    try {
      const data = await fetchStripeStatus({ dashboard: true });
      if (!data?.dashboard_url) throw new Error("Stripe no dejó abrir tu panel ahora. Inténtalo en un rato.");
      window.open(data.dashboard_url, "_blank", "noopener");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl border border-border p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Banknote className="w-5 h-5 text-primary" />
        <h3 className="font-heading font-semibold text-foreground">Cobros automáticos</h3>
      </div>

      {status === null ? (
        <p className="text-sm text-muted-foreground flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin" /> Comprobando tu cuenta…
        </p>
      ) : status.payouts_enabled ? (
        <>
          <p className="text-sm text-emerald-700 flex items-center gap-2 font-medium">
            <CheckCircle className="w-4 h-4" /> Cobros automáticos activos
          </p>
          <p className="text-sm text-muted-foreground">
            Cuando entregues un servicio pagado con tarjeta, tu parte y las propinas te llegan solas a tu cuenta.
          </p>
          <Button variant="outline" className="rounded-xl gap-2" onClick={openDashboard} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <ExternalLink className="w-4 h-4" />}
            Ver mis pagos en Stripe
          </Button>
        </>
      ) : status.details_submitted ? (
        <>
          <p className="text-sm text-amber-700 flex items-center gap-2 font-medium">
            <Clock className="w-4 h-4" /> Stripe está revisando tus datos
          </p>
          <p className="text-sm text-muted-foreground">
            Suele tardar poco. Mientras tanto, te pagamos como siempre. Si Stripe te pide algo más, complétalo aquí.
          </p>
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" className="rounded-xl" onClick={load} disabled={busy}>
              Comprobar de nuevo
            </Button>
            <Button variant="ghost" className="rounded-xl" onClick={connect} disabled={busy}>
              Completar mis datos
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {expired
              ? "El enlace de Stripe caducó. Pulsa otra vez para seguir donde lo dejaste."
              : "Conecta tu cuenta bancaria y cobra tus servicios con tarjeta automáticamente al entregarlos. Lo gestiona Stripe: ClicyVoy no ve tus datos bancarios."}
          </p>
          <Button className="rounded-xl gap-2" onClick={connect} disabled={busy}>
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Banknote className="w-4 h-4" />}
            Conectar mi cuenta bancaria con Stripe
          </Button>
        </>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
