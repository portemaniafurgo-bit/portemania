"use client";

import { commissionPctOf, grossOf, isCashLike, netFromGross } from "@/lib/commission";
import { useBizum } from "@/lib/bizum";

const fmt = (n) => `${Number(n || 0).toFixed(2).replace(".", ",")} €`;

/**
 * Importe que ve el CONDUCTOR: lo que cobra él (neto) en grande y lo que paga
 * el cliente (bruto) en pequeño. La comisión es la sellada en el pedido o, si
 * aún no tiene conductor, la vigente.
 *
 *  gross     bruto a usar (por defecto final_price || estimated_price; en un
 *            pedido libre, el que cobraría al aceptarlo)
 *  cashNote  añade la línea de efectivo/Bizum: cobra el bruto en mano y
 *            ClicyVoy descuenta la comisión en la liquidación
 *  size      "lg" | "md" | "sm"
 */
export default function DriverPay({ order, tariffs, gross, cashNote = false, size = "md", align = "right", past = false }) {
  const g = gross ?? grossOf(order);
  const pct = commissionPctOf(order, tariffs);
  const net = netFromGross(g, pct);
  const fee = Math.round((g - net) * 100) / 100;
  const big = size === "lg" ? "text-2xl" : size === "sm" ? "text-sm" : "text-lg";
  // Un Bizum pagado a ClicyVoy (0036) no se cobra en mano: no hay línea.
  const bizum = useBizum();
  const showCash = cashNote && isCashLike(order, bizum) && order?.payment_status !== "paid";

  return (
    <div className={align === "right" ? "text-right" : "text-left"}>
      <p className={`font-display font-bold text-primary leading-tight ${big}`}>
        {past ? "Cobraste" : "Tú cobras"} {fmt(net)}
      </p>
      <p className="text-xs text-muted-foreground">el cliente {past ? "pagó" : "paga"} {fmt(g)}</p>
      {showCash && (
        <p className="text-xs text-amber-800 mt-1">
          Cobras {order?.payment_method === "bizum" ? "por Bizum" : "en efectivo"} {fmt(g)}; tu parte es {fmt(net)} y
          ClicyVoy descontará {fmt(fee)} en la liquidación.
        </p>
      )}
    </div>
  );
}
