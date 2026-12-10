// Capa dinámica sobre app.json. Solo añade lo que depende del entorno:
// el google-services.json de Firebase (push en Android) puede venir como
// fichero local (ignorado por git) o como variable de entorno de tipo
// fichero en EAS (GOOGLE_SERVICES_JSON). Si no hay ninguno, la build sale
// igual pero los push no llegan (ver docs/PLAY-STORE.md §Firebase).
//
// Y la clave de Google Maps del mapa nativo de Android (react-native-maps).
// Sale de la misma variable que usa la app para direcciones y rutas
// (EXPO_PUBLIC_GOOGLE_MAPS_KEY: en EAS para production y preview, en .env
// para desarrollo). Sin clave, el mapa de Android sale en gris.
//
// CommonJS a propósito: mobile/package.json no declara "type": "module".
const fs = require("node:fs");
const path = require("node:path");

module.exports = ({ config }) => {
  const fromEnv = process.env.GOOGLE_SERVICES_JSON;
  const local = path.join(__dirname, "google-services.json");
  const googleServicesFile =
    fromEnv && fs.existsSync(fromEnv)
      ? fromEnv
      : fs.existsSync(local)
        ? "./google-services.json"
        : undefined;

  const mapsKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_KEY;

  return {
    ...config,
    android: {
      ...config.android,
      ...(googleServicesFile ? { googleServicesFile } : {}),
      ...(mapsKey
        ? {
            config: {
              ...config.android?.config,
              googleMaps: { ...config.android?.config?.googleMaps, apiKey: mapsKey },
            },
          }
        : {}),
    },
    // Además, el plugin de react-native-maps con la misma clave: es la forma
    // que pide la documentación de Expo SDK 57 (sdk/map-view). Las dos acaban
    // en el mismo com.google.android.geo.API_KEY del AndroidManifest.
    plugins: [
      ...(config.plugins ?? []),
      ...(mapsKey ? [["react-native-maps", { androidGoogleMapsApiKey: mapsKey }]] : []),
    ],
  };
};
