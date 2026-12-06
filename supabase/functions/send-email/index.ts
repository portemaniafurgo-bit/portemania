// Edge Function: send-email
// Dos modos:
//  1) mode:"new_request" (público) — aviso de PEDIDO NUEVO. El servidor resuelve
//     destinatarios (admins + conductores verificados compatibles con el tamaño)
//     y redacta el contenido. Seguro: ni destinatario ni texto los pone el cliente.
//  2) { to, subject, body } (legacy) — contenido libre. Como puede llamarse sin
//     sesión (candidatura de conductor), la protección es una LISTA BLANCA de
//     destinatarios: solo emails de administración y conductores verificados.
//  3) mode:"phase_*" — correo al CLIENTE en cada fase del servicio (migración
//     0032, lo pide el trigger zz_notify_phase_email). Mismo principio que el
//     modo 1: el llamante solo manda el modo y el id del pedido; destinatario
//     (el correo de la cuenta dueña del pedido) y texto salen del servidor, y
//     solo se envía si el estado REAL del pedido corresponde a esa fase.
import { createClient } from "jsr:@supabase/supabase-js@2";

const ADMIN_RECIPIENTS = [
  "renato.0550.calero@gmail.com",
  "renatocaleromartinez407@gmail.com",
  "portemaniafurgo@gmail.com",
];

// Dominio clicyvoy.es verificado en Resend: se envía desde él, lo que permite
// entregar también a conductores (no solo al correo del negocio).
const FROM = "ClicyVoy <noreply@clicyvoy.es>";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

function serviceClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

async function sendOne(apiKey: string, to: string, subject: string, text: string, html?: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, text, ...(html ? { html } : {}) }),
  });
  const result = await res.json().catch(() => ({}));
  return { ok: res.ok, to, message: result?.message, id: result?.id };
}

// ======================================================================
// Correos de fase al cliente (modos phase_*, migración 0032)
// ======================================================================

/** Ficha de la app en Google Play (la misma que usa la web en AppBanner). */
const PLAY_URL = "https://play.google.com/store/apps/details?id=com.clicyvoy.app";
const SITE_URL = "https://clicyvoy.es";
/** Correo de contacto que ya publica la web (privacidad y términos). */
const CONTACT_EMAIL = "portemaniafurgo@gmail.com";

const PHASES = [
  "phase_accepted",
  "phase_in_transit",
  "phase_picked_up",
  "phase_delivered",
  "phase_driver_cancelled",
] as const;
type Phase = typeof PHASES[number];

const PHASE_ORDER_FIELDS =
  "id, status, created_by_id, created_by, client_name, driver_id, driver_name, service_type, vehicle_type, origin_address, destination_address, scheduled_at, agreed_start_at, agreed_start_status, accepted_at, driver_cancel_at, payment_method, payment_status, estimated_price, final_price, tip_amount, delivery_time, created_date";

type PhaseOrder = {
  id: string;
  status: string;
  created_by_id?: string | null;
  created_by?: string | null;
  client_name?: string | null;
  driver_id?: string | null;
  driver_name?: string | null;
  service_type?: string | null;
  vehicle_type?: string | null;
  origin_address?: string | null;
  destination_address?: string | null;
  scheduled_at?: string | null;
  agreed_start_at?: string | null;
  agreed_start_status?: string | null;
  accepted_at?: string | null;
  driver_cancel_at?: string | null;
  payment_method?: string | null;
  payment_status?: string | null;
  estimated_price?: number | string | null;
  final_price?: number | string | null;
  tip_amount?: number | string | null;
  delivery_time?: string | null;
  created_date?: string | null;
};

const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Nombre del servicio como lo enseña la web (src/lib/services.js). */
function serviceLabel(order: PhaseOrder) {
  const raw = order.service_type || "";
  const key = ["porte", "mini_mudanza", "porte_tienda", "paquete"].includes(raw)
    ? raw
    : raw === "package"
    ? "paquete"
    : raw === "transport" && order.vehicle_type === "large"
    ? "mini_mudanza"
    : "porte";
  return ({
    porte: "porte",
    mini_mudanza: "mini mudanza",
    porte_tienda: "compra en tienda",
    paquete: "envío de paquete",
  } as Record<string, string>)[key];
}

