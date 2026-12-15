import { useEffect, useRef } from "react";
import { AppState, Platform } from "react-native";
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import Constants from "expo-constants";
import { useRouter } from "expo-router";
import { supabase } from "./supabase";
import { getNotificationPrefs } from "../components/NotificationPrefs";

/**
 * Notificaciones push. Es lo que la web no puede dar: hoy el conductor se entera
 * de un pedido nuevo por email o teniendo la pestaña abierta, y el cliente NO
 * recibe ningún aviso de estado ni de chat.
 *
 * El envío lo hace la Edge Function `send-push`; aquí solo se registra el token
 * del dispositivo y se reacciona a lo que llega.
 */

/**
 * Pedido cuyo chat está ABIERTO en pantalla ahora mismo (lo marca
 * components/ChatThread). Con el chat delante, el mensaje ya aparece en la
 * conversación: sacar además el aviso arriba lo enseñaba dos veces, y tocarlo
 * apilaba otra pantalla del mismo chat encima.
 */
let openChatOrderId = null;

export function setOpenChat(orderId) {
  openChatOrderId = orderId ? String(orderId) : null;
}

// Con la app en primer plano, Android no muestra nada por defecto: hay que
// decirlo explícitamente o el conductor no ve la oferta que acaba de entrar.
Notifications.setNotificationHandler({
  handleNotification: async notification => {
    // Preferencias del dispositivo (perfil → Notificaciones): el modo del
    // aviso decide qué toggle lo gobierna.
    const prefs = await getNotificationPrefs();
    const data = notification?.request?.content?.data || {};
    const mode = data.mode || "";
    const inOpenChat =
      mode === "chat_message" && !!openChatOrderId && String(data.order_id) === openChatOrderId;
    const muted =
      inOpenChat ||
      (["price_offer", "offer_accepted", "new_request"].includes(mode) && !prefs.offers) ||
      (["news", "promo"].includes(mode) && !prefs.news) ||
      // El chat va con el estado del pedido: los dos son el servicio en curso.
      ([
        "chat_message",
        "status_changed",
        "driver_assigned",
        "driver_arriving",
        "driver_cancelled",
        "service_scheduled",
        "service_reminder",
        "schedule_response",
        "incident_resolved",
      ].includes(mode) &&
        !prefs.status);
    return {
      shouldShowBanner: !muted,
      shouldShowList: !muted,
      shouldPlaySound: !muted,
      shouldSetBadge: true,
    };
  },
});

/** Canales de Android. "Ofertas" va aparte para que el conductor pueda dejarlo
 *  sonando fuerte sin que le suene igual cada mensaje de chat.
 *
 *  ⚠️ Android CONGELA la configuración de un canal la primera vez que se crea
 *  en cada instalación: a partir de ahí manda el usuario desde los ajustes del
 *  sistema y cambiar aquí el sonido, la vibración o la importancia NO afecta a
 *  los móviles que ya tienen la app — solo a instalaciones nuevas (o después de
 *  borrar los datos de la app). Por eso:
 *   - los identificadores ("ofertas", "estado", "novedades") NO se cambian: son
 *     los que manda la Edge Function `send-push` en `channelId`;
 *   - en los móviles de prueba que ya tengan ClicyVoy instalado hay que
 *     DESINSTALAR y volver a instalar para oír el sonido nuevo.
 *  El fichero `assets/sounds/oferta.wav` es un recurso nativo: entra en el
 *  APK/AAB, no viaja por OTA (se genera con
 *  `node scripts/generate-notification-sound.mjs`). */
