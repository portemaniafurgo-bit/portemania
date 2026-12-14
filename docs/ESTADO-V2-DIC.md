# ClicyVoy — estado de la versión 2 (relevo, 8-dic-2026)

Documento de relevo para quien retome el trabajo. Resume lo hecho entre el 17-nov
y el 8-dic-2026 sobre el Word de Renato «Cambios antes del lanzamiento OFICIAL»
y la lista extra de Luis del 6-dic. Detalle día a día: memoria
`clicyvoy-cambios-lanzamiento.md` (y `clicyvoy-stripe.md`, `clicyvoy-partners.md`,
`clicyvoy-ios.md`, `clicyvoy-seo-dic.md`).

## 1. Dónde está cada cosa

| Qué | Estado a 8-dic |
|---|---|
| Web (clicyvoy.es, Vercel) | Publicada. `origin/master` = `34a0ecf` (v2 `caf8918` + 5 commits de SEO de otra sesión) |
| Rama de trabajo | `feat/v2` en el worktree `Desktop/projects/pontemania-partners`, punta `caf8918`. Está 5 commits POR DETRÁS de `origin/master` (los de SEO): hacer `git merge origin/master` antes de seguir |
| Funciones de Supabase | `send-email` v12, `send-push` v9, `send-receipt` v3, `create-payment-intent` v12 (todas con JWT) |
| Migraciones aplicadas | 0028–0034, 0036, 0037, 0038 y 0031 (precios) |
| Migración SIN aplicar | **0035** (conductores inactivos 24 h): solo cuando la app v4 esté en los móviles |
| App Android pública | Versión 3 (1.0.0), compilada el 24-nov por otra IA desde `53cf304` |
| App Android de prueba | **Versión 4** (1.0.0, versionCode 4, desde `caf8918`) subida a Google Play, pista **interna**, en **borrador**. Falta pulsar en Play Console: Pruebas internas → Revisar versión → Iniciar lanzamiento |
| OTA (EAS Update) | Ninguna desde octubre (grupo `d47e35af`) |
| Comisión | 15 % (sin tocar) |
| Bizum a ClicyVoy | Preparado y APAGADO (ajuste `bizum`, fecha vacía) |
| Datos fiscales del recibo | Ajuste `issuer` vacío (los aporta Luis/Renato) |
| Programa de comerciales | Activo en privado (`partner_program.public = false`) |

`master` local de `Desktop/projects/pontemania` lleva 5 commits de Stripe Connect
sin subir (c8a8f69…7f9f217): `pay-driver`, `stripe-connect-*`, `confirm-tip` y la
migración 0027 SÍ están en producción, pero su código NO está en `origin/master`.
**Nunca desplegar esas funciones desde `feat/v2`** (se revertirían).

## 2. Qué se hizo (todo revisado por un segundo revisor)

1. **Fallos del Word**: aviso de chat único y sin amontonar, texto de llegada a
   destino, teclado que tapaba el chat, «0 servicios», recibo, propina del
   conductor a sí mismo, firma fuera de pantalla, formulario que conservaba datos,
   panel de tarifas que borraba claves, espera de 2 min quitada
   (`phase_gap_minutes = 0`).
2. **Precios** (0031): porte 49, ayuda 15, plantas 7 € hasta 8, paquetes
   7,99 / 9,99 / 11,99 sin foto, tienda 40 (hasta 3 productos, a pie de calle).
3. **Cobro justo**: `create-payment-intent` cobra `min(compute_quote, estimated_price)`
   cuando no hay `final_price`.
4. **Comisión sellada por pedido** (0033, `transport_requests.commission_pct`,
   trigger `zz_seal_order_commission`). Web y app calculan pedido a pedido
   (`src/lib/commission.js`, `mobile/lib/commission.js`).
5. **Neto del conductor**: «Tú cobras X»; la contraoferta se teclea en neto y se
   envía en BRUTO. Todo lo guardado en la BD sigue en bruto.
6. **Ofertas**: foto, valoración y servicios del conductor (`offer_drivers_public`),
   aviso de «pueden llegar más ofertas», precio tecleado.
7. **Correos al cliente por fase** (0032 + `send-email`): asignado, en camino,
   recogido, entregado con justificante, cancelado por el conductor, fecha
   propuesta. Un correo por fase y conductor, reintento por pg_cron
   (`retry-phase-emails`), solo invocables por el servidor.
8. **Contadores de novedades** (app y web), **autorización de compra en tienda**
   (0034, bucket privado `delivery-proofs`), vuelta al pedido tras el login.
9. **Servicio programado no bloquea** (`activeJobs.js`), mapa del conductor y
   aviso de llegada solo en servicio activo.
10. **Bizum a ClicyVoy** (0036), **mapa de inicio con posiciones aproximadas**
    (0037, sal privada en `private_secrets`), **datos del titular** (0038),
    **GPS** 6 s en marcha / 30 s parado con autoparada, botón de fase, favicon.
