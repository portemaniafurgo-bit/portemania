"use client";

import { useEffect } from "react";
import { CheckCircle } from "lucide-react";

// Esquema de la app (mobile/app.json → expo.scheme). La app abre Stripe con
// WebBrowser.openAuthSessionAsync esperando volver a esta dirección.
const APP_RETURN = "clicyvoy://stripe-connect";

/**
 * Vuelta desde Stripe a la APP del conductor (alta de cobros automáticos).
 *
 * Stripe solo devuelve a direcciones web, así que la app le pasa esta página
 * como destino y aquí se salta a la app con su enlace profundo. Si el móvil
 * no salta solo, queda el botón. Página pública: no muestra ningún dato.
 */
function appUrl() {
  const retry = new URLSearchParams(window.location.search).get("estado") === "reintentar";
  return retry ? `${APP_RETURN}?estado=reintentar` : APP_RETURN;
}

export default function StripeVuelta() {
  useEffect(() => {
    window.location.replace(appUrl());
  }, []);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-6">
      <div className="max-w-sm w-full text-center space-y-5">
        <div className="flex justify-center">
          <div className="w-16 h-16 rounded-full bg-emerald-100 flex items-center justify-center">
            <CheckCircle className="w-8 h-8 text-emerald-600" />
          </div>
        </div>
        <h1 className="text-xl font-display font-bold text-foreground">Ya puedes volver a ClicyVoy</h1>
        <p className="text-sm text-muted-foreground">
          Abre la app para ver si tus cobros automáticos ya están activos.
        </p>
        <button
          type="button"
          onClick={() => window.location.assign(appUrl())}
          className="inline-flex w-full items-center justify-center rounded-xl h-12 bg-primary text-primary-foreground font-semibold"
        >
          Volver a la app
        </button>
      </div>
    </div>
  );
}
