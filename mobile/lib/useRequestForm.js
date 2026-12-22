import { useCallback, useEffect, useMemo, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { displayName } from "./displayName";
import { supabase } from "./supabase";
import { SERVICES } from "./services";
import { DEFAULT_TARIFFS, fetchTariffs, quoteRequest, weightsForZone, MAX_STOPS, MAX_FLOORS } from "./tariffs";
import { geocodeAlbacete, fetchRouteEta } from "./eta";
import { isInZone, postalCodeError } from "./zones";
import { uploadPhoto } from "./photos";
import { getDefaultPayment } from "./payment";

/**
 * Estado, validación, precio y envío del asistente de pedido en la app.
 *
 * Puerto de `src/components/request/useRequestForm.js`. Las REGLAS son las
 * mismas a propósito (zona, mínimos de descripción, fotos obligatorias, límite
 * de objetos, ascensor cuando hay ayuda): si divergen, un pedido válido en la
 * app sería inválido en la web y viceversa. Si tocas una aquí, tócala allí.
 *
 * Diferencias propias del móvil:
 *  - Las fotos se comprimen antes de subir (ver lib/photos.js).
 *  - El formulario se guarda como BORRADOR local a cada cambio, para que salir
 *    de la app a mirar una dirección no borre lo escrito.
 *  - No hay flujo de invitado: en la app siempre hay sesión, así que el pedido
 *    entra por insert normal y no por la RPC `create_guest_request`.
 */
const DRAFT_KEY = "request_draft_v1";

const emptyForm = (draft = {}) => ({
  service: draft.service || "porte",
  destination_zone: draft.destination_zone || "albacete",
  // Solo el envío de paquetes puede recoger fuera de la capital (01/09).
  origin_zone: draft.origin_zone || "albacete",
  client_name: draft.client_name || "",
  client_phone: draft.client_phone || "",
  origin_address: draft.origin_address || "",
  destination_address: draft.destination_address || "",
  // El punto exacto (fijado en el mapa o elegido de la lista) también se
  // guarda: sin esto, al reabrir la app o al «Repetir» se volvía a buscar el
  // texto y el conductor podía recibir otro punto.
  origin_lat: draft.origin_lat ?? null,
  origin_lng: draft.origin_lng ?? null,
  destination_lat: draft.destination_lat ?? null,
  destination_lng: draft.destination_lng ?? null,
  stops: draft.stops || [],
  cargo_description: draft.cargo_description || "",
  items_count: draft.items_count ?? 1,
  needs_help: draft.needs_help || false,
  help_description: draft.help_description || "",
  origin_has_lift: draft.origin_has_lift ?? null,
  origin_floors: draft.origin_floors ?? 1,
  destination_has_lift: draft.destination_has_lift ?? null,
  destination_floors: draft.destination_floors ?? 1,
  package_weight: draft.package_weight || "",
  extra_hours: draft.extra_hours || 0,
  recipient_name: draft.recipient_name || "",
  recipient_phone: draft.recipient_phone || "",
  payment_method: draft.payment_method || "cash",
  notes: draft.notes || "",
  distance_km: 0,
  // Programado: "DD/MM HH:MM" en texto; null = ahora mismo.
  scheduled_date: draft.scheduled_date || "",
  scheduled_time: draft.scheduled_time || "",
  // Negociación (canvas 1e): precio propuesto por el cliente, opcional. El
  // suelo del 60% lo valida el servidor (migración 0014).
  proposed_price: draft.proposed_price || "",
});

/**
 * "25/12 09:30" → Date, o null si no es válida o ya pasó. Año actual (o el
 * siguiente si la fecha ya quedó atrás, p. ej. programar el 2 de enero en
 * diciembre).
 */
export function parseScheduledAt(dateStr, timeStr) {
  const dm = /^(\d{1,2})\/(\d{1,2})$/.exec((dateStr || "").trim());
  const hm = /^(\d{1,2}):(\d{2})$/.exec((timeStr || "").trim());
  if (!dm || !hm) return null;
  const [, day, month] = dm.map(Number);
  const [, hours, minutes] = hm.map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hours > 23 || minutes > 59) return null;

  const now = new Date();
  let when = new Date(now.getFullYear(), month - 1, day, hours, minutes);
  if (when <= now) when = new Date(now.getFullYear() + 1, month - 1, day, hours, minutes);
  // Más de 60 días vista huele a error de tecleo, no a una mudanza planificada.
  if (when - now > 60 * 24 * 3600 * 1000) return null;
  return when;
}

