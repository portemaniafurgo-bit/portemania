"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { adminFetchProgramRow, adminSaveProgram } from "@/lib/partners";
import { ErrorBox, LoadingBox, Section } from "@/components/partners/ui";

/**
 * Campos de app_settings.partner_program. Rangos = los que acepta la base de
 * datos (partner_program_settings ignora lo que quede fuera). `int`: se lee
 * como número entero (un decimal rompería el cálculo de fechas). `fallback`:
 * el valor que usa la base de datos cuando la clave falta en la fila.
 */
const NUMBER_FIELDS = [
  { key: "first_pct", label: "Primer servicio de cada cliente (%)", min: 0, max: 50, step: "0.5", int: false, fallback: 5 },
  { key: "repeat_pct", label: "Servicios siguientes (%)", min: 0, max: 50, step: "0.5", int: false, fallback: 2 },
  { key: "hold_days", label: "Días de espera antes de poder cobrar", min: 0, max: 365, step: "1", int: true, fallback: 15 },
  { key: "min_payout", label: "Cobro mínimo (€)", min: 0, max: 100000, step: "1", int: false, fallback: 20 },
  { key: "payout_interval_days", label: "Días entre solicitudes de cobro", min: 0, max: 365, step: "1", int: true, fallback: 30 },
  { key: "claim_window_days", label: "Días para usar el enlace tras crear la cuenta", min: 0, max: 3650, step: "1", int: true, fallback: 30 },
  { key: "max_price_quote_ratio", label: "Retener si el precio supera el presupuesto (veces)", min: 1, max: 100, step: "0.5", int: false, fallback: 2 },
];

// hold_same_driver se llamaba hold_same_driver_cash: se lee cualquiera de los
// dos y se guarda solo el nombre nuevo.
const BOOL_FIELDS = [
  { key: "enabled", label: "Programa activo", hint: "Apagado: no se captan clientes nuevos y las comisiones de nuevos servicios quedan retenidas para tu revisión. Lo ya disponible se puede cobrar.", fallback: false },
  { key: "hold_same_driver", legacy: "hold_same_driver_cash", label: "Retener si el conductor es el propio comercial", hint: "La comisión queda retenida hasta que la liberes tú.", fallback: true },
];

function readBool(current, f) {
  const v = current[f.key] ?? (f.legacy ? current[f.legacy] : undefined);
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  return f.fallback;
}

export default function AdminProgramSettings() {
  const q = useQuery({ queryKey: ["admin-partner-program"], queryFn: adminFetchProgramRow });

  if (q.isLoading) return <LoadingBox />;
  if (q.isError) return <ErrorBox text={`No se han podido cargar los ajustes. ${q.error?.message || ""}`} onRetry={q.refetch} />;
  if (q.data === null) {
    return (
      <ErrorBox text="No existe la fila de ajustes del programa (partner_program). Hay que aplicar la migración 0028 antes de editarla." />
    );
  }
  // El formulario se siembra una vez; `current` (lo guardado) se usa al guardar
  // para conservar las claves que esta pantalla no conoce.
  return <SettingsForm current={q.data} />;
}

function SettingsForm({ current }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => {
    const out = {};
    for (const f of NUMBER_FIELDS) out[f.key] = current[f.key] ?? f.fallback;
    for (const f of BOOL_FIELDS) out[f.key] = readBool(current, f);
    return out;
  });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState(null);

  const save = async () => {
    const clean = {};
    for (const f of NUMBER_FIELDS) {
      const raw = form[f.key];
      const n = Number(raw);
      if (raw === "" || raw === null || !Number.isFinite(n) || n < f.min || n > f.max || (f.int && !Number.isInteger(n))) {
        setMessage({
          ok: false,
          text: `«${f.label}»: debe ser ${f.int ? "un número entero" : "un número"} entre ${f.min} y ${f.max}.`,
        });
        return;
      }
      clean[f.key] = n;
    }
    for (const f of BOOL_FIELDS) clean[f.key] = form[f.key] === true;

    setSaving(true);
    setMessage(null);
    try {
      await adminSaveProgram(current, clean, BOOL_FIELDS.map((f) => f.legacy).filter(Boolean));
      setMessage({ ok: true, text: "Ajustes guardados. Se aplican a las comisiones que se generen a partir de ahora." });
      queryClient.invalidateQueries({ queryKey: ["admin-partner-program"] });
      queryClient.invalidateQueries({ queryKey: ["partner-program"] });
    } catch (err) {
      setMessage({ ok: false, text: err.message || "No se pudo guardar" });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-lg space-y-6">
      <Section title="Programa">
        {BOOL_FIELDS.map((f) => (
          <div key={f.key} className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor={`pp-${f.key}`}>{f.label}</Label>
              <p className="text-xs text-muted-foreground mt-0.5">{f.hint}</p>
            </div>
            <Switch
              id={`pp-${f.key}`}
              checked={form[f.key]}
              onCheckedChange={(v) => {
                setForm((prev) => ({ ...prev, [f.key]: v === true }));
                setMessage(null);
              }}
            />
          </div>
        ))}
      </Section>

      <Section title="Comisiones y cobros">
        <div className="grid sm:grid-cols-2 gap-4">
          {NUMBER_FIELDS.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`pp-${f.key}`} className="text-xs">{f.label}</Label>
              <Input
                id={`pp-${f.key}`}
                type="number"
                min={f.min}
                max={f.max}
                step={f.step}
                value={form[f.key]}
                onChange={(e) => {
                  setForm((prev) => ({ ...prev, [f.key]: e.target.value }));
                  setMessage(null);
                }}
                className="rounded-xl"
              />
            </div>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Los cambios no tocan las comisiones ya generadas: cada una guarda su porcentaje y su fecha.
        </p>
      </Section>

      {message && (
        <div
          className={`p-3 rounded-xl text-sm ${
            message.ok ? "bg-emerald-50 text-emerald-700 border border-emerald-200" : "bg-destructive/10 text-destructive"
          }`}
        >
          {message.text}
        </div>
      )}

      <Button className="w-full h-12 rounded-xl gap-2" onClick={save} disabled={saving}>
        {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
        Guardar ajustes del programa
      </Button>
    </div>
  );
}
