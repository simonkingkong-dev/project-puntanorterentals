import { claimReservationLock, releaseReservationLock } from '@/lib/reservation-lock';
import { toCalendarDate } from '@/lib/calendar-day';
import { NextRequest, NextResponse } from 'next/server';
import { stripe } from '@/lib/stripe';
import { adminDb } from '@/lib/firebase-admin';
import { sendConfirmationEmail } from '@/lib/mail';
import { Reservation } from '@/lib/types';
import { updatePropertyAvailabilityAdmin } from '@/lib/firebase-admin-queries';
import { generateDateRange } from '@/lib/utils/date';
import { ensureHostfullyBooking } from '@/lib/hostfully/ensure-booking';
import { checkPropertyAvailability } from '@/app/(public)/properties/actions';
import { paymentDisplayFromIntent } from '@/lib/stripe-payment-display';

/** Desde aquí se anotan los pagos ya aplicados (`appliedPaymentIntentIds`). */
const APPLIED_LEDGER_SINCE = Date.parse('2026-12-18T21:19:29Z') / 1000;

function toDateSafe(v: unknown): Date {
  if (v instanceof Date) return v;
  if (v && typeof v === 'object' && 'toDate' in v) {
    const t = v as { toDate: () => Date };
    if (typeof t.toDate === 'function') return t.toDate();
  }
  return new Date(v as string | number);
}

