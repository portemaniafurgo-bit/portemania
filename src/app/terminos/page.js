import PreciosVigentes from "./PreciosVigentes";
import ProgramaComerciales from "./ProgramaComerciales";

export const metadata = {
  title: "Términos y Condiciones — ClicyVoy",
};

// Correo de contacto público (debe coincidir con el de la Política de Privacidad).
const CONTACT_EMAIL = "portemaniafurgo@gmail.com";

export default function TerminosPage() {
  return (
    <div className="max-w-3xl mx-auto px-4 py-12">
      <div className="space-y-8">
        <div>
          <h1 className="text-3xl font-display font-bold text-foreground">Términos y Condiciones</h1>
          <p className="text-sm text-muted-foreground mt-2">Última actualización: julio de 2026</p>
        </div>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">1. Objeto del servicio e identificación</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            <strong>ClicyVoy</strong> (con sede en Albacete, España; web <strong>https://clicyvoy.es</strong>; contacto <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>) es una plataforma digital que conecta a particulares y empresas con conductores autónomos verificados para la realización de servicios de transporte de mercancías y mudanzas dentro del municipio de <strong>Albacete capital</strong> (códigos postales 02001–02008). ClicyVoy actúa únicamente como intermediario y no es parte del contrato de transporte entre el cliente y el conductor.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">2. Ámbito geográfico</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            El servicio opera exclusivamente en Albacete capital. No se aceptan solicitudes con origen o destino fuera de los códigos postales indicados. El sistema valida automáticamente el código postal de las direcciones introducidas.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">3. Tipos de vehículo y precios</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            ClicyVoy ofrece dos tamaños de furgoneta (precios vigentes):
          </p>
          <PreciosVigentes />
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">4. Condiciones de recogida y entrega</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Todos los servicios son <strong>a pie de calle (curbside)</strong>. El conductor no está obligado a subir a pisos, áticos, sótanos ni realizar ningún tipo de montaje o desmontaje de muebles. La mercancía debe estar accesible en la puerta del edificio o en planta baja en el momento de la recogida.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">5. Obligaciones del cliente</h2>
          <ul className="text-sm text-muted-foreground space-y-1 list-disc list-inside">
            <li>Proporcionar información veraz sobre la mercancía y las direcciones.</li>
            <li>En los servicios que la piden (porte, mini mudanza y compra en tienda), subir al menos una fotografía de la mercancía antes de confirmar la solicitud. El envío de paquetes no la pide.</li>
            <li>Tener la mercancía lista y accesible a la hora acordada.</li>
            <li>No transportar artículos ilegales, peligrosos o prohibidos por la normativa vigente.</li>
            <li>En los envíos de paquetes, declarar qué envía. Al publicar el pedido, el cliente declara que el contenido no es mercancía prohibida.</li>
            <li>Abonar el precio del servicio según el método de pago seleccionado.</li>
          </ul>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">6. Conductores verificados</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Todos los conductores de ClicyVoy pasan por un proceso de verificación de identidad, licencia de conducción y seguro del vehículo antes de ser activados en la plataforma. ClicyVoy no garantiza la disponibilidad inmediata de conductores en todo momento.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">7. Cuenta de usuario y acceso</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Para usar determinadas funciones es necesario registrarse. Puede crear su cuenta con correo y contraseña o mediante la opción «Continuar con Google». Si utiliza el inicio de sesión con Google, dicho acceso queda sujeto también a los términos de Google, y ClicyVoy tratará los datos recibidos conforme a su <a href="/privacidad" className="text-primary hover:underline">Política de Privacidad</a>. El usuario es responsable de mantener la confidencialidad de sus credenciales y de la actividad realizada desde su cuenta.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">8. Cancelaciones</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            El cliente puede cancelar una solicitud mientras esté en estado <em>pendiente</em> (sin conductor asignado) sin coste alguno. Una vez aceptada por un conductor, la cancelación puede implicar cargos según la política vigente en el momento del servicio.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">9. Responsabilidad</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Solo se prestan los servicios contratados en el pedido: lo que no se haya contratado (por ejemplo, la ayuda del conductor para cargar, las plantas sin ascensor o las paradas adicionales) no se presta. Al aceptar un pedido, el conductor comprueba con la descripción y las fotos del cliente que la carga cabe en su vehículo.
          </p>
          <p className="text-sm text-muted-foreground leading-relaxed">
            ClicyVoy no se responsabiliza de daños a la mercancía salvo que se haya contratado el seguro opcional. En caso de incidencia, el cliente debe reportarla a través de la plataforma en un plazo máximo de 24 horas tras la entrega. El seguro cubre hasta el valor declarado de los bienes transportados, sujeto a las condiciones del asegurador.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">10. Modificaciones</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            ClicyVoy se reserva el derecho a modificar estos términos en cualquier momento. Los cambios serán comunicados a los usuarios registrados por correo electrónico con un preaviso mínimo de 15 días.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">11. Legislación aplicable</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Estos términos se rigen por la legislación española. Para cualquier controversia, las partes se someten a los juzgados y tribunales de Albacete.
          </p>
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-heading font-semibold text-foreground">12. Contacto</h2>
          <p className="text-sm text-muted-foreground leading-relaxed">
            Para cualquier consulta sobre estas condiciones puede escribir a <a href={`mailto:${CONTACT_EMAIL}`} className="text-primary hover:underline">{CONTACT_EMAIL}</a>.
          </p>
        </section>
      </div>

      {/* Apartado 13, el último y fuera de la lista espaciada: su contenedor
          (#comerciales) siempre está, pero solo se rellena con el programa
          encendido y abierto al público, o para el personal. Vacío no ocupa
          sitio y la numeración de arriba sigue siendo correlativa. */}
      <ProgramaComerciales number={13} />
    </div>
  );
}
