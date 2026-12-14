# Google Maps Platform: direcciones de la app y la web

## Por qué

Photon y Nominatim (OpenStreetMap) devuelven 403 a la app Android (su
User-Agent es `okhttp`). Sin ellos no había autocompletado, los pedidos se
guardaban sin coordenadas y el mapa del conductor se quedaba en «calculando».

Ahora la geocodificación va primero a Google y, si no hay clave o Google falla
o tarda más de 8 s, cae a Photon/Nominatim como antes (en la app, con un
User-Agent propio `ClicyVoy/1.0`). Sin clave todo sigue funcionando igual que
hasta ahora.

| Dónde | Qué usa | Código |
|---|---|---|
| App: sugerencias al escribir | Places API (New): Autocomplete + Place Details | `mobile/lib/addresses.js` |
| App: «Mi ubicación» y «Ajustar en el mapa» | Geocoding API (inversa) | `mobile/lib/addresses.js` |
| App y web: dirección → coordenadas | Geocoding API | `mobile/lib/eta.js`, `src/lib/eta.js` |

Las rutas (minutos y km) siguen saliendo de OSRM; los mapas, de OpenStreetMap.

## Qué activar en Google Cloud

1. Proyecto con facturación activada.
2. APIs y servicios → Biblioteca → activar **Geocoding API** y **Places API (New)**.
3. Crear **dos claves** (Credenciales → Crear credenciales → Clave de API):
   - **App**: restricción de API a Geocoding API y Places API (New).
   - **Web**: restricción de sitios web (HTTP referrer) `https://clicyvoy.es/*`
     y `https://*.clicyvoy.es/*`, y restricción de API solo a Geocoding API.
4. Recomendado: poner un tope diario de peticiones por API (Cuotas).

Comprobar tras configurarla: la Geocoding API es un servicio web y puede
rechazar con `REQUEST_DENIED` una clave restringida por referrer, o el
navegador bloquearla por CORS. Si pasa, la web cae sola a Photon (no se rompe
nada); en ese caso la clave web no aporta y se puede quitar.

## Dónde va cada clave

Las variables `EXPO_PUBLIC_*` y `NEXT_PUBLIC_*` quedan **incrustadas** en la app
y en la web: cualquiera puede leerlas. Por eso hay que restringirlas como arriba.
No se escriben nunca en el código ni en el repositorio.

- **App, desarrollo**: `mobile/.env` (no se sube) con
  `EXPO_PUBLIC_GOOGLE_MAPS_KEY=...`
- **App, compilaciones EAS**: en los entornos `production` y `preview`:
  ```
  cd mobile
  eas env:create --name EXPO_PUBLIC_GOOGLE_MAPS_KEY --value <clave-app> --environment production --visibility plaintext
  eas env:create --name EXPO_PUBLIC_GOOGLE_MAPS_KEY --value <clave-app> --environment preview --visibility plaintext
  ```
  La clave entra en la app al compilar (o al publicar una actualización OTA
  con ese entorno): una app ya instalada no la tiene hasta entonces.
- **Web**: Vercel → proyecto → Settings → Environment Variables →
  `NEXT_PUBLIC_GOOGLE_MAPS_KEY` (Production y Preview). Hace falta un nuevo
  despliegue para que entre.