async function ensureChannels() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("ofertas", {
    name: "Pedidos disponibles",
    importance: Notifications.AndroidImportance.MAX,
    // Melodía propia: un pedido nuevo no puede sonar como un WhatsApp.
    sound: "oferta.wav",
    // Dos golpes y un tercero largo: se nota en el bolsillo conduciendo.
    vibrationPattern: [0, 400, 200, 400, 200, 600],
    enableVibrate: true,
    enableLights: true,
    // Visible en la pantalla de bloqueo: el conductor decide sin desbloquear.
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
    lightColor: "#7145d6",
  });
  await Notifications.setNotificationChannelAsync("estado", {
    name: "Estado del pedido y chat",
    importance: Notifications.AndroidImportance.HIGH,
    sound: "default",
    vibrationPattern: [0, 250, 150, 250],
    enableVibrate: true,
    enableLights: true,
    lightColor: "#7145d6",
  });
  // Novedades y promociones: por separado y en bajo, para que quien las apague
  // no se quede sin los avisos del servicio.
  await Notifications.setNotificationChannelAsync("novedades", {
    name: "Novedades de ClicyVoy",
    importance: Notifications.AndroidImportance.LOW,
    lightColor: "#7145d6",
  });
}

/**
 * Registra el token de este dispositivo para el usuario. Devuelve null si no
 * hay permiso o si no es un dispositivo real (un emulador no recibe push).
 */
export async function registerPushToken(userId, { ask = true } = {}) {
  if (!userId || !Device.isDevice) return null;

  await ensureChannels();

  const existing = await Notifications.getPermissionsAsync();
  // `ask: false` en los reintentos: no se vuelve a sacar el aviso del sistema.
  const permission = existing.granted || !ask
    ? existing
    : await Notifications.requestPermissionsAsync();
  if (!permission.granted) return null;

  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId;
  if (!projectId) return null;

  try {
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!token) return null;

    // El mismo dispositivo puede cambiar de usuario (móvil compartido,
    // conductor que prueba con su cuenta de cliente) y el token debe quedar
    // apuntando al último que inició sesión. Con upsert la RLS lo impedía (la
    // fila era de la otra cuenta) y los avisos seguían yendo a la anterior:
    // claim_push_token (0039) lo reasigna. Van también los interruptores de
    // avisos, para que el servidor los respete con la app cerrada.
    const prefs = await getNotificationPrefs();
    let { error } = await supabase.rpc("claim_push_token", {
      p_token: token,
      p_platform: Platform.OS,
      p_device: Device.deviceName || null,
      p_prefs: { status: prefs.status, offers: prefs.offers, news: prefs.news },
    });
    // Sin la migración 0039 todavía: como antes.
    if (error && /claim_push_token|function/i.test(error.message || "")) {
      ({ error } = await supabase
        .from("push_tokens")
        .upsert(
          { user_id: userId, token, platform: Platform.OS, device_name: Device.deviceName },
          { onConflict: "token" },
        ));
    }
    // Sin red al abrir la app el token no se guardaba y no se reintentaba
    // hasta cerrarla del todo: el conductor se quedaba sin avisos de pedidos
    // nuevos (revisión 15-dic-2026). Devolver null hace que se reintente.
    if (error) return null;
    return token;
  } catch {
    // Sin push la app funciona igual, solo con avisos por email: no tiene
    // sentido romper el arranque por esto.
    return null;
  }
}

/** Guarda en el servidor los interruptores de avisos de ESTE móvil. */
export async function syncPushPrefs(prefs) {
  try {
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId;
    if (!projectId || !Device.isDevice) return;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!token) return;
    await supabase
      .from("push_tokens")
      .update({ prefs: { status: prefs.status, offers: prefs.offers, news: prefs.news } })
      .eq("token", token);
  } catch {
    /* se vuelve a mandar al registrar el token en el siguiente arranque */
  }
}

/** Al cerrar sesión el token deja de ser de este usuario. */
export async function unregisterPushToken() {
  try {
    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId || Constants.easConfig?.projectId;
    if (!projectId || !Device.isDevice) return;
    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (token) await supabase.from("push_tokens").delete().eq("token", token);
  } catch {
    /* si no se puede, send-push lo limpiará al ver DeviceNotRegistered */
  }
}

/**
 * Registra el token al entrar y abre el pedido correspondiente al tocar una
 * notificación (los datos los pone `send-push`).
 */
