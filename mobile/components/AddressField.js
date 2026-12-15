import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { currentAddress, resolveSuggestion, suggestAddresses } from "../lib/addresses";
import MapPicker from "./MapPicker";
import { Caption, Field } from "./ui";
import { colors, radius, spacing } from "../theme";

/**
 * Dirección con autocompletado y "usar mi ubicación".
 *
 * La web pide teclear la dirección con el código postal a mano y la valida con
 * una expresión regular; escribir "02001" mal es el fallo más común del
 * formulario. Aquí el CP sale del geocodificador, y las direcciones fuera de
 * zona se muestran marcadas en vez de desaparecer, para que el cliente entienda
 * por qué no le sirven.
 *
 * El texto libre se conserva: si el cliente prefiere escribirlo entero, puede,
 * y el servidor lo valida igual.
 */
export default function AddressField({ label, value, onChange, zone = "albacete", error, placeholder }) {
  /**
   * El texto se escribe en un estado LOCAL y sube al formulario con retardo.
   *
   * Antes cada tecla iba directa al estado del asistente, que recalcula el
   * precio y guarda el borrador en disco: en un móvil normal eso se traga
   * pulsaciones y el campo parecía no dejar escribir (bug real, 24/08/2026).
   */
  const [text, setText] = useState(value || "");
  const typing = useRef(false);

  // Lo último que este campo subió al formulario. Si `value` llega distinto,
  // viene de FUERA (dirección reciente, «Mi ubicación» del mapa, borrador,
  // «Editar») y manda aunque se estuviera tecleando: antes el texto a medias
  // («Calle Ma») pisaba la dirección elegida y borraba sus coordenadas.
  const lastSent = useRef(value || "");
  const send = (next, item) => {
    lastSent.current = next;
    onChange(next, item);
  };
  // Lo escrito y la función, en refs, para subir lo pendiente al desmontar.
  const textRef = useRef(text);
  textRef.current = text;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const next = value || "";
    // El eco de lo que acabamos de subir mientras se teclea: no se toca.
    if (typing.current && next.trim() === (lastSent.current || "").trim()) return;
    typing.current = false;
    lastSent.current = next;
    setText(prev => {
      // Un valor completo puesto desde fuera no debe reabrir sugerencias.
      if (prev !== next) skipNextSearch.current = true;
      return next;
    });
  }, [value]);

  // Al pasar de paso con el teclado abierto el campo se desmonta antes de
  // que suba lo último tecleado (", 3º B"): se sube aquí.
  useEffect(
    () => () => {
      if (!typing.current) return;
      const clean = (textRef.current || "").trim();
      if (clean !== (lastSent.current || "").trim()) onChangeRef.current(clean, null);
    },
    [],
  );

  const [suggestions, setSuggestions] = useState([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [hint, setHint] = useState("");
  const [showMap, setShowMap] = useState(false);
  // Última coordenada elegida: el mapa abre ahí en vez de en el centro de la ciudad.
  const lastPicked = useRef(null);
  // Al elegir una sugerencia cambia `value`, lo que dispararía otra búsqueda y
  // volvería a abrir la lista justo después de cerrarla.
  const skipNextSearch = useRef(false);

  useEffect(() => {
    if (skipNextSearch.current) {
      skipNextSearch.current = false;
      return;
    }
    const query = (text || "").trim();
    if (query.length < 3) {
      setSuggestions([]);
      return;
    }

    let active = true;
    setSearching(true);
    // Una sola espera para dos cosas: buscar sugerencias y subir el texto al
    // formulario. Así el asistente no recalcula ni guarda en cada tecla.
    const timer = setTimeout(async () => {
      if (query !== (value || "").trim()) send(query, null);
      const results = await suggestAddresses(query, { zone });
      if (!active) return;
      setSuggestions(results);
      setSearching(false);
    }, 400);

    return () => {
      active = false;
      clearTimeout(timer);
      setSearching(false);
    };
  }, [text, zone]);

  // Las sugerencias de Google llegan sin coordenadas ni código postal: al
  // elegirlas hay que completarlas, y eso tarda. Mientras, se enseña el aviso
  // de carga; si el cliente vuelve a escribir o elige otra, la respuesta
  // atrasada se descarta (cada elección lleva su número).
  const [resolving, setResolving] = useState(false);
  const pickSeq = useRef(0);

  const apply = (item) => {
    typing.current = false;
    // Si el texto no cambia, el efecto de búsqueda no corre y la marca se
    // quedaría puesta, comiéndose la siguiente búsqueda de verdad.
    setText(prev => {
      skipNextSearch.current = prev !== item.label;
      return item.label;
    });
    setSuggestions([]);
    setHint(item.served ? "" : "Esa dirección está fuera de nuestra zona de servicio.");
    lastPicked.current = item;
    send(item.label, item);
  };

  const choose = async (item) => {
    const seq = ++pickSeq.current;
    if (!item?.pending) {
      setResolving(false);
      apply(item);
      return;
    }
    // Se guardan para devolverlas si no se puede ubicar: así hay otra que elegir.
    const previous = suggestions;
    setSuggestions([]);
    setHint("");
    setResolving(true);
    try {
      const resolved = await resolveSuggestion(item, { zone });
      if (seq !== pickSeq.current) return;
      if (!resolved) {
        setSuggestions(previous.filter(s => s.id !== item.id));
        setHint("No hemos podido ubicar esa dirección. Prueba con otra o ajústala en el mapa.");
        return;
      }
      apply(resolved);
    } finally {
      if (seq === pickSeq.current) setResolving(false);
    }
  };

  const useMyLocation = async () => {
    setLocating(true);
    setHint("");
    try {
      const { granted, address } = await currentAddress();
      if (!granted) {
        setHint("Sin permiso de ubicación no podemos rellenarla por ti.");
        return;
      }
      if (!address) {
        setHint("No hemos podido identificar tu dirección. Escríbela a mano.");
        return;
      }
      choose(address);
    } catch {
      setHint("No se pudo obtener tu ubicación.");
    } finally {
      setLocating(false);
    }
  };

  return (
    <View style={{ gap: spacing.xs }}>
      <Field
        label={label}
        value={text}
        onChangeText={next => {
          typing.current = true;
          // Escribir de nuevo anula una sugerencia que aún se estaba ubicando.
          pickSeq.current += 1;
          setResolving(false);
          setText(next);
        }}
        // Al salir del campo, lo escrito sube ya: si el cliente pulsa
        // «Siguiente» sin esperar, no se pierde lo último que tecleó.
        onBlur={() => {
          typing.current = false;
          const clean = (text || "").trim();
          if (clean !== (value || "").trim()) send(clean, null);
        }}
        placeholder={placeholder || "Calle, número y ciudad"}
        error={error}
        autoCorrect={false}
      />

      <View style={{ flexDirection: "row", gap: spacing.lg }}>
        <Pressable onPress={useMyLocation} disabled={locating} style={styles.locate}>
          {locating ? (
            <ActivityIndicator size="small" color={colors.primary} />
          ) : (
            <View style={styles.locateRow}><Ionicons name="locate" size={16} color={colors.primary} /><Text style={styles.locateText}>Mi ubicación</Text></View>
          )}
        </Pressable>
        <Pressable onPress={() => setShowMap(true)} style={styles.locate}>
          <View style={styles.locateRow}><Ionicons name="map-outline" size={16} color={colors.primary} /><Text style={styles.locateText}>Ajustar en el mapa</Text></View>
        </Pressable>
      </View>

      <MapPicker
        visible={showMap}
        initial={lastPicked.current}
        zone={zone}
        onConfirm={item => {
          setShowMap(false);
          choose(item);
        }}
        onClose={() => setShowMap(false)}
      />

      {resolving ? (
        <Caption>Ubicando la dirección…</Caption>
      ) : searching ? (
        <Caption>Buscando direcciones…</Caption>
      ) : null}
      {hint ? <Caption style={{ color: colors.warning }}>{hint}</Caption> : null}

      {suggestions.length > 0 && (
        <View style={styles.list}>
          {suggestions.map(item => (
            <Pressable key={item.id} onPress={() => choose(item)} style={styles.item}>
              <Text style={styles.itemLabel}>{item.label}</Text>
              {!item.served && <Text style={styles.itemOut}>Fuera de zona</Text>}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  locate: { alignSelf: "flex-start", paddingVertical: spacing.xs },
  locateRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  locateText: { color: colors.primary, fontSize: 14, fontFamily: "DMSans_500Medium" },
  list: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.card,
    overflow: "hidden",
  },
  item: { paddingHorizontal: spacing.md, paddingVertical: spacing.md, borderBottomWidth: 1, borderBottomColor: colors.border },
  itemLabel: { fontSize: 14, color: colors.foreground },
  itemOut: { fontSize: 12, color: colors.warning, marginTop: 2 },
});
