"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useAuth } from "@/lib/AuthContext";
import { claimReferral } from "@/lib/partners";
import {
  clearRefCode,
  readStoredRefCode,
  readUrlRefCode,
  storeRefCode,
} from "@/lib/referral";

// Estado de módulo (no de componente): sobrevive a los dobles montajes del
// modo estricto y a los eventos de sesión repetidos.
let urlCode = null; // último ?ref= visto en la URL (vale aunque no haya almacenamiento)
let inFlight = false;
const settled = new Set(); // "usuario:código" ya resueltos en esta carga

/**
 * Guarda el ?ref=<código> de cualquier página y, cuando hay sesión, atribuye
 * el usuario al comercial UNA vez (partner_claim_referral). Silencioso: no
 * enseña nada, nunca bloquea ni rompe el login.
 */
export default function ReferralClaimer() {
  const { isAuthenticated, user } = useAuth();
  const pathname = usePathname();
  const userId = user?.id;

  useEffect(() => {
    const code = readUrlRefCode();
    if (code) {
      urlCode = code;
      storeRefCode(code);
    }
  }, [pathname]);

  useEffect(() => {
    if (!isAuthenticated || !userId) return;
    const code = urlCode || readStoredRefCode();
    if (!code) return;
    const key = `${userId}:${code}`;
    if (inFlight || settled.has(key)) return;

    inFlight = true;
    claimReferral(code)
      .then((result) => {
        if (result === "done") {
          settled.add(key);
          clearRefCode();
          if (urlCode === code) urlCode = null;
        }
        // "retry": se conserva para la próxima carga.
      })
      .catch(() => {})
      .finally(() => {
        inFlight = false;
      });
  }, [isAuthenticated, userId, pathname]);

  return null;
}
