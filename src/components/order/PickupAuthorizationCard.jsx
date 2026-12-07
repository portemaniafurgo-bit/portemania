"use client";

import { useEffect, useRef, useState } from "react";
import { FileText, Loader2, ShieldAlert, Store, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/use-toast";
import { supabase } from "@/lib/entities";
import {
  PICKUP_AUTH_MAX,
  isPdfRef,
  resolveProofUrl,
  uploadPickupAuthorization,
} from "@/lib/deliveryProof";

/**
 * Compra en tienda (migración 0034): autorización para que el conductor
 * recoja la compra en nombre del cliente (ticket/justificante de compra o una
 * autorización firmada).
 *
 *  - mode="client": el dueño la sube, la ve y la quita mientras el pedido está
 *    abierto. Opcional: no bloquea nada.
 *  - mode="driver": el conductor ASIGNADO la ve en su trabajo activo. Los
 *    ficheros están en el bucket privado delivery-proofs y la RLS de Storage
 *    solo deja abrirlos al dueño, al conductor asignado y al staff.
 */
export default function PickupAuthorizationCard({ order, mode = "client", onChange }) {
  const refs = Array.isArray(order?.pickup_authorization) ? order.pickup_authorization : [];
  const [urls, setUrls] = useState({});
  const [busy, setBusy] = useState(false);
  const inputRef = useRef(null);
  const key = refs.join("|");

  // URLs temporales (signed) de cada referencia; se piden de nuevo solo si la
  // lista cambia.
  useEffect(() => {
    let active = true;
    const list = key ? key.split("|") : [];
    Promise.all(list.map(async (r) => [r, await resolveProofUrl(r)])).then((pairs) => {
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

  const save = async (next) => {
    const { data, error } = await supabase
      .from("transport_requests")
      .update({ pickup_authorization: next })
      .eq("id", order.id)
      .select("pickup_authorization")
      .maybeSingle();
    if (error) throw error;
    onChange?.({ pickup_authorization: data?.pickup_authorization ?? next });
  };

  const onFiles = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    if (!files.length) return;
    if (refs.length + files.length > PICKUP_AUTH_MAX) {
      toast({ title: `Como mucho ${PICKUP_AUTH_MAX} archivos`, variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      const added = [];
      for (const file of files) added.push(await uploadPickupAuthorization(order.id, file));
      await save([...refs, ...added]);
      toast({ title: "Autorización subida", description: "Tu conductor la verá en su servicio." });
    } catch (err) {
      toast({ title: "No se pudo subir", description: err?.message || "Inténtalo de nuevo.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ref) => {
    setBusy(true);
    try {
      await save(refs.filter((r) => r !== ref));
    } catch (err) {
      toast({ title: "No se pudo quitar", description: err?.message || "Inténtalo de nuevo.", variant: "destructive" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-card rounded-2xl border border-border p-5 space-y-3">
      <div className="flex items-center gap-2">
        <Store className="w-5 h-5 text-primary" />
        <h3 className="font-heading font-semibold text-foreground">Autorización de recogida</h3>
      </div>

      {mode === "client" ? (
        <>
          <p className="text-sm text-muted-foreground">
            Opcional. Si la tienda lo pide, sube el ticket o justificante de compra, o una
            autorización firmada, para que el conductor pueda recoger tu compra en tu nombre.
            Solo la verá el conductor asignado.
          </p>
          <div className="flex items-start gap-2 rounded-xl bg-amber-50 text-amber-900 p-3 text-sm">
            <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
            <span>No subas tu DNI ni documentos con datos sensibles.</span>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          El cliente ha subido esto para que recojas la compra en su nombre. Enséñalo en la tienda si te lo piden.
        </p>
      )}

      {refs.length > 0 && (
        <ul className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          {refs.map((ref, i) => {
            const url = urls[ref];
            return (
              <li key={ref} className="relative rounded-xl border border-border overflow-hidden">
                <a
                  href={url || undefined}
                  target="_blank"
                  rel="noreferrer"
                  className="block aspect-square bg-muted"
                  aria-label={`Abrir archivo ${i + 1}`}
                >
                  {!url ? (
                    <span className="flex h-full items-center justify-center text-xs text-muted-foreground">Cargando…</span>
                  ) : isPdfRef(ref) ? (
                    <span className="flex h-full flex-col items-center justify-center gap-1 text-xs text-muted-foreground">
                      <FileText className="w-8 h-8 text-primary" />
                      PDF · abrir
                    </span>
                  ) : (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={url} alt={`Autorización ${i + 1}`} className="w-full h-full object-cover" />
                  )}
                </a>
                {mode === "client" && open && (
                  <button
                    type="button"
                    onClick={() => remove(ref)}
                    disabled={busy}
                    className="absolute top-1 right-1 rounded-full bg-background/90 p-1.5 text-destructive shadow"
                    aria-label="Quitar este archivo"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {mode === "client" && open && refs.length < PICKUP_AUTH_MAX && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            multiple
            className="hidden"
            onChange={onFiles}
          />
          <Button
            type="button"
            variant="outline"
            className="w-full rounded-xl"
            disabled={busy}
            onClick={() => inputRef.current?.click()}
          >
            {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}
            {refs.length ? "Añadir otro archivo" : "Subir autorización (foto o PDF)"}
          </Button>
        </>
      )}
    </div>
  );
}
