"use client";

import { useAuth } from "@/lib/AuthContext";
import { base44 } from "@/api/base44Client";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import AppBanner from "@/components/common/AppBanner";
import PaymentInfo from "@/components/common/PaymentInfo";
import { serviceSummary, useTariffs } from "@/lib/tariffs";
import { acceptGrossOf, commissionPctOf, netFromGross } from "@/lib/commission";
import DriverPay from "@/components/driver/DriverPay";
import { Check, MapPin, Package, Loader2 } from "lucide-react";
import PhotoLightbox from "@/components/common/PhotoLightbox";
import { motion } from "framer-motion";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { supabase } from "@/lib/entities";
import { fetchMyDriverProfile, isDriverProfileIncomplete } from "@/lib/driverProfile";
import { toast } from "@/components/ui/use-toast";
import { serviceOf } from "@/lib/services";
import { useState } from "react";
import { ACTIVE_STATUSES, overlappingJobs, plannedStartOf } from "@/lib/activeJobs";

export default function DriverRequests() {
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const tariffs = useTariffs();
  // Lo que cobra el conductor si acepta un pedido libre (neto con la comisión vigente).
  const netIfAccepted = (req) => netFromGross(acceptGrossOf(req), commissionPctOf(req, tariffs));
  const eur = (n) => `${Number(n || 0).toFixed(2).replace(".", ",")} €`;
  // Negociación (migración 0014): pedido con precio propuesto por el cliente.
  const [counterFor, setCounterFor] = useState(null); // id del pedido con el form abierto
  const [counterAmount, setCounterAmount] = useState("");
  const [counterMessage, setCounterMessage] = useState("");

  const { data: allRequests = [], isLoading } = useQuery({
    queryKey: ["pending-requests"],
    queryFn: () => base44.entities.TransportRequest.filter({ status: "pending" }, "-created_date", 20),
    refetchInterval: 10000,
  });

  // fetchMyDriverProfile LANZA si la consulta falla: un fallo no es "sin
  // perfil". isPending = aún sin respuesta buena ni mala.
  const {
    data: profile,
    isPending: profileLoading,
    isError: profileError,
    isFetching: profileFetching,
    refetch: refetchProfile,
  } = useQuery({
    queryKey: ["driver-profile", user?.id],
    queryFn: () => fetchMyDriverProfile(user),
    enabled: !!user?.id,
    retry: 2,
  });

  // Pedidos que este conductor descartó («No me interesa»): fuera de SU lista,
  // vivos para los demás. La RLS limita la consulta a los suyos.
  const { data: dismissals = [] } = useQuery({
    queryKey: ["driver-dismissals", user?.id],
    queryFn: async () => {
      const { data } = await supabase.from("driver_dismissals").select("request_id");
      return data || [];
    },
    enabled: !!user?.id,
  });
  const dismissedIds = new Set(dismissals.map(d => d.request_id));

  const dismissMutation = useMutation({
    mutationFn: async (requestId) => {
      const { error } = await supabase
        .from("driver_dismissals")
        .insert({ driver_id: user.id, request_id: requestId });
      if (error && !String(error.message || "").includes("duplicate")) throw error;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["driver-dismissals"] }),
  });

  // Reparto por tamaño: un furgón grande puede con todo; los pedidos de
  // furgoneta grande solo los ven conductores con furgón grande. Los envíos de
  // paquete (máx. 30 kg) los ve cualquier conductor: caben en cualquier vehículo.
  const myVehicle = profile?.vehicle_type;
  // Filtro de tipos de servicio del perfil (null/vacío = todos), igual que la
  // app y que los avisos push.
  const wantedServices =
    Array.isArray(profile?.service_keys) && profile.service_keys.length
      ? new Set(profile.service_keys)
      : null;
  // `vehicle_type` lo fija el servidor según el servicio: 'large' solo en mini
  // mudanza y null en los envíos de paquete, que caben en cualquier furgoneta.
  const requests = allRequests.filter(
    r =>
      (r.vehicle_type !== "large" || myVehicle === "large") &&
      !dismissedIds.has(r.id) &&
      (!wantedServices || wantedServices.has(serviceOf(r).key)),
  );
  const isUnavailable = profile?.is_available === false;

  // Mis contraofertas vivas, para mostrar "enviada, esperando respuesta".
  const { data: myOffers = [] } = useQuery({
    queryKey: ["my-price-offers", user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("price_offers")
        .select("id, request_id, amount, status")
        .eq("driver_id", user.id)
        .eq("status", "pending");
      return data || [];
    },
    enabled: !!user?.id,
    refetchInterval: 10000,
  });
  const myOfferFor = (requestId) => myOffers.find(o => o.request_id === requestId);

  // Mis servicios vivos: los programados no impiden aceptar otros, pero si el
  // nuevo cae a menos de 2 h de uno mío se avisa antes (sin impedirlo).
  const { data: myJobs = [] } = useQuery({
    queryKey: ["my-live-jobs", user?.id],
    queryFn: async () => {
      const { data } = await supabase
        .from("transport_requests")
        .select("id, status, origin_address, destination_address, scheduled_at, agreed_start_at, agreed_start_status")
        .eq("driver_id", user.id)
        .in("status", ACTIVE_STATUSES)
        .limit(20);
      return data || [];
    },
    enabled: !!user?.id,
    refetchInterval: 30000,
  });
  const okToAccept = (req) => {
    const clashes = overlappingJobs(req, myJobs);
    if (!clashes.length) return true;
    const lines = clashes
      .slice(0, 3)
      .map(job => {
        const at = plannedStartOf(job);
        const when = at && job.status === "accepted"
          ? at.toLocaleString("es-ES", { weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })
          : "en curso ahora";
        return `· ${when}: ${job.origin_address || "recogida"} → ${job.destination_address || "entrega"}`;
      })
      .join("\n");
    return window.confirm(
      `Este pedido queda a menos de 2 horas de otro servicio tuyo:\n${lines}\n\n¿Aceptarlo igualmente?`,
    );
  };

  // El conductor acepta el precio que propuso el cliente (RPC: fija el
  // final_price pactado, cosa que un update directo no puede por el trigger).
  const acceptAtClientPrice = useMutation({
    mutationFn: async (requestId) => {
      const { data, error } = await supabase.rpc("accept_at_client_price", {
        p_request_id: requestId,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (req) => {
      queryClient.invalidateQueries({ queryKey: ["pending-requests"] });
      router.push(`/driver/job/${req.id}`);
    },
    onError: (err) => {
      toast({ title: "No se pudo aceptar", description: err.message, variant: "destructive" });
      queryClient.invalidateQueries({ queryKey: ["pending-requests"] });
    },
  });

  const makeOffer = useMutation({
    mutationFn: async ({ requestId, amount, message }) => {
      const { data, error } = await supabase.rpc("make_price_offer", {
        p_request_id: requestId,
        p_amount: Number(amount),
        p_message: message || null,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: (offer) => {
      toast({ title: "Contraoferta enviada", description: "El cliente la verá al momento." });
      setCounterFor(null);
      setCounterAmount("");
      setCounterMessage("");
      queryClient.invalidateQueries({ queryKey: ["my-price-offers"] });
      // Push al cliente (no bloquea: sin Firebase aún, cae en silencio).
      if (offer?.id) {
        supabase.functions
          .invoke("send-push", {
            body: { mode: "price_offer", order_id: offer.request_id, offer_id: offer.id },
          })
          .catch(() => {});
      }
    },
    onError: (err) => {
      toast({ title: "No se pudo enviar", description: err.message, variant: "destructive" });
    },
  });

  const acceptMutation = useMutation({
    mutationFn: async (requestId) => {
      // Update condicionado: solo acepta si el pedido sigue pendiente.
      // Si otro conductor lo aceptó antes, el array devuelto viene vacío.
      const { data: updated, error } = await supabase
        .from("transport_requests")
        .update({
          status: "accepted",
          driver_id: user?.id,
          // Nombre del PERFIL de conductor primero: en cuentas invitadas por
          // email profiles.full_name está vacío y user.full_name cae al email
          // — el cliente veía el correo del conductor como nombre.
          driver_name: profile?.full_name || user?.full_name || "Conductor",
          accepted_at: new Date().toISOString(),
        })
        .eq("id", requestId)
        .eq("status", "pending")
        .select();
      if (error) throw error;
      if (!updated || updated.length === 0) {
        return { requestId, alreadyTaken: true };
      }

      // Obtener datos del pedido para el email
      const req = requests.find(r => r.id === requestId);
      if (req && user?.email) {
        const service = serviceOf(req);
        const stops = (req.stops || []).filter(s => s?.address);
        // El email es informativo: si falla, el servicio ya está aceptado
        await base44.integrations.Core.SendEmail({
          to: user.email,
          from_name: "ClicyVoy",
          subject: `${service.emoji} Nuevo servicio asignado · ${service.label}`,
          body: `Hola ${user?.full_name?.split(" ")[0] || "conductor"},\n\nSe te ha asignado un nuevo servicio.\n\n${service.emoji} ${serviceSummary(req)}\n📍 Recogida: ${req.origin_address}\n${stops.map((s, i) => `🔸 Parada ${i + 1}: ${s.address}\n`).join("")}🏁 Entrega: ${req.destination_address}\n💶 Cobras: ${eur(netIfAccepted(req))} (el cliente paga ${eur(acceptGrossOf(req))})${req.needs_help ? "\n🤝 Ayuda del conductor contratada" : ""}${req.signature_required ? "\n✍️ Firma del receptor obligatoria" : ""}${req.cargo_description ? `\n📦 Contenido: ${req.cargo_description}` : ""}${req.distance_km ? `\n📏 Distancia: ${req.distance_km} km` : ""}\n\nAccede a la app para ver todos los detalles y gestionar el servicio.\n\n¡Mucho éxito!\nEl equipo de ClicyVoy`,
        }).catch(() => {});
      }

      return { requestId, alreadyTaken: false };
    },
    onSuccess: ({ requestId, alreadyTaken }) => {
      if (alreadyTaken) {
        toast({
          title: "Otro conductor ya ha aceptado este servicio",
          variant: "destructive",
        });
        queryClient.invalidateQueries({ queryKey: ["pending-requests"] });
        return;
      }
      queryClient.invalidateQueries({ queryKey: ["pending-requests"] });
      queryClient.invalidateQueries({ queryKey: ["driver-jobs"] });
      router.push(`/driver/job/${requestId}`);
    },
    onError: () => {
      toast({
        title: "No se pudo aceptar el servicio",
        description: "Inténtalo de nuevo en unos segundos.",
        variant: "destructive",
      });
    },
  });

  if (isLoading || profileLoading) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
      </div>
    );
  }

  // La lectura del perfil falló y no hay uno anterior: reintentar en vez de
  // pedirle que complete un perfil que ya tiene.
  if (profileError && profile === undefined) {
    return (
      <div className="text-center py-16 space-y-4 max-w-md mx-auto">
        <div className="text-6xl">📡</div>
        <h2 className="text-xl font-display font-bold text-foreground">No se pudo cargar tu perfil</h2>
        <p className="text-muted-foreground text-sm leading-relaxed">
          Revisa tu conexión e inténtalo de nuevo. Tus datos siguen guardados.
        </p>
        <Button className="rounded-xl h-12 gap-2 px-6" onClick={() => refetchProfile()} disabled={profileFetching}>
          {profileFetching ? "Reintentando…" : "Reintentar"}
        </Button>
      </div>
    );
  }

  // Gate: sin perfil o con perfil incompleto no se ven ni aceptan trabajos
  if (!profile || isDriverProfileIncomplete(profile)) {
    return (
      <div className="text-center py-16 space-y-4 max-w-md mx-auto">
        <div className="text-6xl">📋</div>
        <h2 className="text-xl font-display font-bold text-foreground">
          Completa tu perfil para ver y aceptar trabajos
        </h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Necesitas subir toda la documentación requerida antes de poder recibir servicios.
        </p>
        <Link href="/driver/profile">
          <Button className="rounded-xl gap-2">Completar mi perfil →</Button>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-display font-bold text-foreground">Solicitudes disponibles</h1>
        <p className="text-sm text-muted-foreground mt-1">
          {requests.length} solicitudes pendientes cerca de ti
        </p>
      </div>

      {isUnavailable && (
        <div className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <span className="flex-shrink-0">⚠️</span>
          <p className="text-amber-800 font-medium">
            Estás en modo No disponible: actívate en el panel para aceptar trabajos
          </p>
        </div>
      )}

      {/* Perfil aún sin verificar: la RLS no le enseña pedidos pendientes y sin
          este aviso solo veía una lista vacía sin explicación. */}
      {profile.status === "pending_verification" && (
        <div className="flex items-start gap-2 text-sm bg-amber-50 border border-amber-200 rounded-2xl p-4">
          <span className="flex-shrink-0">🕐</span>
          <p className="text-amber-800 font-medium">
            Tu perfil está en revisión por el equipo de ClicyVoy. Verás las solicitudes disponibles en cuanto quede aprobado.
          </p>
        </div>
      )}
      {profile.status === "suspended" && (
        <div className="flex items-start gap-2 text-sm bg-red-50 border border-red-200 rounded-2xl p-4">
          <span className="flex-shrink-0">⛔</span>
          <p className="text-red-800 font-medium">
            Tu perfil está suspendido: no recibirás solicitudes hasta que ClicyVoy lo reactive. Contacta con la empresa para aclararlo.
          </p>
        </div>
      )}

      {requests.length === 0 ? (
        <div className="text-center py-16">
          <div className="text-5xl mb-4">📋</div>
          <p className="text-muted-foreground">No hay solicitudes disponibles ahora</p>
          <p className="text-sm text-muted-foreground">Se actualizan automáticamente cada 10 segundos</p>
        </div>
      ) : (
        <div className="space-y-4">
          {requests.map((req, i) => (
            <motion.div
              key={req.id}
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.05 }}
              className="bg-card rounded-2xl border border-border p-5 hover:shadow-md transition-shadow"
            >
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-2xl">{serviceOf(req).emoji}</span>
                  <span className="font-semibold text-foreground">{serviceSummary(req)}</span>
                  {/* Programado por el cliente: el servidor no deja salir antes
                      de esa hora sin su autorización. */}
                  {req.scheduled_at && (
                    <span className="text-xs font-medium text-primary bg-primary/10 rounded-full px-2.5 py-1">
                      📅 {new Date(req.scheduled_at).toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    </span>
                  )}
                </div>
                {/* El conductor ve lo que cobra ÉL; el bruto, en pequeño. */}
                <div className="text-right">
                  <DriverPay order={req} tariffs={tariffs} gross={acceptGrossOf(req)} cashNote />
                  {req.proposed_price != null && (
                    <p className="text-[11px] text-muted-foreground">precio que ofrece el cliente</p>
                  )}
                </div>
              </div>

              <div className="space-y-2 mb-3">
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-2.5 h-2.5 rounded-full bg-primary flex-shrink-0" />
                  <span className="text-foreground">{req.origin_address}</span>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 flex-shrink-0" />
                  <span className="text-muted-foreground">{req.destination_address}</span>
                </div>
              </div>

              <div className="mb-3">
                <PaymentInfo order={req} variant="compact" />
              </div>

              {req.cargo_description && (
                <div className="flex items-start gap-2 text-sm text-muted-foreground mb-3 bg-muted/50 rounded-xl p-3">
                  <Package className="w-4 h-4 mt-0.5 flex-shrink-0" />
                  <span>{req.cargo_description}</span>
                </div>
              )}

              {/* El cliente pide ayuda: el conductor lo ve ANTES de aceptar y decide */}
              {req.needs_help && (
                <div className="flex items-start gap-2 text-sm mb-3 bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <span className="flex-shrink-0">🤝</span>
                  <div>
                    <p className="font-semibold text-amber-800">Pide ayuda del conductor</p>
                    <p className="text-amber-700">{req.help_description}</p>
                  </div>
                </div>
              )}

              {req.distance_km && (
                <p className="text-xs text-muted-foreground mb-3">
                  📏 {req.distance_km} km · {req.helpers_count > 0 ? `${req.helpers_count} ayudantes · ` : ""}
                  {req.insurance_selected ? "🛡️ Asegurado" : ""}
                </p>
              )}

              {req.cargo_photos?.length > 0 && (
                <div className="mb-3">
                  <PhotoLightbox photos={req.cargo_photos} />
                </div>
              )}

              {req.proposed_price == null ? (
                /* Sin negociación: flujo clásico intacto */
                <div className="flex gap-2">
                  <Button
                    className="flex-1 rounded-xl gap-2"
                    onClick={() => okToAccept(req) && acceptMutation.mutate(req.id)}
                    disabled={acceptMutation.isPending || isUnavailable}
                  >
                    <Check className="w-4 h-4" /> Aceptar servicio
                  </Button>
                </div>
              ) : (
                /* Con precio propuesto: aceptar sí, pero CONTRAOFERTAR vive en
                   la app (decisión 27/08). El banner lleva a descargarla. */
                <div className="space-y-2">
                  <Button
                    className="w-full rounded-xl gap-2"
                    onClick={() => okToAccept(req) && acceptAtClientPrice.mutate(req.id)}
                    disabled={acceptAtClientPrice.isPending || isUnavailable}
                  >
                    <Check className="w-4 h-4" /> Aceptar · cobras {eur(netIfAccepted(req))}
                  </Button>
                  <AppBanner text="¿Quieres contraofertar otro precio?" />
                </div>
              )}

              {/* Descartar es PERSONAL: se lo quita de SU lista, el pedido
                  sigue vivo para el resto de conductores. */}
              <button
                type="button"
                className="w-full mt-2 py-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
                onClick={() => dismissMutation.mutate(req.id)}
                disabled={dismissMutation.isPending}
              >
                No me interesa · ocultar
              </button>
            </motion.div>
          ))}
        </div>
      )}
    </div>
  );
}