/** Solo el nombre de pila: ni apellidos ni (si alguien lo guardó así) un correo. */
function firstName(name: string | null | undefined, fallback: string) {
  const first = String(name || "").trim().split(/\s+/)[0] || "";
  if (!first || first.includes("@")) return fallback;
  return first;
}

/** «miércoles 9 de diciembre a las 17:30», en hora peninsular. */
function spanishWhen(iso: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("es-ES", {
      timeZone: "Europe/Madrid",
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]),
  );
  return `${parts.weekday} ${parts.day} de ${parts.month} a las ${parts.hour}:${parts.minute}`;
}

function euros(v: unknown) {
  return `${Number(v || 0).toFixed(2).replace(".", ",")} €`;
}

/**
 * Fecha a enseñar en un servicio programado: la que el cliente CONFIRMÓ al
 * conductor si existe; si no, la que pidió al hacer el pedido (si es futura).
 */
function agreedWhen(order: PhaseOrder, now: Date) {
  if (order.agreed_start_status === "confirmed" && order.agreed_start_at) return order.agreed_start_at;
  if (order.scheduled_at && new Date(order.scheduled_at).getTime() > now.getTime() - 60 * 60 * 1000) {
    return order.scheduled_at;
  }
  return null;
}

/**
 * ¿Corresponde de verdad este correo al pedido tal como está AHORA? Devuelve la
 * «ronda» (clave de idempotencia junto a pedido y fase) o null si no toca.
 * La ronda distingue conductores: si uno cancela y otro acepta, el cliente
 * vuelve a recibir «conductor asignado».
 */
function phaseRound(phase: Phase, order: PhaseOrder): string | null {
  const assignment = `${order.driver_id || ""}|${order.accepted_at || ""}`;
  switch (phase) {
    case "phase_accepted":
      return order.driver_id && ["accepted", "in_transit", "picked_up"].includes(order.status) ? assignment : null;
    case "phase_in_transit":
      return order.status === "in_transit" ? assignment : null;
    case "phase_picked_up":
      return order.status === "picked_up" ? assignment : null;
    case "phase_delivered":
      return order.status === "delivered" ? "" : null;
    case "phase_driver_cancelled":
      return order.driver_cancel_at && !order.driver_id && ["pending", "scheduled"].includes(order.status)
        ? String(order.driver_cancel_at)
        : null;
  }
}

type Row = [string, string];

/**
 * Asunto y cuerpo (texto y HTML) de cada fase. Función pura: no lee nada ni
 * envía nada, así que se puede probar con un pedido inventado.
 */
