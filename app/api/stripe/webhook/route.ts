import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { stripe } from '@/lib/stripe';
import { adminDb } from '@/lib/firebase-admin';
import { sendConfirmationEmail } from '@/lib/mail';
import { Reservation } from '@/lib/types';
import { updatePropertyAvailabilityAdmin } from '@/lib/firebase-admin-queries';
import { generateDateRange } from '@/lib/utils/date';
import { ensureHostfullyBooking } from '@/lib/hostfully/ensure-booking';
import { checkPropertyAvailability } from '@/app/(public)/properties/actions';

export async function POST(request: Request) {
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!endpointSecret) {
    return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 });
  }

  const body = await request.text();
  const signature = (await headers()).get('stripe-signature')!;

  let event: Stripe.Event;

  try {
    event = stripe.webhooks.constructEvent(body, signature, endpointSecret);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Invalid signature';
    if (process.env.NODE_ENV === 'development') {
      console.error('[Stripe Webhook]', err);
    }
    return NextResponse.json({ error: `Webhook Error: ${message}` }, { status: 400 });
  }

  // Manejar el evento
  if (event.type === 'payment_intent.succeeded') {
    const paymentIntent = event.data.object as Stripe.PaymentIntent;
    const reservationId = paymentIntent.metadata.reservationId;

    if (reservationId) {
      try {
        const reservationRef = adminDb.collection('reservations').doc(reservationId);
        const reservationSnap = await reservationRef.get();
        if (!reservationSnap.exists) return NextResponse.json({ received: true });

        const data = reservationSnap.data()!;
        if (
          paymentIntent.metadata.modification === '1' ||
          (data.status === 'cancelled' && data.stripePaymentId === paymentIntent.id)
        ) {
          return NextResponse.json({ received: true });
        }
        if (data.status === 'confirmed') {
          if (data.hostfullySyncPending) await ensureHostfullyBooking(reservationId);
          return NextResponse.json({ received: true });
        }

        const checkIn = data.checkIn?.toDate?.() ?? new Date(data.checkIn);
        const checkOut = data.checkOut?.toDate?.() ?? new Date(data.checkOut);
        const propertyId = data.propertyId as string;

        let availabilityConflict = false;
        if (propertyId) {
          // Post-pago: excluir esta reserva y no aplicar reglas de estancia ni holds ajenos.
          const availability = await checkPropertyAvailability(propertyId, checkIn, checkOut, {
            excludeReservationId: reservationId,
            includePendingHolds: false,
            enforceStayRules: false,
            alreadyPaid: true,
          });
          if (!availability.available) {
            // Ya está cobrada: la reserva se crea igual y queda marcada para revisarla.
            console.error('[Stripe Webhook] Posible choque de fechas:', reservationId);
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

        const reservationData = {
          id: reservationSnap.id,
          ...data,
          checkIn,
          checkOut,
          createdAt: data.createdAt?.toDate?.() ?? new Date(data.createdAt),
        } as Reservation;

        if (propertyId) {
          const propSnap = await adminDb.collection('properties').doc(propertyId).get();
          const isHostfullyProperty = Boolean(
            propSnap.exists && propSnap.data()?.hostfullyPropertyId
          );
          const dateStrings = generateDateRange(checkIn, checkOut);
          if (!isHostfullyProperty) {
            await updatePropertyAvailabilityAdmin(propertyId, dateStrings, false);
          }
          await ensureHostfullyBooking(reservationId);
        }

        await sendConfirmationEmail(reservationData);
      } catch (error) {
        console.error('Error actualizando reserva:', error);
        return NextResponse.json({ error: 'Error updating reservation' }, { status: 500 });
      }
    }
  }
  // `payment_intent.payment_failed` se ignora a propósito. Un cobro fallido no es el fin
  // de la reserva: el huésped sigue dentro de su ventana de 10 min y debe poder reintentar
  // (otra tarjeta, otra moneda). Marcarla `incomplete` aquí rompía justo ese reintento:
  // create-payment-intent exige `pending` y GET /api/reservations/[id] devuelve 404 si no
  // lo está. Si nunca paga, la reserva pasa a `incomplete` sola al expirar el hold.

  return NextResponse.json({ received: true });
}