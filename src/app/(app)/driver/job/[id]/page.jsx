"use client";

import { useParams, useRouter } from "next/navigation";
import { useAuth } from "@/lib/AuthContext";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/entities";
import { toast } from "@/components/ui/use-toast";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import StatusBadge from "@/components/common/StatusBadge";
import { serviceSummary, useTariffs } from "@/lib/tariffs";
import { bizumToPlatform, commissionOf, driverNetOf, isCashLike } from "@/lib/commission";
import { useBizum } from "@/lib/bizum";
import { phaseDone } from "@/lib/phases";
import DriverPay from "@/components/driver/DriverPay";
import ServiceExtras from "@/components/common/ServiceExtras";
import SignaturePad from "@/components/driver/SignaturePad";
import { uploadSignature } from "@/lib/deliveryProof";
import PickupAuthorizationCard from "@/components/order/PickupAuthorizationCard";
import { ArrowLeft, Send, MapPin, Truck, CheckCircle, Package, MessageCircle, Loader2, XCircle, Navigation } from "lucide-react";
import PhotoLightbox from "@/components/common/PhotoLightbox";
import DriverTrackingMap from "@/components/common/DriverTrackingMap";
import ReportIncidentButton from "@/components/common/ReportIncidentButton";
import PaymentInfo from "@/components/common/PaymentInfo";
import { Textarea } from "@/components/ui/textarea";
import { fetchRouteEta, geocodeAlbacete, distanceKm } from "@/lib/eta";
import { fetchMyDriverProfile } from "@/lib/driverProfile";
import { format, addMinutes } from "date-fns";
import { useState, useEffect, useRef, useCallback } from "react";
import { serviceOf } from "@/lib/services";

const STEPS = [
  { phase: "start_to_pickup", label: "Iniciar viaje →", icon: Truck, color: "bg-blue-600 hover:bg-blue-700", is: j => j.status === "accepted" },
  { phase: "arrived_pickup", label: "He llegado", icon: MapPin, color: "bg-amber-500 hover:bg-amber-600", is: j => j.status === "in_transit" && !j.arrived_pickup_at },
  { phase: "picked_up", label: "Carga recogida", icon: MapPin, color: "bg-amber-600 hover:bg-amber-700", is: j => j.status === "in_transit" && !!j.arrived_pickup_at },
  { phase: "start_to_destination", label: "Iniciar viaje a destino →", icon: Truck, color: "bg-blue-600 hover:bg-blue-700", is: j => j.status === "picked_up" && !j.to_destination_at },
  { phase: "arrived_dropoff", label: "He llegado", icon: MapPin, color: "bg-amber-500 hover:bg-amber-600", is: j => j.status === "picked_up" && !!j.to_destination_at && !j.arrived_dropoff_at },
  { phase: "finish", label: "Trabajo finalizado ✓", icon: CheckCircle, color: "bg-emerald-600 hover:bg-emerald-700", is: j => j.status === "picked_up" && !!j.arrived_dropoff_at },
];

// Motivos de cancelación del conductor (solo antes de recoger la mercancía)
const CANCEL_REASONS = [
  "Mercancía muy pesada o voluminosa",
  "El cliente no ha especificado correctamente la carga",
  "Mercancía ilegal (sospecha de robo)",
  "Cliente problemático",
  "Otro",
];

const FEEDBACK_TAGS = ["Precio justo", "Precio injusto", "Mucho tiempo de espera"];
const ADMIN_EMAILS = ["renato.0550.calero@gmail.com", "portemaniafurgo@gmail.com"];

