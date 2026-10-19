"use client";

import { useAdminGuard } from "@/lib/useAdminGuard";
import { useState } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTariffs } from "@/lib/tariffs";
import { payDriverNow, payDriverReasonText } from "@/lib/driverPayouts";
import { toast } from "@/components/ui/use-toast";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Euro, Download, Banknote, CreditCard, CheckCircle, Loader2, Send } from "lucide-react";
import { startOfWeek, startOfMonth, isAfter, format } from "date-fns";

// Descarga un CSV apto para Excel en español (BOM + punto y coma).
function downloadCsv(filename, rows) {
  const csv = "﻿" + rows.map(r => r.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export default function AdminFinance() {
  const canRender = useAdminGuard();
  const tariffs = useTariffs();
  const queryClient = useQueryClient();
  const [period, setPeriod] = useState("month");
  const [paying, setPaying] = useState(null); // id del pedido que se está pagando

  const { data: orders = [] } = useQuery({
    queryKey: ["admin-orders-finance"],
    queryFn: () => base44.entities.TransportRequest.filter({ status: "delivered" }, "-delivery_time", 1000),
  });

  // Perfiles de conductor, para saber quién tiene los cobros automáticos activos.
  const { data: driverProfiles = [] } = useQuery({
    queryKey: ["admin-driver-profiles-finance"],
    queryFn: () => base44.entities.DriverProfile.list("-created_date", 500),
  });

  if (!canRender) return null;

  const profileByUid = {};
  for (const p of driverProfiles) {
    if (p.created_by_id && !profileByUid[p.created_by_id]) profileByUid[p.created_by_id] = p;
  }
  const stripeOf = (driverId) => {
    const p = driverId ? profileByUid[driverId] : null;
    if (p?.stripe_payouts_enabled) return "active";
    if (p?.stripe_details_submitted) return "review";
    return "none";
  };

  const now = new Date();
  const from = period === "week" ? startOfWeek(now, { weekStartsOn: 1 })
    : period === "month" ? startOfMonth(now)
    : null;
  const delivered = orders.filter(o => {
    const d = o.delivery_time || o.updated_date || o.created_date;
    return d && (!from || isAfter(new Date(d), from));
  });

  const commissionPct = (tariffs.commission_pct ?? 15) / 100;
  const price = (o) => Number(o.final_price || o.estimated_price || 0);
  // Un servicio con tarjeta YA pagado al conductor por Stripe Connect.
  const autoPaid = (o) => o.payment_method === "card" && !!o.driver_transfer_id;

  // Liquidación por conductor:
  //  · efectivo: lo cobró el conductor → debe la comisión a la empresa
  //  · tarjeta: lo cobró la empresa → debe su parte al conductor, SALVO lo que
  //    Stripe ya le transfirió automáticamente (eso NO se vuelve a pagar)
  //  · neto = tarjeta pendiente·(1−c) − efectivo·c  (positivo = pagar al conductor)
  const byDriver = {};
  for (const o of delivered) {
    const key = o.driver_id || o.driver_name || "Sin conductor";
    byDriver[key] ??= {
      driverId: o.driver_id || null,
      name: o.driver_name || "Sin conductor",
      trips: 0, total: 0, cash: 0, card: 0, cardAuto: 0, autoTransferred: 0,
    };
    const b = byDriver[key];
    b.trips += 1;
    b.total += price(o);
    if (o.payment_method === "card") {
      b.card += price(o);
      if (autoPaid(o)) {
        b.cardAuto += price(o);
        b.autoTransferred += Number(o.driver_transfer_amount || 0);
      }
    } else b.cash += price(o);
  }
  const rows = Object.entries(byDriver).map(([key, b]) => ({
    key,
    ...b,
    stripe: stripeOf(b.driverId),
    cardPending: b.card - b.cardAuto,
    driverShare: b.total * (1 - commissionPct),
    commission: b.total * commissionPct,
    net: (b.card - b.cardAuto) * (1 - commissionPct) - b.cash * commissionPct,
  }));
  const totals = rows.reduce(
    (a, r) => ({ trips: a.trips + r.trips, total: a.total + r.total, cash: a.cash + r.cash, card: a.card + r.card, commission: a.commission + r.commission }),
    { trips: 0, total: 0, cash: 0, card: 0, commission: 0 }
  );

  // Servicios con tarjeta del periodo: pagados por Stripe o pendientes a mano.
  const cardOrders = delivered.filter(o => o.payment_method === "card");
  const tipPending = (o) => !!o.tip_payment_intent_id && !o.tip_transfer_id;

  const periodLabel = period === "week" ? "esta semana" : period === "month" ? "este mes" : "histórico completo";

  const payByStripe = async (order) => {
    setPaying(order.id);
    try {
      const res = await payDriverNow(order.id);
      if (res?.ok === false && res.reason) {
        toast({ title: "No se pagó por Stripe", description: payDriverReasonText(res.reason), variant: "destructive" });
      } else if (res?.order?.status === "error" || res?.tip?.status === "error") {
        toast({
          title: "No se pudo pagar todo",
          description: payDriverReasonText(res.order?.status === "error" ? res.order.reason : res.tip.reason),
          variant: "destructive",
        });
      } else {
        const paid = [res?.order, res?.tip].filter(p => p?.status === "paid").reduce((a, p) => a + Number(p.amount || 0), 0);
        toast({
          title: paid > 0 ? `Pagado por Stripe: ${paid.toFixed(2)}€` : "Ya estaba pagado",
          description: paid > 0 ? "El conductor lo recibirá en su cuenta en los próximos días." : undefined,
        });
      }
    } catch (err) {
      toast({ title: "No se pudo pagar", description: err.message, variant: "destructive" });
    } finally {
      setPaying(null);
      queryClient.invalidateQueries({ queryKey: ["admin-orders-finance"] });
      queryClient.invalidateQueries({ queryKey: ["admin-driver-profiles-finance"] });
    }
  };

  const exportSettlements = () => {
    downloadCsv(`liquidaciones-${period}-${format(now, "yyyy-MM-dd")}.csv`, [
      ["Conductor", "Stripe", "Entregas", "Facturado €", "Efectivo €", "Tarjeta €", "Tarjeta ya pagada por Stripe €", "Transferido por Stripe €", `Parte conductor (${100 - commissionPct * 100}%) €`, `Comisión (${commissionPct * 100}%) €`, "Neto a liquidar a mano €"],
      ...rows.map(r => [
        r.name,
        r.stripe === "active" ? "activo" : r.stripe === "review" ? "en revisión" : "no conectado",
        r.trips, r.total.toFixed(2), r.cash.toFixed(2), r.card.toFixed(2), r.cardAuto.toFixed(2), r.autoTransferred.toFixed(2),
        r.driverShare.toFixed(2), r.commission.toFixed(2), r.net.toFixed(2),
      ]),
    ]);
  };

  const exportOrders = () => {
    downloadCsv(`pedidos-${period}-${format(now, "yyyy-MM-dd")}.csv`, [
      ["Fecha entrega", "Cliente", "Teléfono", "Conductor", "Origen", "Destino", "Vehículo", "Precio €", "Método", "Estado pago", "Pago al conductor", "Transferido €"],
      ...delivered.map(o => [
        o.delivery_time ? format(new Date(o.delivery_time), "dd/MM/yyyy HH:mm") : "",
        o.client_name, o.client_phone, o.driver_name,
        o.origin_address, o.destination_address, o.vehicle_type,
        price(o).toFixed(2),
        o.payment_method === "card" ? "tarjeta" : "efectivo",
        o.payment_status === "paid" ? "pagado" : "pendiente",
        o.payment_method !== "card" ? "" : autoPaid(o) ? "pagado automáticamente" : "pendiente de pagar a mano",
        autoPaid(o) ? Number(o.driver_transfer_amount || 0).toFixed(2) : "",
      ]),
    ]);
  };

  const StripeBadge = ({ state }) => (
    state === "active" ? (
      <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5 bg-emerald-100 text-emerald-700">Stripe activo</span>
    ) : state === "review" ? (
      <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5 bg-amber-100 text-amber-700">Stripe en revisión</span>
    ) : (
      <span className="ml-2 text-[10px] font-semibold uppercase tracking-wide rounded-full px-2 py-0.5 bg-muted text-muted-foreground">Sin Stripe</span>
    )
  );

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-2xl font-display font-bold text-foreground flex items-center gap-2">
            <Euro className="w-6 h-6 text-primary" /> Finanzas
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Liquidaciones por conductor · entregas de {periodLabel}</p>
        </div>
        <Tabs value={period} onValueChange={setPeriod}>
          <TabsList className="bg-muted rounded-xl">
            <TabsTrigger value="week" className="rounded-lg text-xs">Semana</TabsTrigger>
            <TabsTrigger value="month" className="rounded-lg text-xs">Mes</TabsTrigger>
            <TabsTrigger value="all" className="rounded-lg text-xs">Todo</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Resumen */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-xs text-muted-foreground">Facturado</p>
          <p className="text-2xl font-display font-bold text-foreground">{totals.total.toFixed(0)}€</p>
          <p className="text-xs text-muted-foreground">{totals.trips} entregas</p>
        </div>
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1"><Banknote className="w-3 h-3" /> Efectivo</p>
          <p className="text-2xl font-display font-bold text-foreground">{totals.cash.toFixed(0)}€</p>
          <p className="text-xs text-muted-foreground">lo tienen los conductores</p>
        </div>
        <div className="bg-card rounded-2xl border border-border p-4">
          <p className="text-xs text-muted-foreground flex items-center gap-1"><CreditCard className="w-3 h-3" /> Tarjeta</p>
          <p className="text-2xl font-display font-bold text-foreground">{totals.card.toFixed(0)}€</p>
          <p className="text-xs text-muted-foreground">lo tiene la empresa</p>
        </div>
        <div className="bg-card rounded-2xl border border-primary/30 bg-primary/5 p-4">
          <p className="text-xs text-muted-foreground">Comisión empresa</p>
          <p className="text-2xl font-display font-bold text-primary">{totals.commission.toFixed(0)}€</p>
          <p className="text-xs text-muted-foreground">{(commissionPct * 100).toFixed(0)}% del facturado</p>
        </div>
      </div>

      {/* Liquidaciones */}
      <div className="bg-card rounded-2xl border border-border overflow-hidden overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-xs text-muted-foreground">
              <th className="p-3">Conductor</th>
              <th className="p-3 text-right">Entregas</th>
              <th className="p-3 text-right">Facturado</th>
              <th className="p-3 text-right">Efectivo</th>
              <th className="p-3 text-right">Tarjeta</th>
              <th className="p-3 text-right">Ya pagado por Stripe</th>
              <th className="p-3 text-right">Comisión</th>
              <th className="p-3 text-right">Neto a liquidar a mano</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className="border-b border-border last:border-0">
                <td className="p-3 font-medium text-foreground whitespace-nowrap">
                  {r.name}
                  {r.driverId && <StripeBadge state={r.stripe} />}
                </td>
                <td className="p-3 text-right">{r.trips}</td>
                <td className="p-3 text-right">{r.total.toFixed(2)}€</td>
                <td className="p-3 text-right">{r.cash.toFixed(2)}€</td>
                <td className="p-3 text-right">{r.card.toFixed(2)}€</td>
                <td className="p-3 text-right text-emerald-700">{r.autoTransferred > 0 ? `${r.autoTransferred.toFixed(2)}€` : "—"}</td>
                <td className="p-3 text-right text-primary">{r.commission.toFixed(2)}€</td>
                <td className={`p-3 text-right font-semibold ${r.net >= 0 ? "text-emerald-600" : "text-amber-600"}`}>
                  {r.net >= 0 ? "Pagarle " : "Nos debe "}{Math.abs(r.net).toFixed(2)}€
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={8} className="p-6 text-center text-muted-foreground">Sin entregas en {periodLabel}.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        Efectivo: lo cobra el conductor y debe la comisión a la empresa. Tarjeta: lo cobra la empresa y debe su parte al conductor.
        Lo que Stripe ya le pagó automáticamente NO entra en el neto: no hay que volver a pagarlo.
        El neto compensa el resto (verde = pagar al conductor, ámbar = el conductor debe a la empresa).
      </p>

      {/* Servicios con tarjeta: pago automático o pendiente */}
      <div className="space-y-3">
        <h2 className="text-lg font-heading font-semibold text-foreground flex items-center gap-2">
          <CreditCard className="w-5 h-5 text-primary" /> Pagos con tarjeta al conductor
        </h2>
        <div className="bg-card rounded-2xl border border-border overflow-hidden overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="p-3">Entrega</th>
                <th className="p-3">Conductor</th>
                <th className="p-3 text-right">Precio</th>
                <th className="p-3">Pago al conductor</th>
                <th className="p-3 text-right"></th>
              </tr>
            </thead>
            <tbody>
              {cardOrders.map(o => {
                const done = autoPaid(o);
                // Entregado antes de los pagos automáticos: pudo pagarse ya a mano.
                const legacy = !o.delivered_stamped_at;
                const canPay = !legacy && o.payment_status === "paid" && (!done || tipPending(o));
                return (
                  <tr key={o.id} className="border-b border-border last:border-0">
                    <td className="p-3 whitespace-nowrap">{o.delivery_time ? format(new Date(o.delivery_time), "dd/MM HH:mm") : "—"}</td>
                    <td className="p-3">{o.driver_name || "—"}</td>
                    <td className="p-3 text-right">{price(o).toFixed(2)}€</td>
                    <td className="p-3">
                      {o.payment_status !== "paid" ? (
                        <span className="text-muted-foreground">El cliente aún no ha pagado</span>
                      ) : done ? (
                        <span className="text-emerald-700 flex items-center gap-1">
                          <CheckCircle className="w-3.5 h-3.5" /> Pagado automáticamente · {Number(o.driver_transfer_amount || 0).toFixed(2)}€
                        </span>
                      ) : legacy ? (
                        <span className="text-muted-foreground">Anterior a los pagos automáticos: se liquida a mano</span>
                      ) : (
                        <span className="text-amber-700">Pendiente de pagar a mano</span>
                      )}
                      {o.tip_transfer_id ? (
                        <span className="block text-xs text-emerald-700">Propina pagada por Stripe · {Number(o.tip_transfer_amount || 0).toFixed(2)}€</span>
                      ) : tipPending(o) ? (
                        <span className="block text-xs text-amber-700">Propina de {Number(o.tip_amount || 0).toFixed(2)}€ pendiente</span>
                      ) : null}
                    </td>
                    <td className="p-3 text-right">
                      {canPay && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="rounded-lg gap-1"
                          disabled={paying !== null}
                          onClick={() => payByStripe(o)}
                        >
                          {paying === o.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                          Pagar por Stripe
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {cardOrders.length === 0 && (
                <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">Sin servicios con tarjeta en {periodLabel}.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">
          Si el conductor tiene Stripe activo, su parte se le paga sola al entregar. «Pagar por Stripe» lo reintenta a mano;
          si no tiene Stripe activo, págale como siempre y no pulses el botón.
        </p>
      </div>

      <div className="flex gap-3 flex-wrap">
        <Button variant="outline" className="rounded-xl gap-2" onClick={exportSettlements} disabled={rows.length === 0}>
          <Download className="w-4 h-4" /> Exportar liquidaciones (CSV)
        </Button>
        <Button variant="outline" className="rounded-xl gap-2" onClick={exportOrders} disabled={delivered.length === 0}>
          <Download className="w-4 h-4" /> Exportar pedidos (CSV)
        </Button>
      </div>
    </div>
  );
}
