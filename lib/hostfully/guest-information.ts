/**
 * `guestInformation` de Hostfully con cada campo en el formato que la API acepta.
 * Un solo campo mal formado hace que rechace la reserva entera (pasó con `preferredLocale`).
 */
import { resolveGuestCounts } from '@/lib/guest-counts';

export interface HostfullyGuestInput {
  guestName?: string;
  guestFirstName?: string;
  guestLastName?: string;
  guestEmail?: string;
  guestPhone?: string;
  /** Total de huéspedes (adultos + menores). */
  guests?: number;
  children?: number;
  locale?: string;
}

function clean(v: string | undefined): string {
  return (v ?? '').replace(/\s+/g, ' ').trim();
}

/** Solo dígitos y el `+` inicial; si no parece un teléfono, se omite. */
export function toHostfullyPhone(raw: string | undefined): string | undefined {
  const value = clean(raw);
  const digits = value.replace(/\D/g, '');
  if (digits.length < 7 || digits.length > 15) return undefined;
  return value.startsWith('+') ? `+${digits}` : digits;
}

export function buildHostfullyGuestInformation(input: HostfullyGuestInput): Record<string, unknown> {
  const fullName = clean(input.guestName);
  const [first, ...rest] = fullName.split(' ').filter(Boolean);
  const firstName = clean(input.guestFirstName) || first || 'Guest';
  const lastName = clean(input.guestLastName) || rest.join(' ') || 'Punta Norte';
  const info: Record<string, unknown> = {
    firstName,
    lastName,
    email: clean(input.guestEmail),
    fullName: fullName || `${firstName} ${lastName}`,
  };
  const phone = toHostfullyPhone(input.guestPhone);
  if (phone) info.phoneNumber = phone;
  if (Number(input.guests) > 0) {
    const counts = resolveGuestCounts(input);
    info.adultCount = counts.adults;
    info.childrenCount = counts.children;
  }
  // Texto ("es"), no objeto: la API v3.2 que usamos responde 400 "Invalid locale format".
  if (input.locale === 'es' || input.locale === 'en') info.preferredLocale = input.locale;
  return info;
}
