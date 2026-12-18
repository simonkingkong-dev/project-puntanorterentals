/**
 * Notas internas del cobro en Stripe: concepto, huésped, teléfono y correo.
 *
 * El nombre y el teléfono salen de la reserva, no de la tarjeta (quien paga puede ser otra
 * persona). Nombre, teléfono y correo van solo en `metadata`, que únicamente se ve en el panel de Stripe.
 * `description` (lista de pagos) la puede leer el navegador que paga, así que lleva solo el concepto.
 */
export interface PaymentNotesInput {
  propertyTitle?: string;
  guestName?: string;
  guestPhone?: string;
  guestEmail?: string;
  checkIn: Date;
  checkOut: Date;
  isModification?: boolean;
}

/** Stripe limita cada valor de metadata a 500 caracteres. */
const MAX_VALUE = 500;

function clean(v: string | undefined): string {
  return (v ?? '').replace(/\s+/g, ' ').trim();
}

function formatDay(d: Date): string {
  if (!Number.isFinite(d.getTime())) return '?';
  const [y, m, day] = d.toISOString().slice(0, 10).split('-');
  return `${day}/${m}/${y}`;
}

export function buildStripePaymentNotes(input: PaymentNotesInput): {
  description: string;
  metadata: {
    concepto: string;
    huesped_nombre: string;
    huesped_telefono: string;
    huesped_email: string;
  };
} {
  const kind = input.isModification ? 'Cambio de reserva' : 'Estancia';
  const property = clean(input.propertyTitle) || 'Punta Norte Rentals';
  const concept = `${kind}: ${property}, ${formatDay(input.checkIn)} a ${formatDay(input.checkOut)}`;
  const name = clean(input.guestName) || 'Sin nombre';
  const phone = clean(input.guestPhone) || 'Sin teléfono';
  const email = clean(input.guestEmail) || 'Sin correo';
  return {
    description: concept.slice(0, 1000),
    metadata: {
      concepto: concept.slice(0, MAX_VALUE),
      huesped_nombre: name.slice(0, MAX_VALUE),
      huesped_telefono: phone.slice(0, MAX_VALUE),
      huesped_email: email.slice(0, MAX_VALUE),
    },
  };
}
