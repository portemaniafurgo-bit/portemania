"use client";

import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/entities";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Save, Smartphone, FileText } from "lucide-react";

/**
 * Ajustes de negocio que NO van en el código (Configuración del admin):
 *  · Bizum (0036): número al que paga el cliente y desde cuándo el Bizum se
 *    paga a ClicyVoy y no al conductor. Sin fecha = regla antigua.
 *  · Titular (0038): nombre, NIF y dirección que salen en el recibo y en el
 *    correo de «entregado». Vacío = no salen.
 * Cada bloque guarda SU clave de app_settings (la RLS deja escribir solo al
 * admin). Si la migración no está aplicada, la clave no existe y se avisa.
 */
const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Card({ icon: Icon, title, hint, children }) {
  return (
    <div className="bg-card rounded-2xl border border-border p-5 space-y-4">
      <div>
        <h2 className="font-heading font-semibold text-foreground flex items-center gap-2">
          <Icon className="w-4 h-4 text-primary" /> {title}
        </h2>
        {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

function Message({ message }) {
  if (!message) return null;
  return (
    <div
      className={`p-3 rounded-xl text-sm ${
        message.ok ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-destructive/10 text-destructive"
      }`}
    >
      {message.text}
    </div>
  );
}

async function readSetting(key) {
  const { data, error } = await supabase.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw error;
  return data; // null = la migración aún no está aplicada
}

async function saveSetting(key, patch) {
  const current = await readSetting(key);
  if (!current) throw new Error("Este ajuste aún no existe: falta aplicar su migración en la base de datos.");
  const stored = current.value && typeof current.value === "object" ? current.value : {};
  const { error } = await supabase.from("app_settings").update({ value: { ...stored, ...patch } }).eq("key", key);
  if (error) throw error;
}

export default function BusinessSettings() {
  const queryClient = useQueryClient();
  const [bizum, setBizum] = useState(null);
  const [issuer, setIssuer] = useState(null);
  const [missing, setMissing] = useState({ bizum: false, issuer: false });
  const [busy, setBusy] = useState(null);
  const [msg, setMsg] = useState({});

  useEffect(() => {
    let alive = true;
    Promise.all([readSetting("bizum").catch(() => null), readSetting("issuer").catch(() => null)]).then(([b, i]) => {
      if (!alive) return;
      setMissing({ bizum: !b, issuer: !i });
      const bv = b?.value || {};
      setBizum({ phone: bv.phone || "", since: toLocalInput(bv.bizum_to_platform_since) });
      const iv = i?.value || {};
      setIssuer({ name: iv.name || "", tax_id: iv.tax_id || "", address: iv.address || "" });
    });
    return () => {
      alive = false;
    };
  }, []);

  const saveBizum = async () => {
    setBusy("bizum");
    setMsg((m) => ({ ...m, bizum: null }));
    try {
      const since = bizum.since ? new Date(bizum.since) : null;
      if (since && Number.isNaN(since.getTime())) throw new Error("Revisa la fecha de activación.");
      await saveSetting("bizum", {
        phone: bizum.phone.trim(),
        bizum_to_platform_since: since ? since.toISOString() : null,
      });
      queryClient.invalidateQueries({ queryKey: ["bizum-settings"] });
      setMsg((m) => ({ ...m, bizum: { ok: true, text: "Bizum guardado." } }));
    } catch (err) {
      setMsg((m) => ({ ...m, bizum: { ok: false, text: err.message || "Error al guardar" } }));
    } finally {
      setBusy(null);
    }
  };

  const saveIssuer = async () => {
    setBusy("issuer");
    setMsg((m) => ({ ...m, issuer: null }));
    try {
      await saveSetting("issuer", {
        name: issuer.name.trim(),
        tax_id: issuer.tax_id.replace(/\s+/g, "").toUpperCase(),
        address: issuer.address.trim(),
      });
      setMsg((m) => ({ ...m, issuer: { ok: true, text: "Datos del titular guardados." } }));
    } catch (err) {
      setMsg((m) => ({ ...m, issuer: { ok: false, text: err.message || "Error al guardar" } }));
    } finally {
      setBusy(null);
    }
  };

  if (!bizum || !issuer) {
    return (
      <div className="flex justify-center py-6">
        <Loader2 className="w-5 h-5 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <>
      <Card
        icon={Smartphone}
        title="Bizum"
        hint="Número al que el cliente paga el Bizum. Con fecha de activación, los pedidos creados desde esa fecha se pagan a ClicyVoy y cuentan como tarjeta en la liquidación (ClicyVoy paga al conductor su parte). Sin fecha, el Bizum sigue yendo al conductor."
      >
        {missing.bizum && (
          <p className="text-xs text-amber-700">Falta aplicar la migración del Bizum: aún no se puede guardar.</p>
        )}
        <div className="space-y-1">
          <Label className="text-xs">Número de Bizum de ClicyVoy</Label>
          <Input
            value={bizum.phone}
            onChange={(e) => setBizum((b) => ({ ...b, phone: e.target.value }))}
            className="rounded-xl"
            inputMode="tel"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Bizum a ClicyVoy desde (vacío = al conductor, como hasta ahora)</Label>
          <div className="flex gap-2">
            <Input
              type="datetime-local"
              value={bizum.since}
              onChange={(e) => setBizum((b) => ({ ...b, since: e.target.value }))}
              className="rounded-xl"
            />
            <Button variant="outline" className="rounded-xl" onClick={() => setBizum((b) => ({ ...b, since: toLocalInput(new Date().toISOString()) }))}>
              Ahora
            </Button>
            <Button variant="outline" className="rounded-xl" onClick={() => setBizum((b) => ({ ...b, since: "" }))}>
              Quitar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Actívalo cuando la actualización de la app esté en los móviles: las versiones antiguas siguen diciendo
            «Bizum al conductor».
          </p>
        </div>
        <Message message={msg.bizum} />
        <Button className="w-full rounded-xl gap-2" onClick={saveBizum} disabled={busy === "bizum" || missing.bizum}>
          {busy === "bizum" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Guardar Bizum
        </Button>
      </Card>

      <Card
        icon={FileText}
        title="Datos del titular"
        hint="Salen en el recibo de la app, en el recibo por correo y en el correo de «entregado». Vacío, no salen. Las facturas las sigue emitiendo cada conductor."
      >
        {missing.issuer && (
          <p className="text-xs text-amber-700">Falta aplicar la migración de los datos del titular: aún no se puede guardar.</p>
        )}
        <div className="space-y-1">
          <Label className="text-xs">Nombre o razón social</Label>
          <Input value={issuer.name} onChange={(e) => setIssuer((v) => ({ ...v, name: e.target.value }))} className="rounded-xl" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">NIF</Label>
          <Input value={issuer.tax_id} onChange={(e) => setIssuer((v) => ({ ...v, tax_id: e.target.value }))} className="rounded-xl" />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Dirección fiscal</Label>
          <Input value={issuer.address} onChange={(e) => setIssuer((v) => ({ ...v, address: e.target.value }))} className="rounded-xl" />
        </div>
        <Message message={msg.issuer} />
        <Button className="w-full rounded-xl gap-2" onClick={saveIssuer} disabled={busy === "issuer" || missing.issuer}>
          {busy === "issuer" ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          Guardar datos del titular
        </Button>
      </Card>
    </>
  );
}
