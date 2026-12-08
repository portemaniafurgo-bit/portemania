import Link from "next/link";

/**
 * Captación de conductores (home y cabecera de /ser-conductor).
 *
 * Los tres botones de Google Play que había aquí enlazaban a /ser-conductor y
 * la app de Android aún no existe: prometían una descarga imposible. Ahora el
 * llamamiento es al formulario real y la app se anuncia como lo que es,
 * próxima.
 *
 * `asPage`: en /ser-conductor el titular es el H1 de la página, va el texto
 * completo de Renato y el botón baja al formulario.
 */
const steps = [
  {
    num: "1",
    title: "Envía tu candidatura",
    desc: "Un formulario de dos minutos con tus datos y los de tu furgoneta.",
  },
  {
    num: "2",
    title: "Verificamos tu documentación",
    desc: "Carnet, DNI, seguro y alta de autónomo. Revisamos y te damos de alta.",
  },
  {
    num: "3",
    title: "Empieza a recibir servicios",
    desc: "Te avisamos de cada trabajo compatible con tu furgoneta en Albacete capital.",
  },
];

const perks = [
  "Tú decides cuándo empiezas y cuándo terminas",
  "Elige los portes que te compensan por tiempo y recorrido",
  "Cobra por cada servicio que completes",
];

export default function DriversSection({ asPage = false }) {
  const Title = asPage ? "h1" : "h2";
  const Subtitle = asPage ? "h2" : "h3";

  return (
    <section className="py-20 md:py-24 bg-gray-50 relative overflow-hidden">
      <div className="absolute top-0 left-0 w-64 h-64 bg-purple-100 rounded-full blur-3xl -translate-x-1/2 -translate-y-1/2 pointer-events-none" />

      <div className="max-w-7xl mx-auto px-6 relative z-10">
        <div className="bg-[#7145d6] rounded-3xl p-8 md:p-12 lg:p-16 shadow-2xl relative overflow-hidden">
          <div
            className="absolute inset-0 opacity-10"
            style={{
              backgroundImage: "radial-gradient(white 1px, transparent 1px)",
              backgroundSize: "24px 24px",
            }}
          />
          <div className="absolute -right-10 -bottom-10 opacity-10 pointer-events-none -rotate-12">
            <span className="material-symbols-outlined text-[350px] text-white">local_shipping</span>
          </div>

          <div className="relative z-10 max-w-3xl space-y-6">
            <div className="inline-flex items-center gap-2 bg-white/20 text-white px-4 py-2 rounded-full backdrop-blur-sm border border-white/30">
              <span className="material-symbols-outlined text-xl">person_pin_circle</span>
              <span className="font-semibold text-sm uppercase tracking-wider">Conductores</span>
            </div>

            <Title className="text-4xl md:text-5xl font-black text-white tracking-tight leading-tight">
              ¿Tienes una furgoneta?
              <br />
              Únete a ClicyVoy
            </Title>
            <Subtitle className="text-xl font-bold text-white">
              Buscamos autónomos con furgoneta en Albacete
            </Subtitle>

            {asPage ? (
              <>
                <p className="text-lg md:text-xl text-white/90 leading-relaxed font-light">
                  Soy repartidor autónomo. Trabajo 13 horas al día para llegar a un salario
                  medianamente digno. Hay días en los que miro la hora, sigo sin comer y todavía me
                  queda media ruta. Hasta para parar a ir al baño tengo que echar cuentas. Si tú
                  también repartes, seguramente sabes lo que es que te pregunten «¿a qué hora
                  vuelves?» y solo puedas contestar «cuando acabe».
                </p>
                <p className="text-lg md:text-xl text-white/90 leading-relaxed font-light">
                  Por eso he creado ClicyVoy. Si estás en mi situación, aquí tienes una oportunidad
                  de generar ingresos con tu furgoneta sin comprometerte a trabajar de sol a sol.
                  Puedes aceptar un porte en Albacete porque te viene bien el horario y dejar pasar
                  el siguiente porque hoy quieres llegar a casa a comer. Poder tomar esa decisión
                  es lo que yo echaba de menos en mi ruta.
                </p>
                <ul className="space-y-3">
                  {perks.map((perk) => (
                    <li key={perk} className="flex items-start gap-3 text-white/90">
                      <span className="material-symbols-outlined text-xl flex-shrink-0 text-white/80">
                        check_circle
                      </span>
                      {perk}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-lg md:text-xl text-white/90 leading-relaxed font-light">
                Soy repartidor autónomo y sé lo que es trabajar 13 horas sin saber cuándo vuelves a
                casa. Por eso he creado ClicyVoy: para que puedas elegir los portes que te
                compensan y decidir cuándo termina tu jornada.
              </p>
            )}

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <Link
                href={asPage ? "#candidatura" : "/ser-conductor"}
                className="bg-white text-[#7145d6] font-semibold px-7 py-3.5 rounded-full hover:bg-white/90 transition-colors shadow-lg"
              >
                {asPage ? "Enviar mi candidatura" : "Trabaja con tu furgoneta en Albacete"}
              </Link>
              <span className="text-sm text-white/70">
                App Android para conductores · próximamente
              </span>
            </div>
          </div>
        </div>

        <div className="mt-12 grid grid-cols-1 md:grid-cols-3 gap-6">
          {steps.map((step) => (
            <div key={step.num} className="bg-white rounded-3xl border border-gray-200 p-8">
              <div className="w-12 h-12 rounded-full bg-[#7145d6] text-white flex items-center justify-center font-bold text-xl shadow-md mb-5">
                {step.num}
              </div>
              <h3 className="text-xl font-bold text-gray-900 mb-2">{step.title}</h3>
              <p className="text-gray-500 leading-relaxed">{step.desc}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
