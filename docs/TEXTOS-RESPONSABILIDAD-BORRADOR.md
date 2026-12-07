# Textos de responsabilidad — BORRADOR PARA REVISIÓN DEL ABOGADO

> **BORRADOR.** Redactado por el equipo técnico (diciembre 2026) a partir de la
> petición del dueño. No es asesoramiento jurídico. Un abogado debe revisarlo
> antes de darlo por definitivo; mientras tanto ya se muestra en la web y en la
> app con esta redacción.

## Dónde aparecen

| Texto | Dónde |
| --- | --- |
| Aviso corto (1 y 2, y 3 en paquetes) | Último paso del pedido, antes del pago: app (`mobile/app/(cliente)/pedir.js`) y web (`src/components/request/RequestWizard.jsx`) |
| 1 y 2 | Términos y condiciones, apartado 9 «Responsabilidad» (`src/app/terminos/page.js`) |
| 3 | Términos y condiciones, apartado 5 «Obligaciones del cliente» |

## 1. Solo se presta lo contratado

- **Aviso corto:** «Solo se presta lo que contratas en este pedido.»
- **Términos:** «Solo se prestan los servicios contratados en el pedido: lo que
  no se haya contratado (por ejemplo, la ayuda del conductor para cargar, las
  plantas sin ascensor o las paradas adicionales) no se presta.»

## 2. El conductor comprueba que la carga le cabe

- **Aviso corto:** «El conductor comprueba al aceptarlo que tu carga le cabe.»
- **Términos:** «Al aceptar un pedido, el conductor comprueba con la
  descripción y las fotos del cliente que la carga cabe en su vehículo.»

## 3. Paquetes: declaración del contenido

- **Aviso corto (solo envío de paquetes):** «Al publicar declaras qué envías y
  que no es mercancía prohibida.»
- **Términos:** «En los envíos de paquetes, declarar qué envía. Al publicar el
  pedido, el cliente declara que el contenido no es mercancía prohibida.»

## Preguntas para el abogado

1. ¿Basta con el aviso antes de publicar o hace falta una casilla que el
   cliente marque (aceptación expresa) para la declaración de paquetes?
2. Si el conductor acepta y luego la carga no cabe, ¿quién asume el coste del
   desplazamiento? El texto 2 lo sugiere, pero no fija consecuencias.
3. ¿Conviene enumerar qué es «mercancía prohibida» (lista cerrada o remisión a
   la normativa) en lugar del término genérico?
4. ¿Debe la declaración quedar guardada con fecha en el pedido como prueba?
   Hoy solo consta que el pedido se publicó con el aviso visible.

## Reseñas de la web

Las reseñas de la portada ya salen en orden aleatorio en cada carga (se
barajan en el navegador tras pintar la página, `ReviewsSlider.jsx`), así que
no ha hecho falta cambiar nada.
