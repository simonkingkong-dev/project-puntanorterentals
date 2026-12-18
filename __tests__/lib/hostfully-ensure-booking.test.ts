import { ensureHostfullyBooking } from '@/lib/hostfully/ensure-booking';
import { trySyncBookingToHostfully } from '@/lib/hostfully/sync-booking-lead';

let doc: Record<string, unknown>;
const apply = (patch: Record<string, unknown>) => {
  for (const [k, v] of Object.entries(patch)) {
    if (v === 'DELETE') delete doc[k];
    else doc[k] = v;
  }
};
jest.mock('firebase-admin/firestore', () => ({
  FieldValue: { delete: () => 'DELETE', increment: (n: number) => n },
}));
jest.mock('@/lib/firebase-admin', () => {
  const ref = { update: async (p: Record<string, unknown>) => apply(p) };
  return {
    adminDb: {
      collection: () => ({ doc: () => ref }),
      runTransaction: async (fn: (tx: unknown) => unknown) =>
        fn({ get: async () => ({ data: () => doc }), update: (_r: unknown, p: Record<string, unknown>) => apply(p) }),
    },
  };
});
jest.mock('@/lib/stripe', () => ({ stripe: { paymentIntents: { retrieve: jest.fn() } } }));
jest.mock('@/lib/hostfully/sync-booking-lead', () => ({
  trySyncBookingToHostfully: jest.fn(),
  registerAndRecordHostfullyPayment: jest.fn(),
}));

const sync = trySyncBookingToHostfully as jest.Mock;

describe('ensureHostfullyBooking', () => {
  const previous = process.env.HOSTFULLY_ENABLE_WRITES;
  afterAll(() => { process.env.HOSTFULLY_ENABLE_WRITES = previous; });

  beforeEach(() => {
    process.env.HOSTFULLY_ENABLE_WRITES = 'true';
    sync.mockReset();
    doc = {
      status: 'confirmed', propertyId: 'p1', hostfullySyncPending: true,
      checkIn: new Date(2026, 11, 18), checkOut: new Date(2026, 11, 20),
    };
  });

  it('si falla, la reserva queda pendiente para que el cron la reintente', async () => {
    sync.mockResolvedValueOnce({ synced: false, error: new Error('Hostfully API error 503') });
    await expect(ensureHostfullyBooking('res-1')).resolves.toBe('failed');
    expect(doc.hostfullySyncPending).toBe(true);
    expect(doc.hostfullySyncLockAt).toBeUndefined();
  });

  it('al crearse deja de estar pendiente y guarda el UID', async () => {
    sync.mockResolvedValueOnce({ synced: true, leadUid: 'lead-1' });
    await expect(ensureHostfullyBooking('res-1')).resolves.toBe('created');
    expect(doc.hostfullySyncPending).toBeUndefined();
    expect(doc.hostfullyLeadUid).toBe('lead-1');
  });

  it('no crea otra mientras una ruta la está creando', async () => {
    doc.hostfullySyncLockAt = new Date();
    await expect(ensureHostfullyBooking('res-1')).resolves.toBe('busy');
    expect(sync).not.toHaveBeenCalled();
  });
});
