import { buildStripePaymentNotes } from '@/lib/stripe-payment-notes';

describe('buildStripePaymentNotes', () => {
  const base = {
    propertyTitle: 'Estudio Céntrico',
    guestName: 'Ana  Pérez',
    guestPhone: '+52 984 000 0000',
    guestEmail: 'ana@example.com',
    checkIn: new Date('2026-12-18T05:00:00Z'),
    checkOut: new Date('2026-12-20T05:00:00Z'),
  };

  it('pone concepto, nombre de la reserva y teléfono', () => {
    const n = buildStripePaymentNotes(base);
    expect(n.metadata).toEqual({
      concepto: 'Estancia: Estudio Céntrico, 18/12/2026 a 20/12/2026',
      huesped_nombre: 'Ana Pérez',
      huesped_telefono: '+52 984 000 0000',
      huesped_email: 'ana@example.com',
    });
    // El navegador que paga puede leer la descripción: sin datos del huésped.
    expect(n.description).toBe('Estancia: Estudio Céntrico, 18/12/2026 a 20/12/2026');
  });

  it('distingue un cambio de reserva y no falla sin teléfono', () => {
    const n = buildStripePaymentNotes({ ...base, guestPhone: undefined, isModification: true });
    expect(n.metadata.concepto).toMatch(/^Cambio de reserva:/);
    expect(n.metadata.huesped_telefono).toBe('Sin teléfono');
  });
});
