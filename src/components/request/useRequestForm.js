"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { base44 } from "@/api/base44Client";
import { supabase } from "@/lib/entities";
import { toast } from "@/components/ui/use-toast";
import { SERVICES } from "@/lib/services";
import { useTariffs, quoteRequest, weightsForZone, MAX_STOPS } from "@/lib/tariffs";
import { MAX_FLOORS } from "@/lib/pricing";
import { geocodeAlbacete, fetchRouteEta } from "@/lib/eta";
import { isInZone, postalCodeError } from "@/lib/zones";

/**
 * Estado, validación, precio y envío del asistente de solicitud.
 *
 * Lo comparten el asistente del hero, el de invitado y el del cliente
 * autenticado: son tres presentaciones del mismo pedido y antes vivían
 * duplicados en tres archivos que se desincronizaban.
 */

const emptyForm = (draft = {}) => ({
  service: draft.service || "porte",
  destination_zone: draft.destination_zone || "albacete",
  // Solo el envío de paquetes puede recoger fuera de la capital (01/09).
  origin_zone: draft.origin_zone || "albacete",
  client_name: draft.client_name || "",
  client_phone: draft.client_phone || "",
  origin_address: draft.origin_address || "",
  destination_address: draft.destination_address || "",
  stops: [],
  cargo_description: "",
  items_count: 1,
  needs_help: false,
  help_description: "",
  origin_has_lift: null,
  origin_floors: 1,
  destination_has_lift: null,
  destination_floors: 1,
  package_weight: "",
  extra_hours: 0,
  recipient_name: "",
  recipient_phone: "",
  payment_method: draft.payment_method || "cash",
  notes: "",
  distance_km: 0,
  // Negociación (solo con cuenta): precio propuesto por el cliente, opcional.
  proposed_price: "",
});

/** Clave de una pareja recogida-entrega, para saber a qué ruta va una distancia. */
const routeKey = (origin, destination) => `${origin || ""}|${destination || ""}`;

