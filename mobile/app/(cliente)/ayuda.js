import { Linking } from "react-native";
import { Stack } from "expo-router";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRow";
import { Caption, Heading, Screen } from "../../components/ui";
import { iosBackHeader } from "../../components/HeaderBack";
import { openMail, SUPPORT_EMAIL } from "../../lib/openMail";

/**
 * Ayuda y contacto (canvas 2i). Nada de formularios que van a un buzón que
 * nadie mira: se abre el correo, el teléfono o la web reales de la empresa.
 */

export default function Ayuda() {
  return (
    <Screen>
      <Stack.Screen options={{ headerShown: true, title: "Ayuda y contacto", ...iosBackHeader("/(cliente)/profile") }} />
      <Heading>¿Te echamos una mano?</Heading>
      <Caption>
        Para algo urgente de un servicio en curso, escribe por el chat del pedido: el conductor lo
        lee al momento.
      </Caption>

      <SettingsGroup>
        <SettingsRow
          icon="mail-outline"
          label="Escribirnos por email"
          hint={SUPPORT_EMAIL}
          onPress={() => openMail("Ayuda con ClicyVoy")}
        />
        <SettingsRow
          icon="globe-outline"
          label="clicyvoy.es"
          hint="Tarifas, zonas de reparto y preguntas frecuentes"
          onPress={() => Linking.openURL("https://clicyvoy.es").catch(() => {})}
          last
        />
      </SettingsGroup>

      <SettingsGroup>
        <SettingsRow
          icon="document-text-outline"
          label="Términos del servicio"
          onPress={() => Linking.openURL("https://clicyvoy.es/terminos").catch(() => {})}
        />
        <SettingsRow
          icon="shield-checkmark-outline"
          label="Política de privacidad"
          onPress={() => Linking.openURL("https://clicyvoy.es/privacidad").catch(() => {})}
          last
        />
      </SettingsGroup>
    </Screen>
  );
}
