/**
 * Candado por reserva para las operaciones que mueven dinero o fechas: sin él, dos peticiones
 * a la vez leen el mismo total y reembolsan dos veces.
 */
import { FieldValue } from 'firebase-admin/firestore';
import { adminDb } from '@/lib/firebase-admin';

const LOCK_MS = 60 * 1000;

/** `false` si otra petición ya lo tiene. Si la reserva no existe no hay nada que proteger. */
export async function claimReservationLock(reservationId: string): Promise<boolean> {
  const ref = adminDb.collection('reservations').doc(reservationId);
  return adminDb.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return true;
    const lockedAt = snap.data()?.moneyLockAt?.toDate?.()?.getTime() ?? 0;
    if (Date.now() - lockedAt < LOCK_MS) return false;
    tx.update(ref, { moneyLockAt: new Date() });
    return true;
  });
}

export async function releaseReservationLock(reservationId: string): Promise<void> {
  try {
    await adminDb.collection('reservations').doc(reservationId).update({ moneyLockAt: FieldValue.delete() });
  } catch {
    // Reserva inexistente o fallo puntual: el candado caduca solo.
  }
}