export default function ActiveJob() {
  const { id } = useParams();
  const { user } = useAuth();
  const tariffs = useTariffs();
  // Bizum al conductor o a ClicyVoy, según el ajuste del admin (0036).
  const bizum = useBizum();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState("");
  // Caja de mensajes del chat: se baja al último DENTRO de la caja. Antes se
  // hacía scrollIntoView del final del chat, que arrastraba la PÁGINA entera
  // hasta el chat (abajo del todo) con cada mensaje y cada carga, alejando al
  // conductor de la firma.
  const chatBoxRef = useRef(null);
  // La firma aparece donde estaba el botón de la fase, a media página: al
  // montarse se trae a la vista para que el conductor no la pase por alto.
  const revealSignature = useCallback((node) => {
    node?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);
  const [showCancel, setShowCancel] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelNote, setCancelNote] = useState("");
  const [fbTags, setFbTags] = useState([]);
  const [fbText, setFbText] = useState("");
  const [fbSent, setFbSent] = useState(false);
  const [myPos, setMyPos] = useState(null);
  const [eta, setEta] = useState(null);
  const [targetCoords, setTargetCoords] = useState(null);
  const [gpsError, setGpsError] = useState(false);

  const { data: job, isLoading } = useQuery({
    queryKey: ["job", id],
    queryFn: () => base44.entities.TransportRequest.get(id),
    refetchInterval: 5000,
  });

  // GPS tracking: send location every 15s while job is active
  const sendLocation = useCallback(async () => {
    if (!user?.id || !job || ["delivered", "cancelled"].includes(job.status)) return;
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        setGpsError(false);
        setMyPos({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        // Publicar la posición no debe romper el intervalo si la red/BD falla
        try {
          const profile = await fetchMyDriverProfile(user);
          if (profile) {
            await base44.entities.DriverProfile.update(profile.id, {
              current_lat: pos.coords.latitude,
              current_lng: pos.coords.longitude,
              // Sin esta marca el cliente no puede distinguir una posición de
              // hace 3 segundos de una congelada al cerrar la pestaña.
              location_updated_at: new Date().toISOString(),
            });
          }
        } catch {
          // silencioso: se reintenta en el siguiente intervalo
        }
      },
      () => {
        setGpsError(true);
      }
    );
  }, [user, job?.status]);

  useEffect(() => {
    sendLocation();
    const interval = setInterval(sendLocation, 15000);
    return () => clearInterval(interval);
  }, [sendLocation]);

  // Destino actual del conductor: la recogida hasta cargar, luego la entrega.
  // Si el pedido no tiene coordenadas, se geocodifica la dirección (una vez).
  useEffect(() => {
    if (!job || ["delivered", "cancelled", "pending"].includes(job.status)) return;
    const goingToPickup = ["accepted", "in_transit"].includes(job.status);
    const lat = goingToPickup ? job.origin_lat : job.destination_lat;
    const lng = goingToPickup ? job.origin_lng : job.destination_lng;
    const label = goingToPickup ? "la recogida" : "la entrega";
    const address = goingToPickup ? job.origin_address : job.destination_address;
    if (lat && lng) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setTargetCoords({ lat, lng, label, address });
      return;
    }
    let active = true;
    geocodeAlbacete(address).then(coords => {
      if (active && coords) setTargetCoords({ ...coords, label, address });
    });
    return () => { active = false; };
  }, [job?.status, job?.origin_address, job?.destination_address]);

  // ETA + ruta del conductor hacia su destino (recalcula máx. cada 15 s)
  const lastEtaCalc = useRef(0);
  useEffect(() => {
    if (!myPos || !targetCoords) return;
    const now = Date.now();
    if (now - lastEtaCalc.current < 15000) return;
    lastEtaCalc.current = now;
    let active = true;
    fetchRouteEta(myPos, targetCoords).then(result => {
      if (active && result) setEta({ ...result, label: targetCoords.label });
    });
    return () => { active = false; };
  }, [myPos, targetCoords]);

  const { data: messages = [] } = useQuery({
    queryKey: ["chat", id],
    queryFn: () => base44.entities.ChatMessage.filter({ request_id: id }, "created_date", 100),
    refetchInterval: 3000,
  });

  useEffect(() => {
    const box = chatBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages]);

  const advanceMutation = useMutation({
    // El MISMO RPC que la app: el servidor valida el orden de las fases y los
    // 2 minutos entre cada una. Aqui no se decide nada.
    mutationFn: async (phase) => {
      if (phase === "finish") {
        await base44.entities.TransportRequest.update(id, {
          status: "delivered",
          delivery_time: new Date().toISOString(),
        });
        return;
      }
      const { error } = await supabase.rpc("advance_job_phase", {
        p_request_id: id,
        p_phase: phase,
      });
      if (error) {
        // ¿Se guardó igualmente? (respuesta perdida, o doble clic cuando el
        // primero ya había avanzado). Entonces no es un error de la acción.
        const { data: fresh } = await supabase
          .from("transport_requests")
          .select("*")
          .eq("id", id)
          .maybeSingle()
          .then((r) => r, () => ({ data: null }));
        if (fresh && phaseDone(fresh, phase)) return;
        throw error;
      }
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["job", id] }),
    onError: (err) => {
      queryClient.invalidateQueries({ queryKey: ["job", id] });
      toast({ title: "Todavía no", description: err.message, variant: "destructive" });
    },
  });

  // Entrega firmada: la firma se sube ANTES de dar el servicio por entregado,
  // para que no quede un pedido cerrado sin su justificante.
  const deliverWithSignatureMutation = useMutation({
    mutationFn: async ({ blob, name }) => {
      const signatureRef = await uploadSignature(id, blob);
      await base44.entities.TransportRequest.update(id, {
        status: "delivered",
        delivery_time: new Date().toISOString(),
        proof_signature_url: signatureRef,
        delivered_signature_at: new Date().toISOString(),
        recipient_name: name,
      });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["job", id] }),
  });

  // El conductor confirma que YA tiene el dinero (efectivo o Bizum): es lo
  // que pone el recibo del cliente en PAGADO. El RPC valida que sea su
  // servicio y un método que se cobra en mano.
  const confirmCollectedMutation = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("confirm_payment_collected", {
        p_request_id: id,
      });
      if (error) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["job", id] }),
    onError: (err) =>
      toast({ title: "No se pudo confirmar", description: err.message, variant: "destructive" }),
  });

  const sendMutation = useMutation({
    mutationFn: (msg) => base44.entities.ChatMessage.create({
      request_id: id,
      sender_id: user?.id,
      sender_name: user?.full_name || "Conductor",
      sender_role: "driver",
      message: msg,
    }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["chat", id] });
      setMessage("");
    },
  });

  // Cancelación del conductor antes de recoger: el pedido vuelve a pendientes
  // con el motivo registrado, y se avisa a la empresa por email.
  const releaseMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.TransportRequest.update(id, {
        status: "pending",
        driver_id: null,
        driver_name: null,
        accepted_at: null,
        driver_cancel_reason: cancelReason,
        driver_cancel_note: cancelNote.trim() || null,
        driver_cancel_name: user?.full_name || "Conductor",
        driver_cancel_at: new Date().toISOString(),
      });
      ADMIN_EMAILS.forEach(to =>
        base44.integrations.Core.SendEmail({
          to,
          subject: `⚠️ Conductor canceló un servicio — ${cancelReason}`,
          body: `${user?.full_name || "Un conductor"} ha cancelado un servicio antes de recoger la mercancía.\n\nMotivo: ${cancelReason}${cancelNote.trim() ? `\nDetalle: ${cancelNote.trim()}` : ""}\n\nPedido: ${job?.client_name || ""} · ${job?.origin_address || ""} → ${job?.destination_address || ""}\nID: ${id}\n\nEl pedido ha vuelto a la lista de pendientes para otros conductores.`,
        }).catch(() => {})
      );
    },
    onSuccess: () => router.push("/driver/requests"),
  });

  // Opinión del conductor al finalizar (chips + texto): se guarda en el pedido
  // (visible en el panel admin) y se envía por email a la empresa.
  const feedbackMutation = useMutation({
    mutationFn: async () => {
      await base44.entities.TransportRequest.update(id, {
        driver_feedback_tags: fbTags,
        driver_feedback_text: fbText.trim() || null,
      });
      ADMIN_EMAILS.forEach(to =>
        base44.integrations.Core.SendEmail({
          to,
          subject: `💬 Opinión del conductor — ${user?.full_name || "Conductor"}`,
          body: `${user?.full_name || "Un conductor"} ha dejado su opinión al finalizar un servicio.\n\n${fbTags.length ? `Valoración rápida: ${fbTags.join(", ")}\n` : ""}${fbText.trim() ? `Comentario: ${fbText.trim()}\n` : ""}\nPedido: ${job?.client_name || ""} · ${job?.origin_address || ""} → ${job?.destination_address || ""}\nID: ${id}`,
        }).catch(() => {})
      );
    },
    onSuccess: () => {
      setFbSent(true);
      queryClient.invalidateQueries({ queryKey: ["job", id] });
    },
  });

  const toggleFbTag = (tag) =>
    setFbTags(prev => (prev.includes(tag) ? prev.filter(t => t !== tag) : [...prev, tag]));

  if (isLoading) return (
    <div className="flex justify-center py-20">
      <Loader2 className="w-6 h-6 animate-spin text-primary" />
    </div>
  );

  if (!job) return (
    <div className="text-center py-20">
      <p className="text-muted-foreground">Servicio no encontrado</p>
    </div>
  );

  const nextStep = STEPS.find(s => s.is(job));
  const isFinished = job.status === "delivered" || job.status === "cancelled";

  return (
    <div className="space-y-5 max-w-2xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-3">
        <button onClick={() => router.back()}>
          <ArrowLeft className="w-5 h-5 text-foreground" />
        </button>
        <h1 className="flex-1 text-xl font-display font-bold text-foreground">Servicio activo</h1>
        <StatusBadge status={job.status} />
      </div>

      {/* Aviso: GPS denegado o no disponible */}
      {gpsError && !isFinished && (
        <div className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <span className="flex-shrink-0">📡</span>
          <p className="text-amber-800 font-medium">
            No podemos acceder a tu ubicación. Activa el GPS para que el cliente vea tu posición y el tiempo de llegada.
          </p>
        </div>
      )}

      {/* Progress timeline */}
      <div className="bg-card rounded-2xl border border-border p-5">
        <div className="flex items-center justify-between gap-2">
          {[
            { status: "accepted",   label: "Aceptado" },
            { status: "in_transit", label: "En camino" },
            { status: "picked_up",  label: "Llegado" },
            { status: "delivered",  label: "Finalizado" },
          ].map((step, i, arr) => {
            const statuses = ["accepted", "in_transit", "picked_up", "delivered"];
            const currentIdx = statuses.indexOf(job.status);
            const stepIdx = statuses.indexOf(step.status);
            const done = stepIdx <= currentIdx;
            return (
              <div key={step.status} className="flex-1 flex flex-col items-center gap-1">
                <div className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-bold transition-colors ${done ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                  {stepIdx < currentIdx ? "✓" : i + 1}
                </div>
                <span className={`text-xs text-center ${done ? "text-primary font-medium" : "text-muted-foreground"}`}>{step.label}</span>
                {i < arr.length - 1 && (
                  <div className="hidden" />
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Mapa con mi ruta + ETA + navegación (solo durante el servicio) */}
      {!isFinished && targetCoords && (() => {
        const arriving = myPos && distanceKm(myPos, targetCoords) < 0.12;
        const gmapsUrl = `https://www.google.com/maps/dir/?api=1&destination=${targetCoords.lat},${targetCoords.lng}&travelmode=driving`;
        const wazeUrl = `https://waze.com/ul?ll=${targetCoords.lat},${targetCoords.lng}&navigate=yes`;
        return (
          <div className="space-y-3">
            {arriving ? (
              <div className="bg-emerald-50 rounded-2xl border-2 border-emerald-300 p-4 flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-500 flex items-center justify-center text-lg flex-shrink-0 animate-pulse">📍</div>
                <p className="font-display font-bold text-emerald-800 leading-tight">
                  Estás llegando a {targetCoords.label}
                </p>
              </div>
            ) : eta ? (
              <div className="bg-primary/5 rounded-2xl border-2 border-primary/20 p-4 flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-primary flex items-center justify-center text-lg flex-shrink-0">🧭</div>
                <div>
                  <p className="font-display font-bold text-foreground leading-tight">
                    Llegas a {eta.label} en ~{eta.minutes} min
                    <span className="text-primary"> · {format(addMinutes(new Date(), eta.minutes), "HH:mm")}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">{eta.km} km por carretera · se actualiza con tu GPS</p>
                </div>
              </div>
            ) : null}

            <DriverTrackingMap
              driverLocation={myPos}
              originLat={["accepted", "in_transit"].includes(job.status) ? targetCoords.lat : job.origin_lat}
              originLng={["accepted", "in_transit"].includes(job.status) ? targetCoords.lng : job.origin_lng}
              destLat={job.status === "picked_up" ? targetCoords.lat : job.destination_lat}
              destLng={job.status === "picked_up" ? targetCoords.lng : job.destination_lng}
              route={eta?.coords}
              height={260}
              badge={`Tu ruta hacia ${targetCoords.label}`}
            />

            {/* Navegación con la app del móvil (deep links gratis) */}
            <div className="grid grid-cols-2 gap-3">
              <a href={gmapsUrl} target="_blank" rel="noopener noreferrer">
                <Button variant="outline" className="w-full rounded-xl gap-2 h-11">
                  <Navigation className="w-4 h-4 text-primary" /> Google Maps
                </Button>
              </a>
              <a href={wazeUrl} target="_blank" rel="noopener noreferrer">
                <Button variant="outline" className="w-full rounded-xl gap-2 h-11">
                  <Navigation className="w-4 h-4 text-sky-500" /> Waze
                </Button>
              </a>
            </div>
          </div>
        );
      })()}

      {/* CÓMO SE COBRA. Igual que en la app: sin esto, el conductor podía pedir
          en efectivo un servicio ya pagado con tarjeta, o irse sin cobrar. */}
      {!["delivered", "cancelled"].includes(job.status) && (() => {
        // Efectivo y Bizum se cobran EN MANO y los confirma el conductor;
        // la tarjeta la confirma Stripe.
        // Bizum a ClicyVoy (0036): no se cobra en mano; ClicyVoy paga su parte.
        const inHand = isCashLike(job, bizum);
        const bizumPlatform = bizumToPlatform(job, bizum);
        const paid = job.payment_status === "paid";
        const amount = Number(job.final_price || job.estimated_price || 0).toFixed(2);
        return (
          <div
            className={`rounded-2xl border p-5 flex items-center gap-3 ${
              paid
                ? "bg-emerald-50 border-emerald-200"
                : inHand
                  ? "bg-amber-50 border-amber-200"
                  : "bg-primary/5 border-primary/20"
            }`}
          >
            <div className="flex-1">
              <p className="font-heading font-semibold text-foreground">
                {bizumPlatform
                  ? paid
                    ? "Bizum recibido por ClicyVoy"
                    : "El cliente paga por Bizum a ClicyVoy: no cobres en mano"
                  : paid
                  ? inHand
                    ? "Cobro ya confirmado"
                    : "Ya pagado con tarjeta"
                  : job.payment_method === "cash"
                    ? `Cobra ${amount} € en efectivo`
                    : job.payment_method === "bizum"
                      ? `Cobra ${amount} € por Bizum`
                      : "Pago con tarjeta pendiente"}
              </p>
              <p className="text-sm text-muted-foreground">
                {bizumPlatform
                  ? paid
                    ? "ClicyVoy ya ha recibido el Bizum. Te paga tu parte como con tarjeta."
                    : "El cliente paga el Bizum al número de ClicyVoy. Te pagamos tu parte como con tarjeta."
                  : paid
                  ? "No le cobres nada más al cliente."
                  : job.payment_method === "cash"
                    ? "En mano. Al terminar, confirma que lo tienes."
                    : job.payment_method === "bizum"
                      ? "A tu móvil, cuando acordéis: antes, durante o al terminar. Confírmalo al recibirlo."
                      : "Lo paga desde su app; no aceptes efectivo."}
              </p>
              {/* En mano el conductor cobra el bruto y debe la comisión. */}
              {inHand && !paid && (
                <p className="text-sm text-amber-900 mt-1">
                  Tu parte es {driverNetOf(job, tariffs).toFixed(2).replace(".", ",")} €; ClicyVoy descontará{" "}
                  {commissionOf(job, tariffs).toFixed(2).replace(".", ",")} € en la liquidación.
                </p>
              )}
            </div>
          </div>
        );
      })()}

      {/* Cobro en mano sin confirmar tras terminar: el recibo del cliente
          sigue en PENDIENTE hasta que el conductor confirme (decisión 31/08). */}
      {job.status === "delivered" &&
        isCashLike(job, bizum) &&
        job.payment_status !== "paid" && (
          <div className="rounded-2xl border p-5 bg-amber-50 border-amber-200 space-y-3">
            <p className="font-heading font-semibold text-foreground">Cobro pendiente de confirmar</p>
            <p className="text-sm text-muted-foreground">
              {Number(job.final_price || job.estimated_price || 0).toFixed(2)} €{" "}
              {job.payment_method === "bizum" ? "por Bizum" : "en efectivo"}. Hasta que lo
              confirmes, el recibo del cliente sale como PENDIENTE.
            </p>
            <Button
              className="rounded-xl"
              disabled={confirmCollectedMutation.isPending}
              onClick={() => confirmCollectedMutation.mutate()}
            >
              Ya lo he cobrado
            </Button>
          </div>
        )}

      {/* Route */}
      <div className="bg-card rounded-2xl border border-border p-5 space-y-3">
        <div className="flex items-start gap-3">
          <div className="w-3 h-3 rounded-full bg-primary mt-1 flex-shrink-0" />
          <div>
            <p className="text-xs text-muted-foreground">Recogida</p>
            <p className="text-sm font-medium text-foreground">{job.origin_address}</p>
          </div>
        </div>
        <div className="ml-1.5 border-l-2 border-dashed border-primary/30 h-3" />
        <div className="flex items-start gap-3">
          <div className="w-3 h-3 rounded-full bg-emerald-500 mt-1 flex-shrink-0" />
          <div>
            <p className="text-xs text-muted-foreground">Entrega</p>
            <p className="text-sm font-medium text-foreground">{job.destination_address}</p>
          </div>
        </div>
        <div className="pt-2 border-t border-border flex items-center justify-between">
          <div>
            <p className="text-xs text-muted-foreground">Vehículo</p>
            <p className="text-sm font-medium">
              {serviceSummary(job)}
            </p>
          </div>
          <div className="text-right">
            <DriverPay order={job} tariffs={tariffs} past={job.status === "delivered"} />
          </div>
        </div>
      </div>

      {/* Paradas, plantas sin ascensor, receptor y desglose: lo que el
          conductor necesita saber antes de bajarse de la furgoneta. */}
      <ServiceExtras order={job} />

      {/* Método de pago: le dice al conductor si tiene que cobrar o no */}
      {!isFinished && <PaymentInfo order={job} />}

      {/* Cargo */}
      {job.cargo_description && (
        <div className="bg-muted/50 rounded-2xl p-4">
          <div className="flex items-start gap-2">
            <Package className="w-4 h-4 mt-0.5 text-muted-foreground flex-shrink-0" />
            <p className="text-sm text-foreground">{job.cargo_description}</p>
          </div>
          {job.cargo_photos?.length > 0 && (
            <div className="mt-3">
              <PhotoLightbox photos={job.cargo_photos} />
            </div>
          )}
        </div>
      )}

      {/* Compra en tienda: autorización del cliente para recoger en su nombre
          (0034). Solo el conductor asignado, con el trabajo en curso. */}
      {!isFinished && job.driver_id === user?.id && <PickupAuthorizationCard order={job} mode="driver" />}

      {/* Ayuda solicitada por el cliente (aceptada al tomar el trabajo) */}
      {job.needs_help && (
        <div className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <span className="flex-shrink-0">🤝</span>
          <div>
            <p className="font-semibold text-amber-800">El cliente pide ayuda</p>
            <p className="text-amber-700">{job.help_description}</p>
          </div>
        </div>
      )}

      {/* Cierre del servicio. En los envíos de paquete y las entregas para
          tiendas no hay botón de "finalizado": se cierra con la firma. */}
      {nextStep && !isFinished && (
        nextStep.phase === "finish" && job.signature_required ? (
          <div ref={revealSignature} className="scroll-mt-20">
            <SignaturePad
              defaultName={job.recipient_name || ""}
              submitting={deliverWithSignatureMutation.isPending}
              onConfirm={(payload) => deliverWithSignatureMutation.mutate(payload)}
            />
          </div>
        ) : (
          <Button
            className={`w-full h-14 rounded-2xl text-base font-semibold gap-2 text-white ${nextStep.color}`}
            onClick={() => advanceMutation.mutate(nextStep.phase)}
            disabled={advanceMutation.isPending}
          >
            {advanceMutation.isPending ? <Loader2 className="w-5 h-5 animate-spin" /> : <nextStep.icon className="w-5 h-5" />}
            {nextStep.label}
          </Button>
        )
      )}

      {deliverWithSignatureMutation.isError && (
        <p className="text-sm text-destructive text-center">
          No se pudo guardar la firma. Comprueba tu conexión e inténtalo de nuevo.
        </p>
      )}

      {/* Cancelar antes de recoger: el pedido se libera con motivo */}
      {["accepted", "in_transit"].includes(job.status) && (
        <div className="space-y-3">
          {!showCancel ? (
            <button
              className="w-full text-center text-sm text-muted-foreground underline hover:text-destructive"
              onClick={() => setShowCancel(true)}
            >
              No puedo hacer este servicio
            </button>
          ) : (
            <div className="bg-card rounded-2xl border border-destructive/30 p-5 space-y-3">
              <p className="font-semibold text-sm text-foreground">¿Por qué no puedes hacer este servicio?</p>
              <div className="space-y-2">
                {CANCEL_REASONS.map(reason => (
                  <button
                    key={reason}
                    type="button"
                    onClick={() => setCancelReason(reason)}
                    className={`w-full text-left p-3 rounded-xl border text-sm transition-colors ${cancelReason === reason ? "border-destructive bg-destructive/5 font-medium text-foreground" : "border-border text-muted-foreground hover:border-destructive/40"}`}
                  >
                    {reason}
                  </button>
                ))}
              </div>
              {cancelReason === "Otro" && (
                <Textarea
                  placeholder="Especifica el motivo…"
                  value={cancelNote}
                  onChange={e => setCancelNote(e.target.value)}
                  className="rounded-xl min-h-[70px]"
                />
              )}
              <p className="text-xs text-muted-foreground">
                El pedido volverá a la lista para otros conductores y la empresa recibirá tu motivo.
              </p>
              <div className="flex gap-2">
                <Button variant="outline" className="rounded-xl flex-1" onClick={() => { setShowCancel(false); setCancelReason(""); }}>
                  Volver
                </Button>
                <Button
                  variant="outline"
                  className="rounded-xl flex-1 border-destructive/40 text-destructive"
                  disabled={!cancelReason || (cancelReason === "Otro" && cancelNote.trim().length < 5) || releaseMutation.isPending}
                  onClick={() => releaseMutation.mutate()}
                >
                  {releaseMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4 mr-1" />}
                  Cancelar servicio
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {isFinished && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 text-center">
          <CheckCircle className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
          <p className="font-semibold text-emerald-800">¡Servicio completado!</p>
          <p className="text-sm text-emerald-600 mt-1">El cliente ha sido notificado.</p>
        </div>
      )}

      {/* Opinión del conductor al finalizar */}
      {job.status === "delivered" && !fbSent && !job.driver_feedback_tags && !job.driver_feedback_text && (
        <div className="bg-card rounded-2xl border border-border p-5 space-y-3">
          <p className="font-semibold text-sm text-foreground">¿Cómo fue el servicio? <span className="text-muted-foreground font-normal">(opcional)</span></p>
          <div className="flex gap-2 flex-wrap">
            {FEEDBACK_TAGS.map(tag => (
              <button
                key={tag}
                type="button"
                onClick={() => toggleFbTag(tag)}
                className={`px-3 h-9 rounded-full border text-sm transition-colors ${fbTags.includes(tag) ? "border-primary bg-primary/10 text-primary font-medium" : "border-border text-muted-foreground hover:border-primary/40"}`}
              >
                {tag}
              </button>
            ))}
          </div>
          <Textarea
            placeholder="Escribe lo que quieras contarle a la empresa sobre este servicio…"
            value={fbText}
            onChange={e => setFbText(e.target.value)}
            className="rounded-xl min-h-[80px]"
          />
          <Button
            className="w-full rounded-xl gap-2"
            disabled={(fbTags.length === 0 && !fbText.trim()) || feedbackMutation.isPending}
            onClick={() => feedbackMutation.mutate()}
          >
            {feedbackMutation.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            Enviar opinión
          </Button>
        </div>
      )}
      {job.status === "delivered" && (fbSent || job.driver_feedback_tags || job.driver_feedback_text) && (
        <div className="bg-card rounded-2xl border border-border p-4 text-center text-sm text-muted-foreground">
          💬 Gracias por tu opinión — la empresa la ha recibido.
        </div>
      )}

      {/* Chat */}
      <div className="bg-card rounded-2xl border border-border overflow-hidden">
        <div className="p-4 border-b border-border flex items-center gap-2">
          <MessageCircle className="w-4 h-4 text-primary" />
          <span className="font-semibold text-sm text-foreground">Chat con el cliente</span>
        </div>
        <div ref={chatBoxRef} className="h-52 overflow-y-auto p-4 space-y-3">
          {messages.length === 0 && (
            <p className="text-center text-xs text-muted-foreground pt-8">Aún no hay mensajes</p>
          )}
          {messages.map(msg => (
            <div key={msg.id} className={`flex ${msg.sender_role === "driver" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[75%] rounded-2xl px-4 py-2 text-sm ${
                msg.sender_role === "driver"
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-foreground"
              }`}>
                {/* Fotos enviadas desde la app (chat_messages.image_url) */}
                {msg.image_url && (
                  <a href={msg.image_url} target="_blank" rel="noreferrer">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={msg.image_url} alt="Foto del chat" className="rounded-xl max-h-40 mb-1" />
                  </a>
                )}
                {msg.message !== "📷 Foto" && msg.message}
              </div>
            </div>
          ))}
        </div>
        <div className="p-3 border-t border-border flex gap-2">
          <Input
            placeholder="Escribe un mensaje..."
            value={message}
            onChange={e => setMessage(e.target.value)}
            onKeyDown={e => e.key === "Enter" && message.trim() && !sendMutation.isPending && sendMutation.mutate(message)}
            className="rounded-xl"
          />
          <Button
            size="icon"
            className="rounded-xl flex-shrink-0"
            disabled={!message.trim() || sendMutation.isPending}
            onClick={() => sendMutation.mutate(message)}
          >
            <Send className="w-4 h-4" />
          </Button>
        </div>
      </div>

      {/* Incidencias: también el conductor puede reportar un problema */}
      <ReportIncidentButton order={job} user={user} />
    </div>
  );
}