export function useRequestForm({ draft = {}, requireName = true, guest = true } = {}) {
  const tariffs = useTariffs();
  const [form, setForm] = useState(() => emptyForm(draft));
  const [photos, setPhotos] = useState([]);
  const [acceptPortal, setAcceptPortal] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [uploading, setUploading] = useState(false);

  const service = SERVICES[form.service] || SERVICES.porte;
  const quote = useMemo(() => quoteRequest(tariffs, form), [tariffs, form]);

  const update = useCallback((field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  }, []);

  /**
   * Cambiar de servicio limpia lo que ya no aplica: si no, un pedido que empezó
   * como mini mudanza podía acabar cobrando paradas siendo un porte.
   */
  const setService = useCallback((key) => {
    const next = SERVICES[key];
    if (!next) return;
    setForm((prev) => ({
      ...prev,
      service: key,
      destination_zone: next.hasZones ? prev.destination_zone : "albacete",
      origin_zone: next.hasZones ? prev.origin_zone : "albacete",
      stops: next.hasStops ? prev.stops : [],
      extra_hours: next.hasExtraHours ? prev.extra_hours : 0,
      needs_help: next.hasHelp ? prev.needs_help : false,
      help_description: next.hasHelp ? prev.help_description : "",
      origin_has_lift: next.hasAccess ? prev.origin_has_lift : null,
      destination_has_lift: next.hasAccess ? prev.destination_has_lift : null,
      package_weight: next.hasWeights ? prev.package_weight : "",
      items_count: next.hasItemsLimit ? prev.items_count : null,
      recipient_name: next.needsRecipient ? prev.recipient_name : "",
      recipient_phone: next.needsRecipient ? prev.recipient_phone : "",
    }));
    setAcceptPortal(false);
  }, []);

  /**
   * Ruta del envío de paquetes: dentro de Albacete, Albacete → Villarrobledo o
   * Villarrobledo → Albacete (01/09). Villarrobledo solo tiene un tramo de
   * peso, así que cambiar de ruta reinicia el peso y las direcciones.
   */
  const setRoute = useCallback((originZone, destinationZone) => {
    const intercity = originZone === "villarrobledo" || destinationZone === "villarrobledo";
    setForm((prev) => ({
      ...prev,
      origin_zone: originZone,
      destination_zone: destinationZone,
      origin_address: prev.origin_zone === originZone ? prev.origin_address : "",
      destination_address: prev.destination_zone === destinationZone ? prev.destination_address : "",
      package_weight: intercity ? "vr_light" : "",
    }));
  }, []);

  /** Compatibilidad: solo cambia la entrega (recogida en Albacete). */
  const setZone = useCallback((zone) => setRoute("albacete", zone), [setRoute]);

  // --- Paradas intermedias -------------------------------------------------
  const addStop = useCallback(() => {
    setForm((prev) =>
      prev.stops.length >= MAX_STOPS ? prev : { ...prev, stops: [...prev.stops, { address: "" }] },
    );
  }, []);

  const updateStop = useCallback((index, address) => {
    setForm((prev) => ({
      ...prev,
      stops: prev.stops.map((s, i) => (i === index ? { ...s, address } : s)),
    }));
  }, []);

  const removeStop = useCallback((index) => {
    setForm((prev) => ({ ...prev, stops: prev.stops.filter((_, i) => i !== index) }));
  }, []);

  // --- Fotos ---------------------------------------------------------------
  const uploadPhotos = useCallback(async (event) => {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    setUploading(true);
    try {
      for (const file of files) {
        const { file_url } = await base44.integrations.Core.UploadFile({ file });
        setPhotos((prev) => [...prev, file_url]);
      }
    } catch (err) {
      console.error("Error al subir la foto:", err);
      toast({
        title: "Error al subir la foto",
        description: "No se pudo subir la foto. Comprueba tu conexión e inténtalo de nuevo.",
        variant: "destructive",
      });
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }, []);

  const removePhoto = useCallback((index) => {
    setPhotos((prev) => prev.filter((_, i) => i !== index));
  }, []);

  // --- Direcciones y ruta --------------------------------------------------
  const destinationZoneKey = service.hasZones ? form.destination_zone : "albacete";
  const originZoneKey = service.hasZones ? form.origin_zone : "albacete";
  // Villarrobledo en cualquiera de los dos sentidos: un único tramo de peso.
  const intercity = originZoneKey === "villarrobledo" || destinationZoneKey === "villarrobledo";

  const addressErrors = useMemo(
    () => ({
      origin: postalCodeError(form.origin_address, originZoneKey),
      destination: postalCodeError(form.destination_address, destinationZoneKey),
      stops: form.stops.map((s) => postalCodeError(s.address, "albacete")),
    }),
    [form.origin_address, form.destination_address, form.stops, originZoneKey, destinationZoneKey],
  );

  // Última geocodificación de cada punta, con el texto al que pertenece:
  // { address, lat, lng }. La web no tiene autocompletado y nada borra las
  // coordenadas del formulario al editar el texto: se leen siempre de aquí, y
  // solo valen si el texto coincide (si no, volver al paso 1 y cambiar la
  // dirección dejaría las coordenadas de la anterior).
  const located = useRef({ origin: null, destination: null });
  // Igual con la distancia: { key: "recogida|entrega", km } del último cálculo.
  const routed = useRef(null);

  /** Coordenadas de una punta solo si corresponden al texto actual. */
  const knownCoords = useCallback((which, address) => {
    const hit = located.current[which];
    return hit && address && hit.address === address ? { lat: hit.lat, lng: hit.lng } : null;
  }, []);

  /**
   * Distancia y coordenadas reales por carretera (OSRM). Si falla la
   * geocodificación se guarda null y el pedido sigue: la distancia es
   * informativa, nunca decide el precio.
   */
  const computeRoute = useCallback(async () => {
    if (!form.origin_address && !form.destination_address) return null;
    // Cada punta por su cuenta: si una no se puede ubicar, la otra NO se
    // pierde (sin coordenadas el mapa del conductor no tiene a dónde ir).
    // Las que ya se calcularon para este mismo texto se reutilizan.
    const locate = async (which) => {
      const address = form[`${which}_address`];
      if (!address) return null;
      const known = knownCoords(which, address);
      if (known) return known;
      try {
        const coords = await geocodeAlbacete(address);
        if (coords) located.current[which] = { address, ...coords };
        return coords;
      } catch {
        return null;
      }
    };
    const [from, to] = await Promise.all([locate("origin"), locate("destination")]);
    if (!from && !to) return null;

    let km = null;
    if (from && to) {
      try {
        km = (await fetchRouteEta(from, to))?.km ?? null;
      } catch {
        km = null;
      }
      if (km) routed.current = { key: routeKey(form.origin_address, form.destination_address), km };
    }
    // Una punta que no se ubica queda en null: así no viajan coordenadas de
    // una dirección anterior con el texto nuevo.
    const patch = {
      distance_km: km,
      origin_lat: from?.lat ?? null,
      origin_lng: from?.lng ?? null,
      destination_lat: to?.lat ?? null,
      destination_lng: to?.lng ?? null,
    };
    setForm((prev) => ({ ...prev, ...patch }));
    return patch;
  }, [form, knownCoords]);

  // --- Validación por paso -------------------------------------------------
  /** @returns {{ok: boolean, reason: string}} motivo visible para el cliente. */
  const validateStep = useCallback(
    (step) => {
      const fail = (reason) => ({ ok: false, reason });

      if (step === 1) {
        if (requireName && !form.client_name.trim()) return fail("Indica tu nombre");
        if (!form.client_phone.trim()) return fail("Indica un teléfono de contacto");
        if (!isInZone(form.origin_address, originZoneKey))
          return fail(
            originZoneKey === "villarrobledo"
              ? "La recogida debe estar en Villarrobledo (02600)"
              : "La recogida debe estar en Albacete capital (02001–02008)",
          );
        if (!isInZone(form.destination_address, destinationZoneKey))
          return fail(
            destinationZoneKey === "villarrobledo"
              ? "La entrega debe estar en Villarrobledo (02600)"
              : "La entrega debe estar en Albacete capital (02001–02008)",
          );
        if (form.stops.some((s) => !isInZone(s.address, "albacete")))
          return fail("Completa las paradas con una dirección de Albacete capital");
        return { ok: true, reason: "" };
      }

      if (step === 2) {
        const min = service.key === "paquete" ? 5 : 10;
        if ((form.cargo_description || "").trim().length < min)
          return fail(`Describe la carga (mínimo ${min} caracteres)`);
        if (service.needsPhotos && photos.length === 0) return fail("Sube al menos 1 foto");
        if (service.hasHelp && form.needs_help) {
          if (form.help_description.trim().length < 5) return fail("Describe la ayuda que necesitas");
          if (form.origin_has_lift === null) return fail("Indica si hay ascensor en la recogida");
          if (form.destination_has_lift === null) return fail("Indica si hay ascensor en la entrega");
        }
        if (!service.hasHelp || !form.needs_help) {
          if (service.key !== "paquete" && service.key !== "porte_tienda" && !acceptPortal)
            return fail("Confirma que la recogida es a pie de calle");
        }
        if (!acceptTerms) return fail("Acepta los términos y la política de privacidad");
        return { ok: true, reason: "" };
      }

      if (step === 3) {
        if (service.hasWeights && !form.package_weight) return fail("Elige el peso del paquete");
        if (service.hasItemsLimit) {
          const n = Number(form.items_count) || 0;
          if (n < 1) return fail("Indica cuántos objetos transportas");
          if (n > service.maxItems)
            return fail(`Un porte admite hasta ${service.maxItems} objetos — elige mini mudanza`);
        }
        if (service.needsRecipient && !form.recipient_name.trim())
          return fail("Indica quién recibe el envío");
        return { ok: true, reason: "" };
      }

      return { ok: true, reason: "" };
    },
    [form, photos, service, acceptPortal, acceptTerms, requireName, originZoneKey, destinationZoneKey],
  );

  // --- Envío ---------------------------------------------------------------
  /**
   * Crea el pedido. El precio final lo fija el servidor (trigger
   * set_request_price); `quote` solo es lo que se enseñó al cliente.
   */
  const submit = useCallback(
    async ({ force = false, clientName } = {}) => {
      // Antes, si el paso 1 ya había calculado la ruta, el pedido se enviaba
      // SIN coordenadas. Ahora se recalcula si falta cualquier punta (o es de
      // otra dirección) o la distancia, y las coordenadas van siempre.
      const knownOrigin = knownCoords("origin", form.origin_address);
      const knownDestination = knownCoords("destination", form.destination_address);
      const knownKm =
        routed.current?.key === routeKey(form.origin_address, form.destination_address)
          ? routed.current.km
          : null;
      const needsRoute = !knownOrigin || !knownDestination || !knownKm;
      const route = needsRoute ? await computeRoute() : null;
      const payload = {
        client_name: clientName || form.client_name,
        client_phone: form.client_phone,
        service_type: form.service,
        destination_zone: destinationZoneKey,
        origin_zone: originZoneKey,
        origin_address: form.origin_address,
        destination_address: form.destination_address,
        stops: form.stops.filter((s) => s.address.trim()),
        cargo_description: form.cargo_description,
        cargo_photos: service.hasPhotos === false ? [] : photos,
        items_count: service.hasItemsLimit ? Number(form.items_count) || null : null,
        needs_help: service.hasHelp ? form.needs_help : false,
        help_description: service.hasHelp && form.needs_help ? form.help_description : null,
        origin_has_lift: service.hasAccess ? form.origin_has_lift : null,
        origin_floors: service.hasAccess ? Math.max(0, Math.min(MAX_FLOORS, Number(form.origin_floors) || 0)) : 0,
        destination_has_lift: service.hasAccess ? form.destination_has_lift : null,
        destination_floors: service.hasAccess ? Math.max(0, Math.min(MAX_FLOORS, Number(form.destination_floors) || 0)) : 0,
        extra_hours: service.hasExtraHours ? Number(form.extra_hours) || 0 : 0,
        package_weight: service.hasWeights ? form.package_weight : null,
        recipient_name: service.needsRecipient ? form.recipient_name : null,
        recipient_phone: service.needsRecipient ? form.recipient_phone : null,
        payment_method: form.payment_method,
        notes: form.notes || null,
        // La RPC de invitado ignora las claves que no conoce; el insert
        // autenticado la guarda y el servidor valida el suelo del 60%.
        ...(form.proposed_price ? { proposed_price: Number(form.proposed_price) } : {}),
        helpers_count: 0,
        status: "pending",
        payment_status: "pending",
        distance_km: (route ? route.distance_km : knownKm) || null,
        // Siempre las cuatro (la RPC de invitado también las guarda).
        origin_lat: route ? route.origin_lat : knownOrigin?.lat ?? null,
        origin_lng: route ? route.origin_lng : knownOrigin?.lng ?? null,
        destination_lat: route ? route.destination_lat : knownDestination?.lat ?? null,
        destination_lng: route ? route.destination_lng : knownDestination?.lng ?? null,
        // `force` solo lo entiende la RPC de invitado (salta el aviso de
        // duplicado). En un insert autenticado sería una columna inexistente.
        ...(guest && force ? { force: true } : {}),
      };

      const request = await base44.entities.TransportRequest.create(payload);

      // Aviso a admins y conductores compatibles: no debe bloquear el flujo.
      supabase.functions
        .invoke("send-email", { body: { mode: "new_request", order_id: request.id } })
        .catch(() => {});

      return request;
    },
    [form, photos, service, originZoneKey, destinationZoneKey, computeRoute, knownCoords, guest],
  );

  return {
    form,
    setForm,
    update,
    service,
    setService,
    setZone,
    setRoute,
    originZoneKey,
    tariffs,
    quote,
    photos,
    uploadPhotos,
    removePhoto,
    uploading,
    addStop,
    updateStop,
    removeStop,
    addressErrors,
    acceptPortal,
    setAcceptPortal,
    acceptTerms,
    setAcceptTerms,
    computeRoute,
    validateStep,
    submit,
    weightOptions: weightsForZone(intercity ? "villarrobledo" : "albacete"),
    destinationZoneKey,
  };
}
