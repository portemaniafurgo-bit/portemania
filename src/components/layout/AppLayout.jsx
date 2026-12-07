"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/AuthContext";
import Logo from "@/components/common/Logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  Home, Package, Clock, User, Settings, Users, Euro,
  Truck, BarChart3, AlertTriangle, Menu, X, LogOut, ChevronRight, LayoutDashboard, Handshake,
} from "lucide-react";
import { useState } from "react";
import { canSeePartnerProgram, useIsPartner, useProgramSettings } from "@/lib/partners";
import { useClientOrderNews } from "@/lib/orderNews";
import { useDriverActivity } from "@/lib/driverActivity";

const clientNav = [
  { label: "Inicio", icon: Home, path: "/dashboard" },
  { label: "Nuevo transporte", icon: Package, path: "/new-request" },
  { label: "Mis pedidos", icon: Clock, path: "/my-orders" },
  { label: "Perfil", icon: User, path: "/profile" },
  { label: "Gana con ClicyVoy", icon: Handshake, path: "/partner", partnerEntry: true },
  { label: "Página principal", icon: ChevronRight, path: "/" },
];

const driverNav = [
  { label: "Panel", icon: Home, path: "/driver" },
  { label: "Solicitudes", icon: Package, path: "/driver/requests" },
  { label: "Historial", icon: Clock, path: "/driver/history" },
  { label: "Ganancias", icon: BarChart3, path: "/driver/earnings" },
  { label: "Perfil", icon: User, path: "/driver/profile" },
  { label: "Gana con ClicyVoy", icon: Handshake, path: "/partner", partnerEntry: true },
  { label: "Administración", icon: Settings, path: "/admin" },
];

// partners: «Comerciales» del admin; solo sale cuando la base de datos tiene
// el programa instalado (se puede leer app_settings.partner_program).
// partnerEntry: «Gana con ClicyVoy»; sale si el programa está encendido y
// abierto al público, si el usuario ya es comercial o si es del personal
// (con el programa instalado). Ver canSeePartnerProgram.
// staffOk: visible también para empleados (rol 'staff'); el resto solo admin.
const adminNav = [
  { label: "Operación", icon: LayoutDashboard, path: "/admin", staffOk: true },
  { label: "Pedidos", icon: Package, path: "/admin/orders", staffOk: true },
  { label: "Conductores", icon: Truck, path: "/admin/drivers" },
  { label: "Usuarios", icon: Users, path: "/admin/users" },
  { label: "Incidencias", icon: AlertTriangle, path: "/admin/incidents", staffOk: true },
  { label: "Blog", icon: Package, path: "/admin/blog" },
  { label: "Finanzas", icon: Euro, path: "/admin/finance" },
  { label: "Comerciales", icon: Handshake, path: "/admin/partners", partners: true },
  { label: "Estadísticas", icon: BarChart3, path: "/admin/stats" },
  { label: "Ajustes", icon: Settings, path: "/admin/settings" },
  { label: "Gana con ClicyVoy", icon: Handshake, path: "/partner", staffOk: true, partnerEntry: true },
  { label: "Página principal", icon: ChevronRight, path: "/", staffOk: true },
];

const ADMIN_EMAIL = "renato.0550.calero@gmail.com";

export default function AppLayout({ children }) {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const role = user?.role || "user";

  const isAdmin = user?.email === ADMIN_EMAIL || role === "admin";

  // Determinar el nav según la ruta actual (más fiable que el rol de plataforma)
  const baseDriverNav = isAdmin
    ? driverNav
    : driverNav.filter((item) => item.path !== "/admin");
  const staffNav = isAdmin ? adminNav : adminNav.filter((item) => item.staffOk);
  // /partner es de todos los roles: ahí el menú sale del rol (un conductor
  // conserva el suyo y puede volver a su panel; admin y empleados, el suyo).
  const programSettings = useProgramSettings();
  const programInstalled = !!programSettings;
  const isPartner = useIsPartner(user?.id);
  const showPartnerEntry = canSeePartnerProgram(programSettings, user, isPartner);
  const roleNav = pathname.startsWith("/admin")
    ? staffNav
    : pathname.startsWith("/driver")
    ? baseDriverNav
    : pathname.startsWith("/partner")
    ? role === "driver"
      ? baseDriverNav
      : isAdmin || role === "staff"
      ? staffNav
      : clientNav
    : clientNav;
  // Pedidos con novedad sin ver (contraoferta, cancelación del conductor,
  // fecha propuesta): número junto a «Mis pedidos». Solo en el menú de cliente.
  const orderNews = useClientOrderNews(user?.id, pathname, roleNav === clientNav);
  // Zona de conductor abierta = actividad (0035): evita que el job de
  // inactividad apague a quien trabaja desde la web.
  useDriverActivity(user?.id, pathname.startsWith("/driver"));
  const navItems = roleNav.filter(
    (item) => (!item.partners || programInstalled) && (!item.partnerEntry || showPartnerEntry),
  );

  return (
    <div className="min-h-screen bg-background flex">
      {/* Mobile overlay */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 z-40 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={cn(
          "fixed lg:sticky top-0 left-0 h-screen w-64 bg-card border-r border-border z-50 flex flex-col transition-transform duration-300",
          sidebarOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"
        )}
      >
        <div className="p-5 border-b border-border flex items-center justify-between">
          <Link href="/" onClick={() => setSidebarOpen(false)}>
            <Logo size="small" />
          </Link>
          <button className="lg:hidden" onClick={() => setSidebarOpen(false)}>
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const isActive = pathname === item.path;
            return (
              <Link
                key={item.path}
                href={item.path}
                onClick={() => setSidebarOpen(false)}
                className={cn(
                  "flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-medium transition-all",
                  isActive
                    ? "bg-primary text-primary-foreground shadow-md"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                )}
              >
                <item.icon className="w-4.5 h-4.5" />
                <span className="flex-1">{item.label}</span>
                {item.path === "/my-orders" && orderNews > 0 && (
                  <span
                    className="min-w-5 h-5 px-1.5 rounded-full bg-destructive text-white text-xs font-bold flex items-center justify-center"
                    aria-label={`${orderNews} pedidos con novedades`}
                  >
                    {orderNews > 9 ? "9+" : orderNews}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-border">
          <div className="flex items-center gap-3 mb-3">
            <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center">
              <span className="text-sm font-bold text-primary">
                {user?.full_name?.[0]?.toUpperCase() || "U"}
              </span>
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">
                {user?.full_name || "Usuario"}
              </p>
              <p className="text-xs text-muted-foreground capitalize">{role}</p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-start text-muted-foreground hover:text-destructive"
            onClick={() => logout("/")}
          >
            <LogOut className="w-4 h-4 mr-2" />
            Cerrar sesión
          </Button>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 min-w-0">
        {/* Mobile header */}
        <div className="lg:hidden sticky top-0 z-30 bg-card/80 backdrop-blur-lg border-b border-border px-4 py-3 flex items-center gap-3">
          <button onClick={() => setSidebarOpen(true)} className="relative" aria-label="Abrir menú">
            <Menu className="w-5 h-5 text-foreground" />
            {orderNews > 0 && (
              <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-destructive" />
            )}
          </button>
          <Logo size="small" />
        </div>
        <div className="p-4 sm:p-6 lg:p-8 max-w-7xl">{children}</div>
      </main>
    </div>
  );
}
