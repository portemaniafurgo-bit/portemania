# Trabajar desde la nube, sin el PC

El repositorio es público: ninguna clave va en el código, en los documentos ni
en el chat.

| Tarea | Cómo se hace desde la nube | Dónde vive el acceso |
| --- | --- | --- |
| Código y web | `git push`; Vercel publica al subir a `master` | App de Claude en GitHub |
| Compilar Android | Conector de Expo, organización `clicyvoys-team` | Conector de Expo en claude.ai |
| Publicar en prueba interna | Workflow `mobile/.eas/workflows/android-prueba-interna.yml` | Clave de Google guardada en Expo (Credentials → Android → `com.clicyvoy.app`) |
| Base de datos y Edge Functions | `scripts/apply-sql.mjs` y `scripts/deploy-function.mjs` | Secreto de red del entorno de Claude para `api.supabase.com` |

## Prueba interna

El workflow compila con el perfil `production` y publica con el perfil de envío
`interna` (pista `internal`, estado `completed`): los testers lo reciben sin
pasar por Play Console. Lanzarlo solo con el visto bueno de Luis. El perfil de
envío `production` conserva el estado `draft`.

`play-service-account.json` ya no se menciona en `eas.json`: Expo usa la clave
que tiene guardada. `scripts/play-upload.mjs` sigue funcionando en el PC.

## Supabase

El proxy de la nube pone el token real en la cabecera `Authorization`. A los
scripts se les pasa un valor de relleno:

```bash
NODE_USE_ENV_PROXY=1 SUPABASE_PAT=relleno node scripts/apply-sql.mjs supabase/migrations/XXXX.sql
NODE_USE_ENV_PROXY=1 SUPABASE_PAT=relleno node scripts/deploy-function.mjs send-push
```

Token: de la cuenta de ClicyVoy, limitado al proyecto `dnehzwrqphqpkcdjwqfi`,
con Database y Edge Functions en lectura y escritura, y con caducidad.
Ambos scripts escriben en producción: hace falta el visto bueno de Luis.

## Lo que sigue siendo manual

- Pasar una versión de prueba interna a producción, y los formularios de Play
  Console.
- Los cambios en Google Cloud y en las variables de Vercel.
- La primera compilación de iOS (credenciales de Apple).
