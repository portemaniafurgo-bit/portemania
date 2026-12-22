import { Alert, Linking } from "react-native";

export const SUPPORT_EMAIL = "portemaniafurgo@gmail.com";

/**
 * Abre el correo para escribir a ClicyVoy. Sin app de correo configurada (en
 * iPhone es habitual) el enlace falla y el botón parecía no hacer nada: se
 * enseña la dirección para que puedan escribir desde donde quieran.
 */
export function openMail(subject) {
  Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}`).catch(() =>
    Alert.alert("Escríbenos", `No hemos podido abrir tu correo. Nuestra dirección es ${SUPPORT_EMAIL}`),
  );
}
