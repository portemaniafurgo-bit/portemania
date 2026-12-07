# Arreglo de noviembre 2026: conductores tratados como clientes y mapa a saltos

Rama `fix/rol-conductor-y-mapa` (base `ota/pk-live` = origin/master + clave pk_live).
**Sin publicar**: Luis pidio no subir nada a la app mientras duran las pruebas.

## 1. Conductores a los que la app trataba como clientes
- Causa A: `mobile/lib/auth.js` convertia un fallo/timeout de la consulta del rol en
  "client" y lo guardaba en cache. Ahora "no se sabe" conserva el rol anterior,
  reintenta y nunca se cachea; cache por usuario (`cached_role_v2:<uid>`).
- Causa B: `fetchMyDriverProfile` (movil y web) ignoraba errores = "sin perfil".
  Ahora lanza y las pantallas muestran "No se pudo cargar" con reintento.
- Causa C (Alejandro): rol `admin` con ficha de conductor = cliente en el movil.
  Ahora `isDriver` = rol driver, o admin/staff con ficha de conductor.
- Web: AuthContext y postLogin ya no suponen "client" ante un error.

## 2. Mapa del cliente
- Captura: precision High, 4 s, sin filtro de distancia (latido cada ~20 s parado).
- Filtro de posiciones (`mobile/lib/geo.js`): buenas hasta 65 m; rescate hasta
  150 m tras 15 s y hasta 1 km tras 90 s; fuera saltos > 180 km/h y fixes viejos.
- `location_updated_at` es ahora la hora del fix.
- Cliente: un canal realtime por conductor, sondeo de rescate, marcador que se
  desliza, ruta OSRM solo al cambiar destino, desviarse > 150 m o cada 45 s.
- La linea es una ruta orientativa; lo que se corrige es el icono.

## Para publicar (solo con OK de Luis)
1. Web: fast-forward de origin/master a esta rama (Vercel despliega).
2. Movil: OTA desde este arbol (`eas update --branch production --environment production`).
3. Despues, fusionar en `master` local (lleva Stripe Connect sin publicar).
No hacer OTA desde origin/master sin la pk_live ni desde master local.

## Prueba en movil real (pendiente)
Un trayecto por ciudad y otro por autovia con dos moviles: el icono debe ir por
las calles reales y deslizarse; parado debe seguir "en vivo"; al desviarse > 150 m
la linea se recalcula en 10-15 s; vigilar bateria del conductor.
No probado en dispositivo: solo comprobaciones de codigo, empaquetado y 45 casos
de los filtros.

## Diciembre 2026: bateria del conductor (queja del dueno, 1-dic)
Sin volver a los saltos (precision alta y mismo filtro de `geo.js`):
- Captura cada 6 s (antes 4) en segundo plano; iOS agrupa en lotes de 6 s y
  escribe como mucho cada 5,5 s. Version de opciones `4`: un servicio en curso
  recibe las nuevas al reabrir la pantalla del servicio.
- Distancia minima 0 A PROPOSITO (no 10 m): con distancia minima Android e iOS
  no entregan nada con el conductor quieto, el mapa del cliente dejaria de
  decir "en vivo" mientras carga y la tarea no podria enviar el latido. Los
  ~10 m se aplican al enviar (`isStillRepeat`: a menos de 10 m o de su
  precision del ultimo enviado, no se envia).
- Parado de verdad (velocidad ~0 en 3 lecturas seguidas): una posicion cada
  30 s (antes 20 s). `isParked` / `isParkedRepeat` en `geo.js`. Velocidad
  desconocida = en marcha (se envia mas, nunca menos). "En vivo" en el mapa
  del cliente dura 60 s, asi que sigue en vivo.
- iOS: `activityType` AutomotiveNavigation y `pausesUpdatesAutomatically`
  false (con pausa automatica y permiso "Al usar la app" iOS no reanuda en
  segundo plano y la furgoneta se congelaria).
- La pantalla del servicio (mapa propio del conductor) pasa de 3 s a 5 s.
- El mapa del cliente desliza la furgoneta hasta 7 s (antes 4) para que con
  posiciones cada 6 s no avance a tirones.
- Se para del todo sin servicio: al terminar o cancelar (si no queda otro
  servicio en marcha o a menos de 60 min), al pasar a No disponible, al cerrar
  sesion y, nuevo, la propia tarea comprueba cada 5 min si sigue haciendo falta
  (cliente que cancela o admin que reasigna con la app del conductor cerrada).
  Sin red no se para (tunel). Un servicio programado para mas de 1 h despues
  ya no arranca el GPS al abrir su pantalla.
- Pruebas: `node mobile/scripts/tests/geo.test.mjs` (55 casos). Pendiente la
  prueba en movil real (consumo en una jornada y trayecto por autovia).
