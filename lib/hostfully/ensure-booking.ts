/**
 * Garantiza que una reserva confirmada (pagada) exista en Hostfully.
 *
 * La confirmación deja `hostfullySyncPending: true`; la llaman el webhook de Stripe, la ruta
 * de confirmación y el cron de holds, que reintenta hasta que la reserva queda creada.
 */
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';
import { trySyncBookingToHostfully, registerAndRecordHostfullyPayment } from '@/lib/hostfully/sync-booking-lead';
import { stripe } from '@/lib/stripe';

/** Evita que dos rutas creen la misma reserva a la vez. */
const LOCK_MS = 5 * 60 * 1000;

function toDate(v: unknown): Date {
  if (v instanceof Date) return v;
  if (v && typeof v === 'object' && 'toDate' in v) return (v as { toDate: () => Date }).toDate();
  return new Date(v as string | number);
}

export type EnsureBookingResult = 'created' | 'already' | 'busy' | 'skipped' | 'failed';

export async function ensureHostfullyBooking(reservationId: string): Promise<EnsureBookingResult> {
  // Con las escrituras apagadas no se crea nada: se deja pendiente para cuando se enciendan.
  if (process.env.HOSTFULLY_ENABLE_WRITES !== 'true') return 'skipped';
  const ref = adminDb.collection('reservations').doc(reservationId);
  try {
    const claim = await adminDb.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.data();
      if (!data || data.status !== 'confirmed') return { result: 'skipped' as const };
      if (data.hostfullyLeadUid) {
        if (data.hostfullySyncPending) tx.update(ref, { hostfullySyncPending: FieldValue.delete() });
        return { result: 'already' as const };
      }
      const lock = data.hostfullySyncLockAt ? toDate(data.hostfullySyncLockAt).getTime() : 0;
      if (Date.now() - lock < LOCK_MS) return { result: 'busy' as const };
      tx.update(ref, { hostfullySyncLockAt: new Date(), hostfullySyncPending: true });
      return { data };
    });
    if (!claim.data) return claim.result;
    const data = claim.data;

    const paymentIntentId = String(data.stripePaymentId ?? '');
    let paymentIntent: Awaited<ReturnType<typeof stripe.paymentIntents.retrieve>> | undefined;
    try {
      if (paymentIntentId) paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    } catch (e) {
      // La reserva se crea igual; solo falta el detalle del cobro.
      console.error('[Hostfully] No se pudo leer el pago en Stripe:', e);
    }
    const chargedAmount = paymentIntent
      ? (paymentIntent.amount_received ?? paymentIntent.amount ?? 0) / 100
      : undefined;

    const sync = await trySyncBookingToHostfully(String(data.propertyId), {
      reservationId,
      checkIn: toDate(data.checkIn),
      checkOut: toDate(data.checkOut),
      guestName: data.guestName,
      guestFirstName: data.guestFirstName,
      guestLastName: data.guestLastName,
      guestEmail: data.guestEmail,
      guestPhone: data.guestPhone,
      totalAmountUsd: Number(data.totalAmount) || undefined,
      guests: Number(data.guests) || 1,
      children: Number(data.children) || 0,
      locale: data.locale === 'en' ? 'en' : 'es',
      chargedAmount,
      chargedCurrency: paymentIntent?.currency,
      stripePaymentIntentId: paymentIntentId || undefined,
      warning: data.availabilityConflict ? 'posible choque de fechas con otra reserva.' : undefined,
    });

    if (!sync.synced) {
      const msg = sync.error instanceof Error ? sync.error.message : String(sync.error);
      await ref.update({
        hostfullySyncLockAt: FieldValue.delete(),
        hostfullySyncError: msg.slice(0, 500),
        hostfullySyncAttempts: FieldValue.increment(1),
      });
      return 'failed';
    }

    await ref.update({
      hostfullySyncPending: FieldValue.delete(),
      hostfullySyncLockAt: FieldValue.delete(),
      hostfullySyncError: FieldValue.delete(),
      hostfullySyncedAt: new Date(),
      ...(sync.leadUid ? { hostfullyLeadUid: sync.leadUid } : {}),
    });

    if (sync.leadUid && paymentIntentId && !paymentIntent) {
      await ref.update({
        hostfullyPaymentSync: { ok: false, error: 'No se pudo leer el pago en Stripe', at: new Date() },
      });
    }
    if (sync.leadUid && paymentIntent) {
      await registerAndRecordHostfullyPayment({
        reservationId,
        leadUid: sync.leadUid,
        amountUsd: Number(paymentIntent.metadata?.baseAmountUsd) || Number(data.totalAmount) || 0,
        chargedAmount: chargedAmount ?? 0,
        chargedCurrency: paymentIntent.currency || 'usd',
        stripePaymentIntentId: paymentIntent.id,
        paidAt: paymentIntent.created ? new Date(paymentIntent.created * 1000) : new Date(),
      });
    }
    return 'created';
  } catch (e) {
    console.error(`[Hostfully] ensureHostfullyBooking ${reservationId}:`, e);
    return 'failed';
  }
}

/** Cron: reintenta las reservas pagadas que todavía no están en Hostfully. */
export async function retryPendingHostfullyBookings(): Promise<{ retried: number; stillPending: number }> {
  const snap = await adminDb.collection('reservations').where('hostfullySyncPending', '==', true).get();
  let stillPending = 0;
  for (const doc of snap.docs) {
    const result = await ensureHostfullyBooking(doc.id);
    if (result === 'failed' || result === 'busy') stillPending++;
  }
  return { retried: snap.size, stillPending };
}
