import JsonLd from "@/components/seo/JsonLd";
import { breadcrumbJsonLd, pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Política de privacidad",
  description:
    "Cómo trata ClicyVoy los datos de clientes, destinatarios y conductores: finalidades, destinatarios, conservación y cómo ejercer tus derechos.",
  path: "/privacidad",
});

// Correo de contacto público (privacidad y verificación de Google OAuth).
// Cambiar aquí si el negocio usa otra dirección.
const CONTACT_EMAIL = "portemaniafurgo@gmail.com";

export default function PrivacidadPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-12 space-y-8">
      <div>
        <h1 className="text-3xl font-display font-bold text-foreground">Política de Privacidad</h1>
        <p className="text-sm text-muted-foreground mt-2">Última actualización: noviembre de 2026</p>
      </div>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">1. Responsable del tratamiento</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          El responsable del tratamiento de los datos personales recogidos a través de esta plataforma es <strong>ClicyVoy</strong>, con sede en Albacete, España. La plataforma está disponible en <strong>https://clicyvoy.es</strong>. Para cualquier consulta relacionada con la privacidad o el ejercicio de sus derechos, puede escribir a <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">2. Datos que recopilamos</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">Recopilamos los siguientes datos según el tipo de usuario. Los datos se obtienen directamente del usuario al registrarse o usar la plataforma y, si elige iniciar sesión con Google, de su cuenta de Google (ver apartado 3):</p>
        <p className="text-sm font-medium text-foreground mt-2">Clientes:</p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>Nombre completo y correo electrónico (registro)</li>
          <li>Número de teléfono</li>
          <li>Direcciones de recogida y entrega</li>
          <li>Fotografías de la mercancía</li>
          <li>Datos de pago (gestionados de forma segura por Stripe; no almacenamos datos de tarjeta)</li>
          <li>Historial de servicios y valoraciones</li>
        </ul>
        <p className="text-sm font-medium text-foreground mt-2">Conductores:</p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>Nombre, email y teléfono</li>
          <li>Fotografía de perfil</li>
          <li>Número de licencia de conducción y documentación del vehículo</li>
          <li>Documento de identidad, seguro del vehículo, recibo de autónomo y situación censal</li>
          <li>Historial de servicios, valoraciones y ganancias</li>
        </ul>
        <p className="text-sm font-medium text-foreground mt-2">Comerciales (programa ClicyVoy Partners):</p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>Nombre público y nombre del enlace</li>
          <li>Titular e IBAN de la cuenta para el pago de comisiones</li>
          <li>Clientes atribuidos, comisiones generadas y solicitudes de cobro</li>
        </ul>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Si crea su cuenta a través del enlace de un comercial, guardamos qué comercial le invitó. Ese comercial ve su nombre de pila, la fecha de alta y el número de servicios que ha hecho, y de cada comisión que le genera, la fecha, el porcentaje y el importe (con los que se puede deducir el precio de ese servicio); nunca su apellido, sus datos de contacto ni sus direcciones. Hasta que inicia sesión, el código de invitación se guarda en el almacenamiento local de su navegador (ver la Política de Cookies).
        </p>
      </section>

      <section className="space-y-3" id="ubicacion">
        <h2 className="text-xl font-heading font-semibold text-foreground">2.1. Ubicación del dispositivo</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          La app móvil ClicyVoy accede a las coordenadas del dispositivo mediante los servicios de
          ubicación del sistema, con su permiso. La precisión depende de lo que autorice en el
          dispositivo. El inicio de sesión con Google no proporciona estos datos.
        </p>
        <ul className="text-sm text-muted-foreground space-y-2 list-disc list-inside">
          <li>
            <strong>Clientes.</strong> Si pulsa «Usar mi ubicación», la app usa una lectura de la
            posición para sugerir una dirección. Según la pantalla, la app la convierte con el
            servicio del sistema o envía las coordenadas al geocodificador Photon (alojado por Komoot).
            Puede escribir la dirección a mano. Si confirma el pedido, guardamos las direcciones y
            coordenadas asociadas al servicio cuando están disponibles.
          </li>
          <li>
            <strong>Conductores en primer plano.</strong> La app utiliza la ubicación para mostrar
            su posición en el mapa del servicio y ordenar las ofertas por cercanía.
          </li>
          <li>
            <strong>Conductores en segundo plano.</strong> Con su permiso, ClicyVoy recoge y envía
            periódicamente su posición durante un servicio activo, incluso cuando la app está
            cerrada o no la está usando, por ejemplo, con la pantalla bloqueada o mientras navega
            con otra app. La usamos para mostrar el trayecto en directo y avisar al cliente de
            que el conductor se acerca al punto de recogida o entrega. El seguimiento deja de
            recoger posiciones al finalizar o cancelar el servicio.
          </li>
          <li>
            <strong>Almacenamiento y acceso.</strong> Guardamos en Supabase las últimas
            coordenadas del conductor y su hora de actualización. Cada actualización sustituye
            la anterior en su perfil. Durante el servicio, el cliente y quienes tengan su enlace
            de seguimiento pueden ver la posición en el mapa. El mapa público de conductores
            disponibles puede mostrar una posición aproximada.
          </li>
        </ul>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Puede denegar o revocar el permiso desde los ajustes del dispositivo. Sin el permiso
          de segundo plano en Android, el cliente no podrá seguir al conductor en directo.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">3. Inicio de sesión con Google</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Si elige la opción «Continuar con Google» para registrarse o iniciar sesión, Google nos comunica únicamente la información básica de su perfil: su <strong>nombre</strong>, su <strong>dirección de correo electrónico</strong> y su <strong>foto de perfil</strong>. Usamos estos datos con la <strong>única finalidad</strong> de crear y autenticar su cuenta en ClicyVoy e identificarle dentro de la plataforma.
        </p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>No accedemos a ningún otro dato de su cuenta de Google (contactos, Gmail, Google Drive, calendario, ubicación, etc.).</li>
          <li>No vendemos ni cedemos esta información a terceros con fines publicitarios ni de ningún otro tipo.</li>
          <li>Solo la compartimos con los proveedores estrictamente necesarios para operar la plataforma (ver apartado 6).</li>
          <li>Puede revocar el acceso en cualquier momento desde la configuración de seguridad de su cuenta de Google (myaccount.google.com → Seguridad → Conexiones con terceros).</li>
        </ul>
        <p className="text-sm text-muted-foreground leading-relaxed">
          El uso y la transferencia de la información recibida de las APIs de Google se ajustan a la <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Política de Datos de Usuario de los Servicios de las APIs de Google</a>, incluidos sus requisitos de Uso Limitado (<em>Limited Use</em>).
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">4. Finalidad del tratamiento</h2>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li>Gestionar el registro y autenticación de usuarios (incluido el inicio de sesión con Google)</li>
          <li>Procesar y coordinar solicitudes de transporte</li>
          <li>Notificar a conductores de nuevos trabajos disponibles por correo electrónico</li>
          <li>Procesar pagos de forma segura</li>
          <li>Gestionar incidencias y resolución de conflictos</li>
          <li>Gestionar el programa de comerciales: atribuir clientes, calcular y pagar comisiones y prevenir el fraude</li>
          <li>Mejorar el servicio mediante análisis internos</li>
          <li>Cumplir con obligaciones legales</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">5. Base jurídica</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          El tratamiento de los datos se basa en la ejecución del contrato de servicio (Art. 6.1.b RGPD), el cumplimiento de obligaciones legales (Art. 6.1.c RGPD) y, cuando corresponda, el consentimiento del usuario (Art. 6.1.a RGPD). El inicio de sesión con Google se basa en su consentimiento, otorgado en la pantalla de autorización de Google. El programa de comerciales se basa en la ejecución de sus condiciones, aceptadas al activar el perfil (Art. 6.1.b RGPD), y la revisión antifraude y la atribución de clientes invitados, en el interés legítimo de ClicyVoy en un programa justo (Art. 6.1.f RGPD). Los datos de comisiones y pagos se conservan durante los plazos que exige la normativa fiscal.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">6. Proveedores y encargados del tratamiento</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Para prestar el servicio recurrimos a proveedores que tratan datos por cuenta de ClicyVoy, bajo las garantías exigidas por el RGPD:
        </p>
        <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
          <li><strong>Google</strong> — autenticación con «Continuar con Google» (inicio de sesión).</li>
          <li><strong>Supabase</strong> — base de datos, autenticación y almacenamiento de documentos.</li>
          <li><strong>Stripe</strong> — procesamiento de pagos con tarjeta (no almacenamos datos de tarjeta).</li>
          <li><strong>Resend</strong> — envío de correos transaccionales (invitaciones, avisos, recuperación de contraseña).</li>
          <li><strong>Vercel</strong> — alojamiento de la aplicación web.</li>
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">7. Conservación de datos</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Los datos se conservan durante el tiempo necesario para prestar el servicio y, posteriormente, durante los plazos legalmente exigibles. Los datos de conductores se conservan mientras la cuenta esté activa y hasta 5 años tras su baja para fines de auditoría. Si elimina su cuenta, los datos obtenidos a través de Google (nombre, email y foto) se suprimen junto con el resto de datos de la cuenta, salvo obligación legal de conservación.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">8. Derechos del usuario</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Conforme al RGPD, puede ejercer los derechos de acceso, rectificación, supresión, oposición, limitación y portabilidad de sus datos escribiendo a <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>. También puede presentar una reclamación ante la Agencia Española de Protección de Datos (aepd.es).
        </p>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Puede eliminar su cuenta directamente desde la app o siguiendo las instrucciones de la página <a href="/eliminar-cuenta" className="text-primary hover:underline">Eliminar tu cuenta</a>.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">9. Transferencias internacionales</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Algunos servicios de infraestructura utilizados por ClicyVoy pueden implicar transferencias de datos fuera del Espacio Económico Europeo. En tal caso, nos aseguramos de que existan garantías adecuadas conforme al RGPD (cláusulas contractuales tipo u otros mecanismos válidos).
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">10. Seguridad</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Aplicamos medidas técnicas y organizativas apropiadas para proteger sus datos contra acceso no autorizado, pérdida o destrucción, incluyendo cifrado en tránsito y en reposo. Los documentos de identidad y de los conductores se almacenan en un espacio privado accesible solo mediante enlaces firmados de acceso restringido.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="text-xl font-heading font-semibold text-foreground">11. Contacto</h2>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Para cualquier cuestión sobre esta Política de Privacidad o el tratamiento de sus datos, puede contactar con ClicyVoy en <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>.
        </p>
      </section>
      <JsonLd data={breadcrumbJsonLd([{ name: "Política de privacidad", path: "/privacidad" }])} />
    </div>
  );
}