export function useRequestForm({ user } = {}) {
  const [tariffs, setTariffs] = useState(DEFAULT_TARIFFS);
  const [form, setForm] = useState(() => emptyForm());
  const [photos, setPhotos] = useState([]);
  const [acceptPortal, setAcceptPortal] = useState(false);
  const [acceptTerms, setAcceptTerms] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [draftLoaded, setDraftLoaded] = useState(false);

  const service = SERVICES[form.service] || SERVICES.porte;
  const quote = useMemo(() => quoteRequest(tariffs, form), [tariffs, form]);

  useEffect(() => {
    fetchTariffs().then(setTariffs);
  }, []);

  /** Relee las tarifas saltándose la caché de la sesión (al enfocar Pedir y
   *  al llegar al resumen): el admin puede cambiarlas con la app abierta. */
  const refreshTariffs = useCallback(() => fetchTariffs({ force: true }).then(setTariffs), []);

  // --- Borrador local ------------------------------------------------------
  /**
   * Lee el borrador guardado y lo pone en el asistente. Se llama al montar y,
   * además, cuando «Repetir pedido» deja uno nuevo: la pestaña Pedir está
   * SIEMPRE montada (es la de entrada), así que leerlo solo al montar dejaba
   * en pantalla lo que hubiera de antes en vez del pedido a repetir.
   */
  const loadDraft = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(DRAFT_KEY);
      // Sin borrador, el método de pago arranca en el preferido del perfil
      // (canvas 2i → Métodos de pago); con borrador manda lo que dejó a medias.
      const preferred = await getDefaultPayment();
      if (raw) {
        const saved = JSON.parse(raw);
        setForm(emptyForm(saved.form || {}));
        setPhotos(saved.photos || []);
      } else {
        setForm(emptyForm({ payment_method: preferred }));
        setPhotos([]);
      }
      setAcceptPortal(false);
      setAcceptTerms(false);
    } catch {
      /* borrador ilegible: se empieza en limpio, no se rompe el asistente */
    } finally {
      setDraftLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadDraft();
  }, [loadDraft]);

  useEffect(() => {
    // No guardar antes de haber leído: machacaría el borrador con el vacío
    // inicial en el primer render.
    if (!draftLoaded) return;
    AsyncStorage.setItem(DRAFT_KEY, JSON.stringify({ form, photos })).catch(() => {});
  }, [form, photos, draftLoaded]);

  /**
   * Asistente en blanco, como recién abierto. Tras crear un pedido se vacía
   * TODO (direcciones, carga, fotos, oferta, fecha, receptor y casillas) para
   * que el siguiente no salga con los datos del anterior; el método de pago
   * vuelve al preferido del perfil, como en un asistente nuevo.
   */
  const clearDraft = useCallback(async () => {
    await AsyncStorage.removeItem(DRAFT_KEY).catch(() => {});
    const preferred = await getDefaultPayment().catch(() => null);
    setForm(emptyForm(preferred ? { payment_method: preferred } : {}));
    setPhotos([]);
    setAcceptPortal(false);
    setAcceptTerms(false);
  }, []);

  const update = useCallback((field, value) => {
    setForm(prev => ({ ...prev, [field]: value }));
  }, []);

  /**
   * Cambiar de servicio limpia lo que ya no aplica: si no, un pedido que empezó
   * como mini mudanza podía acabar cobrando paradas siendo un porte.
   */
  const setService = useCallback(key => {
    const next = SERVICES[key];
    if (!next) return;
    setForm(prev => ({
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
      // La oferta era para el precio del otro servicio: no puede sobrevivir.
      proposed_price: "",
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
    setForm(prev => ({
      ...prev,
      origin_zone: originZone,
      destination_zone: destinationZone,
      origin_address: prev.origin_zone === originZone ? prev.origin_address : "",
      destination_address: prev.destination_zone === destinationZone ? prev.destination_address : "",
      package_weight: intercity ? "vr_light" : "",
    }));
  }, []);

  /** Compatibilidad: solo cambia la entrega (recogida en Albacete). */
  const setZone = useCallback(zone => setRoute("albacete", zone), [setRoute]);

  // --- Paradas intermedias -------------------------------------------------
  const addStop = useCallback(() => {
    setForm(prev =>
      prev.stops.length >= MAX_STOPS ? prev : { ...prev, stops: [...prev.stops, { address: "" }] },
    );
  }, []);

  const updateStop = useCallback((index, address) => {
    setForm(prev => ({
      ...prev,
      stops: prev.stops.map((s, i) => (i === index ? { ...s, address } : s)),
    }));
  }, []);

  const removeStop = useCallback(index => {
    setForm(prev => ({ ...prev, stops: prev.stops.filter((_, i) => i !== index) }));
  }, []);

  // --- Fotos ---------------------------------------------------------------
  const addPhotos = useCallback(async uris => {
    if (!uris?.length) return;
    setUploading(true);
    try {
      for (const uri of uris) {
        const url = await uploadPhoto(uri);
        setPhotos(prev => (prev.length >= 6 ? prev : [...prev, url]));
      }
    } finally {
      setUploading(false);
    }
  }, []);

  const removePhoto = useCallback(index => {
    setPhotos(prev => prev.filter((_, i) => i !== index));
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
      stops: form.stops.map(s => postalCodeError(s.address, "albacete")),
    }),
    [form.origin_address, form.destination_address, form.stops, originZoneKey, destinationZoneKey],
  );

  /**
   * Distancia y coordenadas reales por carretera (Google Routes u OSRM, ver
   * fetchRouteEta). Cada punta se guarda
   * por su cuenta: si una no se puede ubicar, la otra NO se pierde (sin
   * coordenadas el mapa del conductor no tiene a dónde ir). La distancia solo
   * sale con las dos; si no, null y el pedido sigue: es informativa, nunca
   * decide el precio.
   */
  const computeRoute = useCallback(async () => {
    if (!form.origin_address && !form.destination_address) return null;
    // Si la dirección se eligió del autocompletado, del mapa o de las
    // recientes ya tenemos sus coordenadas exactas: mandan sobre volver a
    // geocodificar el texto (una petición más y la posibilidad de acertar peor).
    const known = (lat, lng) => (lat && lng ? { lat, lng } : null);
    const locate = async (coords, address) => {
      if (coords) return coords;
      if (!address) return null;
      try {
        return await geocodeAlbacete(address);
      } catch {
        return null;
      }
    };
    const [from, to] = await Promise.all([
      locate(known(form.origin_lat, form.origin_lng), form.origin_address),
      locate(known(form.destination_lat, form.destination_lng), form.destination_address),
    ]);
    if (!from && !to) return null;

    let km = null;
    if (from && to) {
      try {
        km = (await fetchRouteEta(from, to))?.km ?? null;
      } catch {
        km = null;
      }
    }
    const patch = {
      distance_km: km,
      origin_lat: from?.lat ?? null,
      origin_lng: from?.lng ?? null,
      destination_lat: to?.lat ?? null,
      destination_lng: to?.lng ?? null,
    };
    setForm(prev => ({ ...prev, ...patch }));
    return patch;
  }, [
    form.origin_address,
    form.destination_address,
    form.origin_lat,
    form.origin_lng,
    form.destination_lat,
    form.destination_lng,
  ]);

  // --- Validación por paso -------------------------------------------------
  /** @returns {{ok: boolean, reason: string}} motivo visible para el cliente. */
  const validateStep = useCallback(
    step => {
      const fail = reason => ({ ok: false, reason });

      if (step === 1) {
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
        if (form.stops.some(s => !isInZone(s.address, "albacete")))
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
    [form, photos, service, acceptPortal, acceptTerms, originZoneKey, destinationZoneKey],
  );

  // --- Aviso de duplicado --------------------------------------------------
  /**
   * Pedido propio sin terminar de hace menos de 30 minutos. Mismo propósito que
   * el aviso de la web (evitar el doble pedido de quien no ve confirmación y
   * vuelve a darle al botón), pero aquí la señal es la cuenta y no el teléfono:
   * la RLS ya limita la consulta a los pedidos de este usuario.
   */
  const findRecentDuplicate = useCallback(async () => {
    const since = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    // Filtro por autor explícito: a un CONDUCTOR que pide un porte la RLS le
    // deja ver también los pedidos pendientes de otros, y le saltaba el aviso
    // de «ya tienes un pedido en marcha» con pedidos ajenos.
    let query = supabase
      .from("transport_requests")
      .select("id, created_date, status")
      .in("status", ["pending", "accepted", "in_transit", "picked_up"])
      .gte("created_date", since);
    if (user?.id) query = query.eq("created_by_id", user.id);
    const { data } = await query.limit(5);
    return (data || [])[0] || null;
  }, [user?.id]);

  // --- Envío ---------------------------------------------------------------
  /**
   * Crea el pedido. El precio final lo fija el SERVIDOR (compute_quote vía
   * trigger); `quote` solo es lo que se le enseñó al cliente.
   */
  const submit = useCallback(async () => {
    // Hace falta la ruta si falta cualquiera de las dos puntas o la distancia:
    // con el autocompletado es normal tener una dirección con coordenadas y la
    // otra escrita a mano, y sin las dos el pedido llegaría sin destino al mapa.
    const needsRoute = !form.origin_lat || !form.destination_lat || !form.distance_km;
    const route = needsRoute ? await computeRoute() : null;

    // Programado: si el cliente rellenó fecha y hora válidas, el pedido nace
    // como 'scheduled' y el job del servidor lo publica a su hora. La política
    // de INSERT solo lo acepta con fecha futura.
    const scheduledAt =
      form.scheduled_date && form.scheduled_time
        ? parseScheduledAt(form.scheduled_date, form.scheduled_time)
        : null;
    const payload = {
      client_name: form.client_name || displayName(user, "Cliente"),
      client_phone: form.client_phone,
      service_type: form.service,
      destination_zone: destinationZoneKey,
      origin_zone: originZoneKey,
      origin_address: form.origin_address,
      destination_address: form.destination_address,
      stops: form.stops.filter(s => s.address.trim()),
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
      // Solo porte y mini mudanza negocian precio (el resto es precio cerrado).
      ...(form.proposed_price && ["porte", "mini_mudanza"].includes(form.service)
        ? { proposed_price: Number(form.proposed_price) }
        : {}),
      helpers_count: 0,
      status: scheduledAt ? "scheduled" : "pending",
      ...(scheduledAt ? { scheduled_at: scheduledAt.toISOString() } : {}),
      payment_status: "pending",
      distance_km: (route ? route.distance_km : form.distance_km) || null,
      // Siempre las cuatro, con lo que se tenga: lo recién calculado o lo que
      // ya traía el formulario. Antes, si la ruta fallaba, se perdían todas.
      origin_lat: route?.origin_lat ?? form.origin_lat ?? null,
      origin_lng: route?.origin_lng ?? form.origin_lng ?? null,
      destination_lat: route?.destination_lat ?? form.destination_lat ?? null,
      destination_lng: route?.destination_lng ?? form.destination_lng ?? null,
    };

    const { data, error } = await supabase
      .from("transport_requests")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;

    // Avisos a admins y conductores compatibles. No deben bloquear el flujo:
    // si fallan, el pedido ya está creado y se ve en el panel igualmente.
    // Un programado NO avisa ahora: los conductores se enteran cuando el job lo
    // publique a su hora (send-push ya ignora pedidos que no estén pendientes).
    // El AVISO PUSH a los conductores ya no se pide desde aquí: lo pide el
    // trigger zz_notify_new_request de la BD (0015) en cuanto el pedido entra
    // en 'pending', venga de donde venga (es lo único que usa la web). Pedirlo
    // también desde la app hacía sonar dos veces el móvil del conductor:
    // send-push solo descarta pedidos que ya no están pendientes.
    if (!scheduledAt) {
      supabase.functions
        .invoke("send-email", { body: { mode: "new_request", order_id: data.id } })
        .catch(() => {});
    }

    await clearDraft();
    return data;
  }, [form, photos, service, originZoneKey, destinationZoneKey, computeRoute, user, clearDraft]);

  return {
    form,
    update,
    service,
    setService,
    setZone,
    setRoute,
    originZoneKey,
    tariffs,
    refreshTariffs,
    quote,
    photos,
    addPhotos,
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
    findRecentDuplicate,
    submit,
    clearDraft,
    loadDraft,
    draftLoaded,
    weightOptions: weightsForZone(intercity ? "villarrobledo" : "albacete"),
    destinationZoneKey,
  };
}