export function usePushNotifications({ userId, role }) {
  const router = useRouter();
  const registered = useRef(null);

  useEffect(() => {
    // Al cerrar sesión se borra el token del servidor: hay que olvidar que
    // estaba registrado, o al volver a entrar con la MISMA cuenta no se
    // registraba otra vez y no llegaban avisos hasta matar la app.
    if (!userId) {
      registered.current = null;
      return;
    }
    let alive = true;
    const attempt = async ({ ask }) => {
      if (registered.current === userId) return;
      const token = await registerPushToken(userId, { ask }).catch(() => null);
      if (alive && token) registered.current = userId;
    };
    attempt({ ask: true });
    // Si no se pudo (sin red, servidor caído), se reintenta cada vez que la
    // app vuelve a primer plano, sin volver a pedir permiso.
    const sub = AppState.addEventListener("change", state => {
      if (state === "active") attempt({ ask: false });
    });
    return () => {
      alive = false;
      sub.remove();
    };
  }, [userId]);

  const coldStartHandled = useRef(false);
  // Aviso tocado antes de saber la cara (rol aún sin confirmar): se guarda y
  // se abre en cuanto se sepa, para no llevar a un conductor al pedido de
  // cliente ni navegar sin la pantalla montada.
  const pending = useRef(null);

  useEffect(() => {
    /**
     * A dónde lleva cada aviso al tocarlo. Llevarlo TODO al detalle del pedido
     * hacía que un mensaje de chat abriera una pantalla desde la que había que
     * buscar el chat, y que una oferta nueva abriera un pedido que el conductor
     * todavía no tiene.
     */
    const open = (orderId, mode) => {
      if (mode === "docs_expiring") {
        router.push("/(conductor)/profile");
        return;
      }
      // «¿Sigues disponible?» / «Te hemos puesto como no disponible» (0035):
      // a Ofertas, donde está el interruptor de disponibilidad.
      if ((mode === "driver_idle_check" || mode === "driver_idle_off") && role === "driver") {
        router.push("/(conductor)/ofertas");
        return;
      }
      if (mode === "new_request" && role === "driver") {
        router.push("/(conductor)/ofertas");
        return;
      }
      if (!orderId) return;
      if (mode === "chat_message") {
        // Ya está en ese chat: no se apila otra copia de la misma pantalla.
        if (openChatOrderId === String(orderId)) return;
        router.push(`/chat/${orderId}`);
        return;
      }
      if (mode === "offer_rejected" && role === "driver") {
        router.push("/(conductor)/ofertas");
        return;
      }
      router.push(
        role === "driver" ? `/(conductor)/job/${orderId}` : `/(cliente)/order/${orderId}`,
      );
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(response => {
      const payload = response.notification.request.content.data || {};
      if (!role) {
        pending.current = payload;
        return;
      }
      open(payload.order_id, payload.mode);
    });

    // Con la cara ya conocida, se abre el aviso que quedó pendiente. Después
    // del guardia (setTimeout): su redirección al grupo no debe pisarlo.
    let pendingTimer = null;
    if (role && pending.current) {
      const payload = pending.current;
      pending.current = null;
      // Ya se abre aquí: que la rama de arranque en frío no la abra otra vez.
      coldStartHandled.current = true;
      pendingTimer = setTimeout(() => open(payload.order_id, payload.mode), 0);
    }

    // Arranque en frío: si la app se abrió TOCANDO una notificación, el
    // listener de arriba ya no ve esa respuesta — hay que pedirla aparte.
    // Solo una vez y con rol resuelto, para no llevar al grupo equivocado.
    if (!coldStartHandled.current && role) {
      coldStartHandled.current = true;
      Notifications.getLastNotificationResponseAsync().then(response => {
        if (!response) return;
        const payload = response.notification.request.content.data || {};
        open(payload.order_id, payload.mode);
      });
    }

    return () => {
      subscription.remove();
      clearTimeout(pendingTimer);
    };
  }, [router, role]);
}
