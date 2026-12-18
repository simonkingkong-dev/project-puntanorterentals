import { trySyncBookingToHostfully } from '@/lib/hostfully/sync-booking-lead';
import { createHostfullyBookingLead } from '@/lib/hostfully/client';

jest.mock('@/lib/firebase-admin', () => ({ adminDb: {} }));
jest.mock('@/lib/firebase-admin-queries', () => ({
  getPropertyByIdAdmin: jest.fn(async () => ({ hostfullyPropertyId: 'prop-1' })),
}));
jest.mock('@/lib/hostfully/holds', () => ({
  placeHostfullyHold: jest.fn(),
  releaseHostfullyHold: jest.fn(),
}));
jest.mock('@/lib/hostfully/client', () => ({
  createHostfullyBookingLead: jest.fn(async () => ({ lead: { uid: 'lead-1' } })),
  extractLeadUid: () => 'lead-1',
  registerHostfullyLeadPayment: jest.fn(),
}));

describe('trySyncBookingToHostfully', () => {
  const previous = process.env.HOSTFULLY_ENABLE_WRITES;
  beforeAll(() => { process.env.HOSTFULLY_ENABLE_WRITES = 'true'; });
  afterAll(() => { process.env.HOSTFULLY_ENABLE_WRITES = previous; });

  it('manda el idioma como texto y los horarios de entrada y salida', async () => {
    await trySyncBookingToHostfully('p1', {
      reservationId: 'res-1',
      checkIn: new Date(2026, 11, 18),
      checkOut: new Date(2026, 11, 20),
      locale: 'es',
    });
    const payload = (createHostfullyBookingLead as jest.Mock).mock.calls[0][0];
    // Hostfully rechaza un objeto aquí con 400 "Invalid locale format".
    expect(payload.guestInformation.preferredLocale).toBe('es');
    expect(payload.checkInLocalDateTime).toBe('2026-12-18T15:00:00');
    expect(payload.checkOutLocalDateTime).toBe('2026-12-20T11:00:00');
  });

  it('si Hostfully rechaza un dato (400), reintenta con lo mínimo y lo deja en la nota', async () => {
    const create = createHostfullyBookingLead as jest.Mock;
    create.mockClear();
    create.mockRejectedValueOnce(new Error('Hostfully API error 400: formato'));
    const result = await trySyncBookingToHostfully('p1', {
      reservationId: 'res-1',
      checkIn: new Date(2026, 11, 18),
      checkOut: new Date(2026, 11, 20),
      guestName: 'Ana Pérez',
      guestEmail: 'ana@example.com',
      guestPhone: '+52 984 000 0000',
      totalAmountUsd: 100,
      guests: 3,
      children: 1,
      locale: 'es',
    });
    expect(result).toEqual({ synced: true, leadUid: 'lead-1' });
    const retry = create.mock.calls[1][0];
    expect(retry.guestInformation).toEqual({ firstName: 'Ana', lastName: 'Pérez', email: 'ana@example.com' });
    expect(retry.notes).toContain('REVISAR');
    expect(retry.notes).toContain('+52 984 000 0000');
    expect(retry.externalBookingId).toBe('res-1');
  });
});
