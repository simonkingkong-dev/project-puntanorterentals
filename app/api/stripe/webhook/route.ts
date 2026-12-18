import { headers } from 'next/headers';
import { NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { stripe } from '@/lib/stripe';
import { adminDb } from '@/lib/firebase-admin';
import { sendConfirmationEmail } from '@/lib/mail';
import { Reservation } from '@/lib/types';
import { updatePropertyAvailabilityAdmin } from '@/lib/firebase-admin-queries';
import { generateDateRange } from '@/lib/utils/date';
import { trySyncBookingToHostfully, registerAndRecordHostfullyPayment } from '@/lib/hostfully/sync-booking-lead';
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
        if (data.status === 'confirmed') {
          return NextResponse.json({ received: true });
        }

        const confirmedAt = new Date();
        const modifyToken = crypto.randomUUID();
        await reservationRef.update({
          status: 'confirmed',
          stripePaymentId: paymentIntent.id,
          confirmedAt,
          modifyToken,
          updatedAt: new Date(),
        });

        const checkIn = data.checkIn?.toDate?.() ?? new Date(data.checkIn);
        const checkOut = data.checkOut?.toDate?.() ?? new Date(data.checkOut);
        const propertyId = data.propertyId as string;

        const reservationData = {
          id: reservationSnap.id,
          ...data,
          checkIn,
          checkOut,
          createdAt: data.createdAt?.toDate?.() ?? new Date(data.createdAt),
        } as Reservation;

        if (propertyId) {
          // Post-pago: excluir esta reserva (ya está 'confirmed' arriba, se encontraría
          // a sí misma) y no aplicar reglas de estancia ni holds ajenos — un fallo aquí
          // cancela una reserva ya cobrada, sin reembolso.
          const availability = await checkPropertyAvailability(propertyId, checkIn, checkOut, {
            excludeReservationId: reservationId,
            includePendingHolds: false,
            enforceStayRules: false,
          });
          if (!availability.available) {
            await reservationRef.update({
              status: 'cancelled',
              updatedAt: new Date(),
            });
            return NextResponse.json({ received: true });
          }

          const propSnap = await adminDb.collection('properties').doc(propertyId).get();
          const isHostfullyProperty = Boolean(
            propSnap.exists && propSnap.data()?.hostfullyPropertyId
          );
          const dateStrings = generateDateRange(checkIn, checkOut);
          if (!isHostfullyProperty) {
            await updatePropertyAvailabilityAdmin(propertyId, dateStrings, false);
          }
          const syncResult = await trySyncBookingToHostfully(propertyId, {
            reservationId,
            checkIn,
            checkOut,
            guestName: data.guestName,
            guestFirstName: data.guestFirstName,
            guestLastName: data.guestLastName,
            guestEmail: data.guestEmail,
            guestPhone: data.guestPhone,
            totalAmountUsd: Number(data.totalAmount) || undefined,
            guests: Number(data.guests) || undefined,
            children: Number(data.children) || 0,
            locale: data.locale === 'en' ? 'en' : 'es',
            chargedAmount: (paymentIntent.amount_received ?? paymentIntent.amount ?? 0) / 100,
            chargedCurrency: paymentIntent.currency,
            stripePaymentIntentId: paymentIntent.id,
          });
          if (!syncResult.synced) {
            console.error('[Hostfully] Sync falló en webhook:', syncResult.error);
          } else if (syncResult.leadUid) {
            await reservationRef.update({
              hostfullyLeadUid: syncResult.leadUid,
              hostfullySyncedAt: new Date(),
            });
          }
          const leadUidForPayment =
            syncResult.synced && syncResult.leadUid
              ? syncResult.leadUid
              : ((data.hostfullyLeadUid as string | undefined) ?? '').trim() || undefined;
          if (leadUidForPayment) {
            await registerAndRecordHostfullyPayment({
              reservationId,
              leadUid: leadUidForPayment,
              amountUsd: Number(paymentIntent.metadata?.baseAmountUsd) || Number(data.totalAmount) || 0,
              chargedAmount: (paymentIntent.amount_received ?? paymentIntent.amount ?? 0) / 100,
              chargedCurrency: paymentIntent.currency || 'usd',
              stripePaymentIntentId: paymentIntent.id,
              paidAt: paymentIntent.created ? new Date(paymentIntent.created * 1000) : new Date(),
            });
          }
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