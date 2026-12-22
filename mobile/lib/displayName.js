/**
 * Nombre que ve la otra parte. Con Apple el nombre es opcional y el correo
 * puede ser uno oculto (…@privaterelay.appleid.com), que no dice nada a nadie:
 * en ese caso se usa el texto genérico.
 */
export function displayName(user, generic) {
  const name = String(user?.user_metadata?.full_name || "").trim();
  if (name) return name;
  const email = user?.email || "";
  return email && !/@privaterelay\.appleid\.com$/i.test(email) ? email : generic;
}