11. **Textos de responsabilidad**: BORRADOR en `docs/TEXTOS-RESPONSABILIDAD-BORRADOR.md`
    (los Términos NO se cambiaron; pendiente de abogado). Solo hay avisos cortos
    en el asistente de pedido.

## 3. Pendiente, por orden

1. **Probar la versión 4** en móviles reales (nada se ha probado en dispositivo):
   pedido completo con mapa, chat, firma y recibo; contraoferta en neto; servicio
   programado; autorización de tienda; teclado en Android; consumo de batería.
   Comprobar que llegan los **correos por fase** (no ha salido ninguno real aún;
   mirar `order_phase_emails` y los logs de `send-email`).
2. Con el visto bueno: **promover la v4 a producción** en Play Console (OK de Luis).
3. Después de que la v4 esté en los móviles:
   - aplicar **0035** (inactivos). Antes, confirmar que `notify_push` llega (ya
     validado el 7-dic que la clave del Vault pasa la comprobación);
   - **activar Bizum** (Admin → Ajustes → «Bizum a ClicyVoy desde»);
   - **subir la comisión a 30 %** (decide Renato la fecha). ANTES: corregir
     `pay-driver` (en `master` local) para que use `order.commission_pct` en vez
     de la comisión viva, y hacerlo con pocas ofertas abiertas.
4. **Stripe Connect real**: Renato debe terminar el perfil de plataforma en Stripe
   (Connect → Cuentas conectadas). Después publicar las pantallas de conexión del
   conductor (están en `master` local, sin subir) y unir `master` local con
   `origin/master` con cuidado.
5. **No entregado / decisiones de Renato**: sonido de aviso más fuerte (canal
   nativo nuevo = otra compilación); chat y llamada antes de asignar conductor
   (privacidad); que el conductor disponible comparta posición sin servicio (hoy
   el mapa de inicio sale casi vacío); filtro de servidor para que las apps
   viejas no enseñen al conductor en programados lejanos (`is_my_assigned_driver`,
   `track_by_token`); cobrar de verdad la penalización por cancelación
   (`zz_settle_cancellation_fees` la da por saldada sin cobrarla);
   `get_public_drivers` sigue dando posición redondeada a ~100 m.
6. **De personas**: cuenta Apple e iPhone para iOS; aviso «app no segura» en Play;
   a quién llegan los correos de pedidos; aprobación manual/automática de
   conductores; proteger la rama principal en GitHub; datos fiscales de Renato.
7. Luis quería que se revisara un adjunto de su correo con la conversación con
   Renato: no se pudo leer (conector de Gmail invalidado y Chrome desconectado).

## 4. Trampas conocidas

- **Autorizaciones**: escrituras en producción solo con un «sí» explícito de Luis.
  Un «Si …» sin tilde puede ser una pregunta condicional, no un sí.
- **Clave de servicio**: la `service_role_key` del Vault NO es igual a la
  `SUPABASE_SERVICE_ROLE_KEY` de las funciones. `isServiceRoleCall` valida además
  contra Auth (`/auth/v1/admin/users`).
- **`send-email` se despliega SIN `--public`** (en producción exige JWT).
- **Pedidos de prueba `pending`** avisan a conductores reales. Para pruebas en la
  BD real: un `DO $$…$$` que termina en `raise exception` (rollback), desactivando
  dentro `zz_notify_new_request` y `zz_notify_phase_email`.
- **Metro/EAS**: los worktrees comparten `mobile/node_modules`; exportar siempre
  con `--clear` (ver `mobile/AGENTS.md`).
- **Play**: `node scripts/play-upload.mjs` se ejecuta desde `Desktop/projects/pontemania`
  (ahí vive `mobile/play-service-account.json`); `--notes` recibe un FICHERO.
  `--validate` lista las pistas sin cambiar nada.
- **EAS**: usar `npx eas-cli@latest` (el instalado es viejo); `autoIncrement`
  remoto sube el versionCode solo.
- **Precios**: no escribir «+ IVA» en la web (los precios llevan el IVA incluido).
- **Apps en la calle**: versión 3 (JS de `53cf304`) y restos de `ff852ab`. Todo
  cambio de servidor debe seguir funcionando con ellas.
- **Otras sesiones publican en el mismo repo** (24-nov ubicación, 8-dic SEO):
  `git fetch` y comprobar fast-forward antes de cualquier push.
- Tests de BD: `PGLITE_DIR=<carpeta con @electric-sql/pglite> node supabase/tests/<x>.test.mjs`
  (PGlite está instalado en `Desktop/projects/helpy2025-linkedin-qa-20261030`).

## 5. Accesos (sin valores aquí)

PAT de Supabase en la memoria `clicyvoy-stripe.md`; token de Expo en
`…/C--Users-PROPIETARIO/memory/pontemania-project.md`; token de GitHub en la URL
del remoto `origin` y en `pontemania/.env.local`. Proyecto Supabase
`dnehzwrqphqpkcdjwqfi`. Leerlos a variables de entorno; nunca escribirlos en
comandos, commits ni documentos.
