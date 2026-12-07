// Edge Function: send-email
// Dos modos:
//  1) mode:"new_request" (público) — aviso de PEDIDO NUEVO. El servidor resuelve
//     destinatarios (admins + conductores verificados compatibles con el tamaño)
//     y redacta el contenido. Seguro: ni destinatario ni texto los pone el cliente.
//  2) { to, subject, body } (legacy) — contenido libre. Como puede llamarse sin
//     sesión (candidatura de conductor), la protección es una LISTA BLANCA de
//     destinatarios: solo emails de administración y conductores verificados.
//  3) mode:"phase_*" — correo al CLIENTE en cada fase del servicio (migración
//     0032, lo pide el trigger zz_notify_phase_email vía notify_email). SOLO
//     servidor: exige «Authorization: Bearer <SUPABASE_SERVICE_ROLE_KEY>»
//     (401 si no). El llamante solo manda el modo y el id del pedido;
//     destinatario (el correo de la CUENTA dueña del pedido en Auth) y texto
//     salen del servidor, y solo se envía si el estado REAL del pedido
//     corresponde a esa fase. Tras la cabecera, la respuesta es siempre la
//     misma: no revela si el pedido existe ni en qué estado está.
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
  "phase_date_proposed",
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
 * conductor si existe («Fecha acordada»); si no, la que pidió al hacer el
 * pedido, si es futura («Fecha solicitada»: nadie la ha confirmado todavía).
 */
