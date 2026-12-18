import { quoteStayUsd } from '@/lib/reservation-quote';
import { toCalendarDate } from '@/lib/calendar-day';
import { NextRequest, NextResponse } from 'next/server';
import { adminDb } from '@/lib/firebase-admin';
import { checkPropertyAvailability } from '@/app/(public)/properties/actions';
import { isMissingFirestoreIndexError } from '@/lib/firestore-query-utils';
import { validateGuestCounts } from '@/lib/guest-counts';
import { getPropertyByIdAdmin } from '@/lib/firebase-admin-queries';
import { releasePendingReservationAdmin } from '@/lib/firebase-admin-queries';

const PENDING_RESERVATION_MINUTES = 10;

/**
 * POST /api/reservations/create-from-draft
 * Crea la reserva al proceder al pago (desde borrador del carrito).
 * Límite: solo 1 reserva en hold activa por huésped; se liberan otras pendientes con temporizador activo.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      propertyId,
      slug,
      checkIn,
      checkOut,
      guests,
      adults,
      children,
      guestName,
      guestFirstName,
      guestLastName,
      guestEmail,
      guestPhone,
      totalAmount,
      locale,
    } = body;
    const guestLocale: 'es' | 'en' = locale === 'en' ? 'en' : 'es';

    if (!propertyId || !guestEmail || totalAmount == null) {
      return NextResponse.json(
        { error: 'Faltan datos obligatorios (propertyId, guestEmail, totalAmount)' },
        { status: 400 }
      );
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(guestEmail).trim())) {
      return NextResponse.json({ error: 'Correo electrónico no válido' }, { status: 400 });
    }

    const checkInDate = toCalendarDate(new Date(checkIn));
    const checkOutDate = toCalendarDate(new Date(checkOut));
    if (
      !Number.isFinite(checkInDate.getTime()) ||
      !Number.isFinite(checkOutDate.getTime()) ||
      checkInDate >= checkOutDate
    ) {
      return NextResponse.json(
        { error: 'Fechas inválidas para la reserva' },
        { status: 400 }
      );
    }
    const email = String(guestEmail).trim().toLowerCase();

    const propertySnap = await adminDb.collection('properties').doc(String(propertyId)).get();
    const guestCheck = validateGuestCounts(
      { guests, adults, children },
      Number(propertySnap.data()?.maxGuests) || undefined
    );
    if (!guestCheck.ok) {
      return NextResponse.json({ error: guestCheck.error }, { status: 400 });
    }

    // Revalidación crítica de disponibilidad en servidor (evita carreras entre pestañas/usuarios).
    const availability = await checkPropertyAvailability(
      String(propertyId),
      checkInDate,
      checkOutDate,
      { enforceStayRules: true }
    );
    if (!availability.available) {
      return NextResponse.json(
        { error: availability.error || 'Las fechas ya no están disponibles' },
        { status: 409 }
      );
    }

    // El precio lo pone el servidor: el que llega del navegador se puede alterar.
    const property = await getPropertyByIdAdmin(String(propertyId));
    const serverTotal = property
      ? quoteStayUsd(property, checkInDate, checkOutDate, guestCheck.counts.guests)
      : null;
    if (serverTotal == null) {
      return NextResponse.json({ error: 'No se pudo calcular el precio de la estancia' }, { status: 400 });
    }
    if (Math.abs(serverTotal - Number(totalAmount)) > 1) {
      console.warn(
        `[create-from-draft] Total del navegador (${Number(totalAmount)}) distinto al del servidor (${serverTotal}) en ${propertyId}`
      );
    }

    // Liberar cualquier otra reserva en hold activa del mismo huésped (límite 1 en hold).
    let pendingSnapshot;
    try {
      pendingSnapshot = await adminDb
        .collection('reservations')
        .where('guestEmail', '==', email)
        .where('status', '==', 'pending')
        .get();
    } catch (error) {
      if (!isMissingFirestoreIndexError(error)) throw error;
      const allForEmail = await adminDb
        .collection('reservations')
        .where('guestEmail', '==', email)
        .get();
      pendingSnapshot = {
        docs: allForEmail.docs.filter((doc) => doc.data().status === 'pending'),
      };
    }

    const now = new Date();
    for (const doc of pendingSnapshot.docs) {
      const data = doc.data();
      const expiresAt = data.expiresAt?.toDate?.() ?? new Date(data.expiresAt);
      if (expiresAt > now) {
        try {
          await releasePendingReservationAdmin(doc.id);
        } catch {
          // seguir con la creación
        }
      }
    }

    const expiresAt = new Date(Date.now() + PENDING_RESERVATION_MINUTES * 60 * 1000);
    const clientToken = crypto.randomUUID();

    const newReservation = {
      propertyId,
      guestName:
        String(guestName ?? '').trim() ||
        `${String(guestFirstName ?? '').trim()} ${String(guestLastName ?? '').trim()}`.trim(),
      guestFirstName: String(guestFirstName ?? '').trim(),
      guestLastName: String(guestLastName ?? '').trim(),
      guestEmail: email,
      guestPhone: guestPhone ?? '',
      checkIn: checkInDate,
      checkOut: checkOutDate,
      guests: guestCheck.counts.guests,
      children: guestCheck.counts.children,
      totalAmount: serverTotal,
      locale: guestLocale,
      status: 'pending',
      createdAt: new Date(),
      expiresAt,
      clientToken,
    };

    const docRef = await adminDb.collection('reservations').add(newReservation);

    const res = NextResponse.json({
      reservationId: docRef.id,
      clientToken,
    });
    const secure = process.env.NODE_ENV === 'production';
    res.headers.append(
      'Set-Cookie',
      `punta_norte_token=${encodeURIComponent(clientToken)}; Path=/; Max-Age=600; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
    );
    return res;
  } catch (error) {
    console.error('Error create-from-draft:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Error al crear la reserva' },
      { status: 500 }
    );
  }
}
