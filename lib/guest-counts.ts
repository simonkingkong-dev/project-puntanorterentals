/**
 * Huéspedes de una reserva: adultos y menores (3 a 17 años).
 *
 * `guests` (adultos + menores) sigue siendo el total: con él se calcula el huésped extra, así que
 * un menor paga igual que un adulto. Los infantes (menos de 3 años) no se capturan ni se cobran.
 * Toda reserva lleva al menos un adulto.
 */
export interface GuestCounts {
  adults: number;
  children: number;
  guests: number;
}

function toCount(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Lee el desglose de una reserva. Las anteriores a este cambio solo tienen el total: cuentan como
 * adultos. Si el total cambió después (modificación o panel), los menores se recortan para que
 * siempre quede un adulto.
 */
export function resolveGuestCounts(input: { guests?: unknown; children?: unknown }): GuestCounts {
  const guests = toCount(input.guests) || 1;
  const children = Math.min(toCount(input.children), guests - 1);
  return { guests, children, adults: guests - children };
}

/** Valida lo que manda el navegador al crear la reserva. */
export function validateGuestCounts(
  input: { adults?: unknown; children?: unknown; guests?: unknown },
  maxGuests?: number
): { ok: true; counts: GuestCounts } | { ok: false; error: string } {
  const children = toCount(input.children);
  // Páginas abiertas antes de este cambio solo mandan el total.
  const adults = input.adults === undefined ? toCount(input.guests ?? 1) - children : toCount(input.adults);
  if (adults < 1) return { ok: false, error: 'La reserva necesita al menos un adulto' };
  const guests = adults + children;
  if (maxGuests && guests > maxGuests) {
    return { ok: false, error: `Esta propiedad acepta máximo ${maxGuests} huéspedes` };
  }
  return { ok: true, counts: { adults, children, guests } };
}

/** "2 adultos, 1 menor" / "2 adults, 1 child". */
export function formatGuestCounts(
  input: { guests?: unknown; children?: unknown },
  locale: 'es' | 'en' = 'es'
): string {
  const { adults, children } = resolveGuestCounts(input);
  const [adult, adultMany, child, childMany] =
    locale === 'en' ? ['adult', 'adults', 'child', 'children'] : ['adulto', 'adultos', 'menor', 'menores'];
  const parts = [`${adults} ${adults === 1 ? adult : adultMany}`];
  if (children > 0) parts.push(`${children} ${children === 1 ? child : childMany}`);
  return parts.join(', ');
}
