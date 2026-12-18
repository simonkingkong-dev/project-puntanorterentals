/**
 * Creación del lead BOOKING "pase lo que pase": una estancia pagada siempre debe quedar en
 * Hostfully con nombre, correo, idioma y número de huéspedes. El resto puede perderse.
 */
import { createHostfullyBookingLead, searchHostfullyLeadsByStay } from '@/lib/hostfully/client';

type Payload = Record<string, unknown>;

/** Dominio reservado: no llega a nadie. */
const PLACEHOLDER_EMAIL = 'revisar@example.com';

export interface BookingLeadContext {
  reservationId?: string;
  /** Datos tal como los escribió el huésped; van a la nota si hay que recortar el envío. */
  summary: string;
}

/** 401/403 (credenciales) y 429 (límite) no se arreglan recortando datos. */
function isPayloadRejection(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  const status = Number(/Hostfully API error (\d{3})/.exec(msg)?.[1]);
  return status >= 400 && status < 500 && ![401, 403, 429].includes(status);
}

function reducedPayloads(payload: Payload, summary: string): Payload[] {
  const guest = payload.guestInformation as Payload;
  const { firstName, lastName, email, fullName, preferredLocale, adultCount, childrenCount } = guest;
  const essential = { firstName, lastName, email, adultCount, childrenCount };
  const base: Payload = {
    type: payload.type,
    status: payload.status,
    propertyUid: payload.propertyUid,
    checkInLocalDateTime: payload.checkInLocalDateTime,
    checkOutLocalDateTime: payload.checkOutLocalDateTime,
    channel: payload.channel,
    // Es nuestro propio ID: permite reconocer la reserva y no duplicarla en un reintento.
    externalBookingId: payload.externalBookingId,
    notes: `${payload.notes ?? ''} REVISAR datos del huésped (Hostfully rechazó parte del envío): ${summary}`.trim(),
  };
  const strip = (o: Payload) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const locale = typeof preferredLocale === 'string' ? preferredLocale : undefined;
  return [
    // 1. Sin teléfono, precio ni referencias; idioma y huéspedes se conservan.
    { ...base, guestInformation: strip({ ...essential, fullName, preferredLocale: locale }) },
    // 2. Por si la API cambia al formato de idioma de v3.3 (objeto).
    ...(locale
      ? [{ ...base, guestInformation: strip({ ...essential, preferredLocale: { language: locale } }) }]
      : []),
    // 3. Sin idioma ni huéspedes: quedan en la nota.
    { ...base, guestInformation: { firstName, lastName, email } },
    // 4. Si lo rechazado es el correo o el nombre: que la reserva exista y los reales queden en la nota.
    {
      ...base,
      guestInformation: { firstName: 'REVISAR', lastName: 'Datos en la nota', email: PLACEHOLDER_EMAIL },
      notes: `${base.notes} Nombre real: ${String(fullName ?? `${firstName} ${lastName}`)}. Correo real: ${String(email)}.`,
    },
  ];
}

/**
 * Reserva ya creada para esta estancia (una respuesta perdida o una segunda ruta de
 * confirmación no deben duplicarla). Si la consulta falla, se sigue y se crea.
 */
async function findExistingBooking(payload: Payload, reservationId?: string): Promise<Payload | null> {
  const propertyUid = String(payload.propertyUid);
  const day = String(payload.checkInLocalDateTime).slice(0, 10);
  const outDay = String(payload.checkOutLocalDateTime).slice(0, 10);
  const email = String((payload.guestInformation as Payload).email ?? '').toLowerCase();
  try {
    const leads = await searchHostfullyLeadsByStay(propertyUid, day);
    const match = leads.find((lead) => {
      if (lead.type !== 'BOOKING' || /CANCEL|DECLIN/i.test(String(lead.status ?? ''))) return false;
      // Con referencia de otra reserva nuestra es otra estancia, aunque coincidan correo y fechas.
      if (lead.externalBookingId) return lead.externalBookingId === reservationId;
      const guest = lead.guestInformation as Payload | undefined;
      return (
        email !== '' &&
        String(guest?.email ?? '').toLowerCase() === email &&
        String(lead.checkInLocalDateTime ?? '').startsWith(day) &&
        String(lead.checkOutLocalDateTime ?? '').startsWith(outDay)
      );
    });
    return match ? (match as Payload) : null;
  } catch (e) {
    console.error('[Hostfully] No se pudo comprobar si la reserva ya existía:', e);
    return null;
  }
}

export async function createBookingLeadGuaranteed(
  payload: Payload,
  context: BookingLeadContext
): Promise<Payload> {
  const existing = await findExistingBooking(payload, context.reservationId);
  if (existing) return existing;

  let lastError: unknown;
  for (const attempt of [payload, ...reducedPayloads(payload, context.summary)]) {
    try {
      return await createHostfullyBookingLead(attempt);
    } catch (e) {
      lastError = e;
      if (!isPayloadRejection(e)) throw e;
      console.error('[Hostfully] Reserva rechazada; se reintenta con menos datos:', e);
    }
  }
  throw lastError;
}