function agreedWhen(order: PhaseOrder, now: Date): { iso: string; label: string } | null {
  if (order.agreed_start_status === "confirmed" && order.agreed_start_at) {
    return { iso: order.agreed_start_at, label: "Fecha acordada" };
  }
  if (order.scheduled_at && new Date(order.scheduled_at).getTime() > now.getTime() - 60 * 60 * 1000) {
    return { iso: order.scheduled_at, label: "Fecha solicitada" };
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
  // «En camino» y «recogido» aceptan también los estados POSTERIORES (con
  // fases rápidas la llamada llega cuando el conductor ya ha avanzado). Que no
  // salga una fase anterior después de una posterior (ni tras «entregado») lo
  // garantiza claim_phase_email (0032). «Asignado» sigue sin salir con el
  // pedido ya entregado: el justificante ya dice quién lo hizo.
  switch (phase) {
    case "phase_accepted":
      return order.driver_id && ["accepted", "in_transit", "picked_up"].includes(order.status) ? assignment : null;
    case "phase_in_transit":
      return order.driver_id && ["in_transit", "picked_up", "delivered"].includes(order.status) ? assignment : null;
    case "phase_picked_up":
      return order.driver_id && ["picked_up", "delivered"].includes(order.status) ? assignment : null;
    case "phase_delivered":
      return order.status === "delivered" ? "" : null;
    case "phase_driver_cancelled":
      return order.driver_cancel_at && !order.driver_id && ["pending", "scheduled"].includes(order.status)
        ? String(order.driver_cancel_at)
        : null;
    case "phase_date_proposed":
      // Una propuesta = un correo: la ronda es conductor + fecha propuesta.
      return order.driver_id && order.status === "accepted" && order.agreed_start_status === "proposed" &&
          order.agreed_start_at
        ? `${order.driver_id}|${order.agreed_start_at}`
        : null;
  }
}

type Row = [string, string];

/**
 * Asunto y cuerpo (texto y HTML) de cada fase. Función pura: no lee nada ni
 * envía nada, así que se puede probar con un pedido inventado.
 */
/**
 * Datos del TITULAR de ClicyVoy (ajuste `issuer`, migración 0038): «Nombre ·
 * NIF X · Dirección». Vacío o sin ajuste = cadena vacía (correo como siempre).
 */
function issuerLine(value: unknown): string {
  const o = value && typeof value === "object" ? value as Record<string, unknown> : {};
  const name = String(o.name ?? "").trim();
  const nif = String(o.tax_id ?? "").trim();
  const address = String(o.address ?? "").trim();
  return [name, nif ? `NIF ${nif}` : "", address].filter(Boolean).join(" · ");
}

function buildPhaseEmail(phase: Phase, order: PhaseOrder, now = new Date(), titular = "") {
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
        ...(when ? [[when.label, `${spanishWhen(when.iso)} (hora aproximada)`] as Row] : []),
      ];
      outro = when
        ? [
          "Si el conductor te propone otra hora, la verás en tu pedido para aceptarla o rechazarla.",
          "Te escribiremos cuando salga hacia la recogida.",
        ]
        : ["Te escribiremos cuando salga hacia la recogida."];
      break;

    case "phase_date_proposed":
      subject = `Tu conductor propone otra fecha · ${ref}`;
      intro = [
        `Tu conductor propone esta fecha: ${
          order.agreed_start_at ? spanishWhen(order.agreed_start_at) : "—"
        } (hora aproximada).`,
        "Entra en tu pedido para aceptarla o rechazarla.",
      ];
      rows = [
        ["Conductor", driver],
        ["Recogida", order.origin_address || "—"],
        ["Entrega", order.destination_address || "—"],
      ];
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
        ...(titular ? [`ClicyVoy es un servicio de ${titular}.`] : []),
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

/**
 * Correo de la CUENTA dueña del pedido, leído de Auth (los pedidos exigen
 * cuenta desde la 0025). Ni profiles.email (lo edita el propio usuario) ni
 * created_by (texto que se puede falsear al insertar): sin cuenta real con
 * correo, no se envía.
 */
async function clientEmailOf(admin: ReturnType<typeof serviceClient>, order: PhaseOrder) {
  if (!order.created_by_id) return null;
  const { data, error } = await admin.auth.admin.getUserById(order.created_by_id);
  if (error) return null;
  const email = String(data?.user?.email || "").trim().toLowerCase();
  return email.includes("@") ? email : null;
}

/** SHA-256 de un texto, en bytes. */
async function sha256(s: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/**
 * ¿La llamada trae la clave service role? Comparación en tiempo constante: se
 * comparan los SHA-256 (siempre 32 bytes) con un XOR acumulado, sin salir en
 * el primer byte distinto.
 */
async function isServiceRoleCall(req: Request) {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!key) return false;
  const m = /^Bearer\s+(.+)$/i.exec((req.headers.get("Authorization") || "").trim());
  const given = m ? m[1].trim() : "";
  const [a, b] = await Promise.all([sha256(given), sha256(key)]);
  let diff = given ? 0 : 1;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  if (diff === 0) return true;
  // La clave del vault puede ser OTRA clave de servicio válida del mismo
  // proyecto (p. ej. la JWT antigua cuando la función recibe una reemitida):
  // comparar por igualdad dejaba fuera al propio servidor (401 en producción,
  // 7-dic-2026). Se comprueba entonces con Auth, que valida la firma: solo una
  // clave de servicio auténtica puede listar usuarios de administración.
  if (!given) return false;
  try {
    const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/admin/users?page=1&per_page=1`, {
      headers: { apikey: given, Authorization: `Bearer ${given}` },
    });
    await res.body?.cancel();
    return res.status === 200;
  } catch {
    return false;
  }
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
    // Solo el servidor (notify_email manda la clave service role). Se mira
    // ANTES de leer nada: desde fuera no se puede ni sondear si un pedido existe.
    if (!(await isServiceRoleCall(req))) return json({ error: "No autorizado" }, 401);
    const phase = body.mode as Phase;
    // A partir de aquí la respuesta es SIEMPRE la misma; el motivo, al log.
    const done = (reason: string) => {
      if (reason !== "sent") console.info("send-email phase:", phase, body.order_id, reason);
      return json({ ok: true });
    };
    if (!body.order_id) return done("sin order_id");
    const admin = serviceClient();
    const { data: found, error: findError } = await admin
      .from("transport_requests")
      .select(PHASE_ORDER_FIELDS)
      .eq("id", body.order_id)
      .maybeSingle();
    if (findError) return done(`no se pudo leer el pedido: ${findError.message}`);
    if (!found) return done("pedido no encontrado");
    const order = found as unknown as PhaseOrder;

    // El estado REAL manda: si el pedido ya no está en esa fase, no se envía.
    const round = phaseRound(phase, order);
    if (round === null) return done("el pedido no está en esa fase");

    const to = await clientEmailOf(admin, order);
    if (!to) return done("la cuenta del pedido no tiene correo");

    // UN correo por fase y ronda, y nunca una fase anterior después de una
    // posterior: lo decide claim_phase_email (0032) de forma atómica. Si la
    // función no existe (0032 sin aplicar) tampoco se envía: sin registro no
    // hay forma de no repetir.
    const { data: claim, error: claimError } = await admin.rpc("claim_phase_email", {
      p_request_id: order.id,
      p_phase: phase,
      p_round: round,
    });
    if (claimError) return done(`sin registro de envíos: ${claimError.message}`);
    if (claim !== "claimed") return done(String(claim));

    // Si el envío falla, la fila se queda SIN sent_at: el job retry-phase-emails
    // (0032) lo vuelve a pedir pasados 5 minutos, hasta 3 intentos en total.
    try {
      // Datos del titular solo en el justificante de «entregado» (0038). Con la
      // clave de servicio no pasa por la RLS; si falla, el correo sale sin ellos.
      let titular = "";
      if (phase === "phase_delivered") {
        const { data: issuerRow } = await admin.from("app_settings").select("value").eq("key", "issuer").maybeSingle();
        titular = issuerLine(issuerRow?.value);
      }
      const { subject, text, html } = buildPhaseEmail(phase, order, new Date(), titular);
      const r = await sendOne(apiKey, to, subject, text, html);
      if (!r.ok) return done(`fallo de entrega: ${r.message || "desconocido"}`);
      await admin.from("order_phase_emails").update({ sent_at: new Date().toISOString() })
        .eq("request_id", order.id).eq("phase", phase).eq("round", round);
      return done("sent");
    } catch (err) {
      return done(`error: ${err instanceof Error ? err.message : String(err)}`);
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