function parseReservationDate(v: unknown): Date | null {
  if (v == null) return null;
  const d = toDateSafe(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

/**
 * POST /api/reservations/confirm-by-payment-intent
 * Verifica con Stripe que el pago fue exitoso y confirma la reserva al instante
 * (no depende del webhook para que el usuario vea la confirmación).
 * Si metadata.modification === '1', aplica pendingModification a la reserva confirmada.
 */
export async function POST(request: NextRequest) {
  let lockedId: string | null = null;
  try {
    const { payment_intent_id } = await request.json();
    if (!payment_intent_id || typeof payment_intent_id !== 'string') {
      return NextResponse.json({ error: 'payment_intent_id requerido' }, { status: 400 });
    }

    const paymentIntent = await stripe.paymentIntents.retrieve(payment_intent_id);
    if (paymentIntent.status !== 'succeeded') {
      return NextResponse.json({ error: 'El pago aún no ha sido confirmado' }, { status: 400 });
    }

    const reservationId = paymentIntent.metadata?.reservationId;
    if (!reservationId) {
      return NextResponse.json({ error: 'Reserva no asociada al pago' }, { status: 400 });
    }

    const isModification = paymentIntent.metadata?.modification === '1';

    // Aplicar un cambio pagado no puede cruzarse con un reembolso o una cancelación.
    if (isModification) {
      if (!(await claimReservationLock(reservationId))) {
        return NextResponse.json({ error: 'Hay otro cambio en curso para esta reserva' }, { status: 409 });
      }
      lockedId = reservationId;
    }

    const reservationRef = adminDb.collection('reservations').doc(reservationId);
    const reservationSnap = await reservationRef.get();
    if (!reservationSnap.exists) {
      return NextResponse.json({ error: 'Reserva no encontrada' }, { status: 404 });
    }

    const data = reservationSnap.data()!;

    // Ni un pago de cambio confirma una reserva, ni un pago ya usado revive una cancelada.
    if (
      (isModification && data.status !== 'confirmed') ||
      (data.status === 'cancelled' && data.stripePaymentId === paymentIntent.id)
    ) {
      return NextResponse.json({ error: 'Este pago ya no puede confirmar la reserva' }, { status: 409 });
    }

    if (isModification && data.status === 'confirmed') {
      const pending = data.pendingModification as {
        newCheckIn: { toDate?: () => Date } | Date;
        newCheckOut: { toDate?: () => Date } | Date;
        newGuests?: number;
        newTotal?: number;
      } | undefined;
      if (!pending?.newCheckIn || !pending?.newCheckOut) {
        return NextResponse.json({ error: 'Modificación pendiente no encontrada' }, { status: 400 });
      }
      const oldCheckIn = data.checkIn?.toDate?.() ?? new Date(data.checkIn);
      const oldCheckOut = data.checkOut?.toDate?.() ?? new Date(data.checkOut);
      const newCheckIn = toCalendarDate(toDateSafe(pending.newCheckIn));
      const newCheckOut = toCalendarDate(toDateSafe(pending.newCheckOut));
      const newGuests = pending.newGuests ?? data.guests ?? 1;
      const newTotal = Number(pending.newTotal);
      // Un pago solo sirve para el cambio que pagó y una sola vez.
      const applied = (data.appliedPaymentIntentIds ?? []) as string[];
      const due = newTotal - Number(data.totalAmount);
      if (
        applied.includes(paymentIntent.id) ||
        paymentIntent.created < APPLIED_LEDGER_SINCE ||
        !(Math.abs(Number(paymentIntent.metadata?.baseAmountUsd) - due) <= 0.01)
      ) {
        return NextResponse.json({ error: 'El pago no corresponde a la modificación pendiente' }, { status: 409 });
      }
      const propertyId = data.propertyId as string;

      const oldDateStrings = generateDateRange(oldCheckIn, oldCheckOut);
      const newDateStrings = generateDateRange(newCheckIn, newCheckOut);
      await updatePropertyAvailabilityAdmin(propertyId, oldDateStrings, true);
      await updatePropertyAvailabilityAdmin(propertyId, newDateStrings, false);

      await reservationRef.update({
        checkIn: newCheckIn,
        checkOut: newCheckOut,
        guests: newGuests,
        totalAmount: newTotal,
        pendingModification: null,
        appliedPaymentIntentIds: [...applied, paymentIntent.id],
        updatedAt: new Date(),
      });

      const updatedSnap = await reservationRef.get();
      const updated = updatedSnap.data()!;
      const checkIn = updated.checkIn?.toDate?.() ?? new Date(updated.checkIn);
      const checkOut = updated.checkOut?.toDate?.() ?? new Date(updated.checkOut);
      let propertyTitle: string | undefined;
      if (propertyId) {
        const propSnap = await adminDb.collection('properties').doc(propertyId).get();
        propertyTitle = propSnap.exists ? (propSnap.data()?.title as string) : undefined;
      }
      return NextResponse.json({
        id: reservationSnap.id,
        ...updated,
        checkIn,
        checkOut,
        createdAt: updated.createdAt?.toDate?.() ?? new Date(updated.createdAt),
        propertyTitle,
        ...paymentDisplayFromIntent(paymentIntent),
      });
    }

    if (data.status === 'confirmed') {
      if (data.hostfullySyncPending) await ensureHostfullyBooking(reservationId);
      const checkIn = data.checkIn?.toDate?.() ?? new Date(data.checkIn);
      const checkOut = data.checkOut?.toDate?.() ?? new Date(data.checkOut);
      let propertyTitle: string | undefined;
      if (data.propertyId) {
        const propSnap = await adminDb.collection('properties').doc(data.propertyId as string).get();
        propertyTitle = propSnap.exists ? (propSnap.data()?.title as string) : undefined;
      }
      return NextResponse.json({
        id: reservationSnap.id,
        ...data,
        checkIn,
        checkOut,
        createdAt: data.createdAt?.toDate?.() ?? new Date(data.createdAt),
        propertyTitle,
        ...paymentDisplayFromIntent(paymentIntent),
      });
    }

    let availabilityConflict = false;
    const pendingCheckIn = parseReservationDate(data.checkIn);
    const pendingCheckOut = parseReservationDate(data.checkOut);
    if (pendingCheckIn && pendingCheckOut && pendingCheckIn < pendingCheckOut) {
      // Post-pago: mismas precauciones que el webhook.
      const availability = await checkPropertyAvailability(data.propertyId as string, pendingCheckIn, pendingCheckOut, {
        excludeReservationId: reservationSnap.id,
        includePendingHolds: false,
        enforceStayRules: false,
        alreadyPaid: true,
      });
      if (!availability.available) {
        // Ya está cobrada: la reserva se crea igual y queda marcada para revisarla.
        console.error('[confirm-by-payment-intent] Posible choque de fechas:', reservationId);
        availabilityConflict = true;
      }
    }

    const confirmedAt = new Date();
    const modifyToken = crypto.randomUUID();
    await reservationRef.update({
      status: 'confirmed',
      stripePaymentId: paymentIntent.id,
      confirmedAt,
      modifyToken,
      hostfullySyncPending: true,
      ...(availabilityConflict ? { availabilityConflict: true } : {}),
      updatedAt: new Date(),
    });

    const updatedSnap = await reservationRef.get();
    const updated = updatedSnap.data()!;
    const checkIn = parseReservationDate(updated.checkIn?.toDate?.() ?? updated.checkIn);
    const checkOut = parseReservationDate(updated.checkOut?.toDate?.() ?? updated.checkOut);
    if (checkIn == null || checkOut == null || checkIn >= checkOut) {
      return NextResponse.json(
        { error: 'Datos de reserva inválidos: fechas faltantes o inválidas' },
        { status: 400 }
      );
    }
    const propertyId = updated.propertyId as string;

    const reservationData = {
      id: reservationSnap.id,
      ...updated,
      checkIn,
      checkOut,
      createdAt: updated.createdAt?.toDate?.() ?? new Date(updated.createdAt),
    } as Reservation;

    const propSnap = propertyId
      ? await adminDb.collection('properties').doc(propertyId).get()
      : null;
    const isHostfullyProperty = Boolean(propSnap?.exists && propSnap.data()?.hostfullyPropertyId);

    const dateStrings = generateDateRange(checkIn, checkOut);
    if (!isHostfullyProperty) {
      await updatePropertyAvailabilityAdmin(propertyId, dateStrings, false);
    }
    await ensureHostfullyBooking(reservationSnap.id);
    await sendConfirmationEmail(reservationData);

    let propertyTitle: string | undefined;
    propertyTitle = propSnap?.exists ? (propSnap.data()?.title as string) : undefined;

    return NextResponse.json({
      id: reservationSnap.id,
      ...updated,
      checkIn,
      checkOut,
      createdAt: updated.createdAt?.toDate?.() ?? new Date(updated.createdAt),
      propertyTitle,
      ...paymentDisplayFromIntent(paymentIntent),
    });
  } catch (error) {
    console.error('Error confirmando reserva por payment intent:', error);
    return NextResponse.json({ error: 'Error al confirmar la reserva' }, { status: 500 });
  } finally {
    if (lockedId) await releaseReservationLock(lockedId);
  }
}