function buildPhaseEmail(phase: Phase, order: PhaseOrder, now = new Date()) {
  const ref = String(order.id).slice(0, 8).toUpperCase();
  const link = `${SITE_URL}/order/${order.id}`;
  const hola = `Hola ${firstName(order.client_name, "").trim()}`.trim() + ",";
  const driver = firstName(order.driver_name, "Tu conductor");
  const service = serviceLabel(order);
  const when = agreedWhen(order, now);

  let subject = "";
  let intro: string[] = [];
  let rows: Row[] = [];
  let outro: string[] = [];

  switch (phase) {
    case "phase_accepted":
      subject = `Conductor asignado a tu pedido ${ref}`;
      intro = [`${driver} se encargará de tu ${service}.`];
      rows = [
        ["Recogida", order.origin_address || "—"],
        ["Entrega", order.destination_address || "—"],
        ...(when ? [["Fecha acordada", `${spanishWhen(when)} (hora aproximada)`] as Row] : []),
      ];
      outro = when
        ? [
          "Si el conductor te propone otra hora, la verás en tu pedido para aceptarla o rechazarla.",
          "Te escribiremos cuando salga hacia la recogida.",
        ]
        : ["Te escribiremos cuando salga hacia la recogida."];
      break;

    case "phase_in_transit":
      subject = `Tu conductor va hacia la recogida · ${ref}`;
      intro = [
        `${driver} ya va de camino a ${order.origin_address || "la recogida"}.`,
        "Ten la carga preparada para cuando llegue.",
      ];
      break;

    case "phase_picked_up":
      subject = `Carga recogida · ${ref}`;
      intro = [`${driver} ya tiene tu carga y va hacia ${order.destination_address || "la entrega"}.`];
      outro = ["Te escribiremos cuando la entregue."];
      break;

    case "phase_delivered": {
      const paid = order.payment_status === "paid";
      const method = order.payment_method === "card"
        ? "Tarjeta"
        : order.payment_method === "bizum"
        ? "Bizum"
        : "Efectivo";
      const date = new Intl.DateTimeFormat("es-ES", {
        timeZone: "Europe/Madrid",
        day: "numeric",
        month: "long",
        year: "numeric",
      }).format(new Date(order.delivery_time || order.created_date || now.toISOString()));
      subject = `Servicio entregado · justificante ${ref}`;
      intro = ["Tu servicio se ha completado. Este es tu justificante:"];
      rows = [
        ["Referencia", ref],
        ["Fecha", date],
        ["Servicio", service.charAt(0).toUpperCase() + service.slice(1)],
        ["Cliente", order.client_name || "—"],
        ["Recogida", order.origin_address || "—"],
        ["Entrega", order.destination_address || "—"],
        ["Conductor", driver],
        ["Forma de pago", `${method} · ${paid ? "pagado" : "pendiente de confirmar"}`],
        ...(Number(order.tip_amount) > 0 ? [["Propina al conductor", euros(order.tip_amount)] as Row] : []),
        ["Total del servicio", euros(order.final_price || order.estimated_price)],
      ];
      outro = [
        "La factura la emite el transportista autónomo que hizo el servicio: descárgala desde la app o pídenosla en " +
        `${CONTACT_EMAIL} indicando la referencia ${ref}.`,
        "En tu pedido puedes ver la prueba de entrega y valorar al conductor.",
      ];
      break;
    }

    case "phase_driver_cancelled":
      subject = `Buscamos otro conductor para tu pedido ${ref}`;
      intro = [
        "El conductor que tenía asignado tu pedido ha tenido que cancelarlo.",
        "No tienes que hacer nada: tu pedido vuelve a estar disponible para otros conductores y te escribiremos en cuanto haya uno asignado.",
      ];
      break;
  }

  const appInvite =
    "¿Prefieres enterarte al momento? Descarga la app de ClicyVoy y recibe estos avisos en el móvil, chatea con tu conductor y sigue el trayecto en vivo:";

  const text = [
    hola,
    "",
    ...intro,
    ...(rows.length ? ["", ...rows.map(([k, v]) => `${k}: ${v}`)] : []),
    ...(outro.length ? ["", ...outro] : []),
    "",
    `Ver tu pedido: ${link}`,
    "",
    appInvite,
    PLAY_URL,
    "",
    "— ClicyVoy",
  ].join("\n");

  const p = (s: string) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.5">${esc(s)}</p>`;
  const html = `
  <div style="font-family:Arial,sans-serif;color:#1a1b20;max-width:560px;margin:0 auto;padding:24px">
    <div style="border-bottom:3px solid #7145d6;padding-bottom:14px;margin-bottom:20px;display:flex;justify-content:space-between">
      <div style="font-size:24px;font-weight:800">Clicy<span style="color:#F5B400">Voy</span></div>
      <div style="color:#64748B;font-size:13px;text-align:right">Pedido <b>${esc(ref)}</b></div>
    </div>
    ${p(hola)}
    ${intro.map(p).join("")}
    ${rows.length
      ? `<table style="width:100%;border-collapse:collapse;margin:8px 0 16px;font-size:14px">${
        rows.map(([k, v]) =>
          `<tr><td style="color:#64748B;padding:8px 4px;border-bottom:1px solid #E5E7EB">${esc(k)}</td><td style="padding:8px 4px;border-bottom:1px solid #E5E7EB">${esc(v)}</td></tr>`
        ).join("")
      }</table>`
      : ""}
    ${outro.map(p).join("")}
    <p style="margin:20px 0">
      <a href="${esc(link)}" style="display:inline-block;background:#7145d6;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">Ver tu pedido</a>
    </p>
    <div style="margin-top:24px;padding:16px;border-radius:12px;background:#F5F3FF">
      <p style="margin:0 0 10px;font-size:14px;line-height:1.5">${esc(appInvite)}</p>
      <a href="${PLAY_URL}" style="display:inline-block;background:#000000;color:#ffffff;text-decoration:none;font-weight:700;padding:10px 16px;border-radius:8px">Descargar en Google Play</a>
    </div>
    <p style="color:#64748B;font-size:12px;margin-top:24px">
      Te escribimos porque tienes un pedido en clicyvoy.es. Este correo no admite respuestas; para cualquier duda escríbenos a ${esc(CONTACT_EMAIL)} indicando la referencia ${esc(ref)}.
    </p>
  </div>`;

  return { subject, text, html };
}

/** Correo de la cuenta dueña del pedido (los pedidos exigen cuenta desde la 0025). */
async function clientEmailOf(admin: ReturnType<typeof serviceClient>, order: PhaseOrder) {
  if (order.created_by_id) {
    const { data } = await admin.from("profiles").select("email").eq("id", order.created_by_id).maybeSingle();
    if (data?.email && String(data.email).includes("@")) return String(data.email).trim().toLowerCase();
  }
  // created_by guarda el email del JWT al crear (set_created_by, 0001).
  if (order.created_by && order.created_by.includes("@")) return order.created_by.trim().toLowerCase();
  return null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const apiKey = Deno.env.get("RESEND_API_KEY");
  if (!apiKey) return json({ error: "RESEND_API_KEY no configurada" }, 500);

  let body: { mode?: string; order_id?: string; to?: string; subject?: string; body?: string };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }

  // ---------- Modo 1: aviso de pedido nuevo (contenido y destinatarios en servidor) ----------
  if (body.mode === "new_request") {
    if (!body.order_id) return json({ error: "order_id requerido" }, 400);
    const admin = serviceClient();
    const { data: order } = await admin
      .from("transport_requests")
      .select("id, client_name, client_phone, origin_address, destination_address, vehicle_type, estimated_price, needs_help")
      .eq("id", body.order_id)
      .single();
    if (!order) return json({ error: "Pedido no encontrado" }, 404);

    // Conductores verificados compatibles: los pedidos de furgón grande solo a
    // conductores con furgón grande; los pequeños, a todos los verificados.
    let q = admin.from("driver_profiles").select("email, vehicle_type").eq("status", "verified");
    const { data: drivers } = await q;
    const driverEmails = (drivers || [])
      .filter((d) => d.email && (order.vehicle_type !== "large" || d.vehicle_type === "large"))
      .map((d) => d.email.toLowerCase());

    const recipients = Array.from(new Set([...ADMIN_RECIPIENTS, ...driverEmails]));
    const size = order.vehicle_type === "large" ? "Furgoneta grande" : "Furgoneta pequeña";
    const subject = `🚚 Nuevo pedido — ${size}`;
    const text = [
      `Nuevo pedido en ClicyVoy:`,
      ``,
      `Vehículo: ${size}${order.needs_help ? " · con ayuda de carga" : ""}`,
      `Origen: ${order.origin_address || "—"}`,
      `Destino: ${order.destination_address || "—"}`,
      order.estimated_price != null ? `Precio estimado: ${order.estimated_price}€` : ``,
      ``,
      `Entra en la app para aceptarlo: https://clicyvoy.es/driver/requests`,
    ].filter(Boolean).join("\n");

    const results = await Promise.all(recipients.map((to) => sendOne(apiKey, to, subject, text)));
    const sent = results.filter((r) => r.ok).length;
    return json({ sent, total: recipients.length });
  }

  // ---------- Modo 3: fase del servicio → cliente (trigger de la 0032) ----------
  if (PHASES.includes(body.mode as Phase)) {
    const phase = body.mode as Phase;
    if (!body.order_id) return json({ error: "order_id requerido" }, 400);
    const admin = serviceClient();
    const { data: found, error: findError } = await admin
      .from("transport_requests")
      .select(PHASE_ORDER_FIELDS)
      .eq("id", body.order_id)
      .maybeSingle();
    if (findError) {
      // Un fallo de permisos o de columnas no debe confundirse con «no existe».
      console.warn("send-email phase: no se pudo leer el pedido", phase, findError.message);
      return json({ error: "No se pudo leer el pedido" }, 500);
    }
    if (!found) return json({ error: "Pedido no encontrado" }, 404);
    const order = found as unknown as PhaseOrder;

    // El estado REAL manda: si el pedido ya no está en esa fase, no se envía.
    const round = phaseRound(phase, order);
    if (round === null) return json({ sent: 0, skipped: `el pedido no está en ${phase}` });

    const to = await clientEmailOf(admin, order);
    if (!to) return json({ sent: 0, skipped: "el pedido no tiene correo de cliente" });

    // UN correo por fase y ronda: se «reclama» con un INSERT sobre la clave
    // primaria. Si ya existe (otro envío lo hizo o lo está haciendo), se calla.
    // Si la tabla no existe (0032 sin aplicar) tampoco se envía: sin registro
    // no hay forma de no repetir.
    const claimKey = { request_id: order.id, phase, round };
    const { error: claimError } = await admin.from("order_phase_emails").insert(claimKey);
    if (claimError) {
      if (claimError.code === "23505") return json({ sent: 0, skipped: "correo de esta fase ya enviado" });
      console.warn("send-email phase: no se pudo reclamar", phase, claimError.message);
      return json({ sent: 0, skipped: "sin registro de envíos" });
    }

    // Si el envío falla después de reclamar, se libera la fila para que un
    // reintento pueda mandarlo: si no, la fase se quedaría sin correo.
    const release = () =>
      admin.from("order_phase_emails").delete()
        .eq("request_id", order.id).eq("phase", phase).eq("round", round);
    try {
      const { subject, text, html } = buildPhaseEmail(phase, order);
      const r = await sendOne(apiKey, to, subject, text, html);
      if (!r.ok) {
        await release();
        console.warn("send-email phase fallo de entrega:", phase, r.message);
        return json({ sent: 0, error: r.message || "Fallo al enviar" });
      }
      await admin.from("order_phase_emails").update({ sent_at: new Date().toISOString() })
        .eq("request_id", order.id).eq("phase", phase).eq("round", round);
      return json({ sent: 1, id: r.id });
    } catch (err) {
      await release();
      throw err;
    }
  }

  // ---------- Modo 1b: el admin respondió a una incidencia → quien la reportó ----------
  // Lo dispara el trigger zz_notify_incident_resolved (migración 0026). Antes
  // el cliente reclamaba, el admin resolvía en el panel y nadie se lo decía.
  if (body.mode === "incident_resolved") {
    if (!body.order_id) return json({ error: "order_id requerido" }, 400);
    const admin = serviceClient();
    const { data: incident } = await admin
      .from("incidents")
      .select("id, reporter_id, description, resolution, request_id")
      .eq("request_id", body.order_id)
      .not("resolution", "is", null)
      .order("updated_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!incident?.reporter_id || !incident.resolution) {
      return json({ sent: 0, skipped: "sin incidencia respondida" });
    }
    const { data: reporter } = await admin
      .from("profiles")
      .select("email")
      .eq("id", incident.reporter_id)
      .maybeSingle();
    if (!reporter?.email) return json({ sent: 0, skipped: "sin email del reportante" });

    const text = [
      `Hemos revisado la incidencia que nos enviaste sobre tu pedido:`,
      ``,
      `Tu mensaje: ${incident.description || "—"}`,
      ``,
      `Respuesta de ClicyVoy: ${incident.resolution}`,
      ``,
      `Puedes verla en tu pedido: https://clicyvoy.es/order/${incident.request_id}`,
      ``,
      `Gracias por avisarnos. — ClicyVoy`,
    ].join("\n");
    const result = await sendOne(apiKey, reporter.email.toLowerCase(), "Respuesta a tu incidencia — ClicyVoy", text);
    return json({ sent: result.ok ? 1 : 0, total: 1 });
  }

  // ---------- Modo 2: contenido libre con lista blanca de destinatarios ----------
  const to = (body.to || "").trim().toLowerCase();
  const subject = (body.subject || "").slice(0, 200);
  const text = (body.body || "").slice(0, 5000);
  if (!to || !subject || !text) return json({ error: "to, subject y body son obligatorios" }, 400);

  let allowed = ADMIN_RECIPIENTS.includes(to);
  if (!allowed) {
    const admin = serviceClient();
    const { data } = await admin
      .from("driver_profiles")
      .select("id")
      .eq("status", "verified")
      .ilike("email", to)
      .limit(1);
    allowed = !!data?.length;
  }
  if (!allowed) return json({ error: "Destinatario no permitido" }, 403);

  const r = await sendOne(apiKey, to, subject, text);
  if (!r.ok) {
    console.warn("send-email fallo de entrega:", to, r.message);
    return json({ sent: false, error: r.message || "Fallo al enviar" });
  }
  return json({ sent: true, id: r.id });
});
