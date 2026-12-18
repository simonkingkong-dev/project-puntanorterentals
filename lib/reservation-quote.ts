/**
 * Precio de una estancia en USD, con impuestos. Es la única cuenta que vale para cobrar o
 * reembolsar: el servidor la calcula con sus propias tarifas y nunca acepta el total del navegador.
 */
import type { Property } from '@/lib/types';
import { toCalendarDate } from '@/lib/calendar-day';
import { calculateNights } from '@/lib/utils/date';
import { sumNightlyRatesUsd } from '@/lib/property-nightly-total';
import { computeExtraGuestFeesUsd } from '@/lib/pricing-guests';
import { computeLodgingTaxesUsd } from '@/lib/lodging-taxes';

export type QuotableProperty = Pick<
  Property,
  'pricePerNight' | 'dailyRates' | 'hostfullyPropertyId' | 'includedGuests' | 'extraGuestFeePerNight'
> & { maxGuests?: number };

export interface StayQuote {
  nightlyUsd: number;
  extraGuestUsd: number;
  ivaUsd: number;
  ishUsd: number;
  totalUsd: number;
}

/** `null` si no hay noches o la propiedad no tiene precio: en ese caso no se cobra. */
export function quoteStay(
  property: QuotableProperty,
  checkIn: Date,
  checkOut: Date,
  guests: number
): StayQuote | null {
  // Un valor raro ("x", 0, 3.5) daría un total NaN, y NaN nunca "es mayor" que lo pagado.
  if (!Number.isInteger(guests) || guests < 1 || guests > (property.maxGuests || 50)) return null;
  const start = toCalendarDate(checkIn);
  const end = toCalendarDate(checkOut);
  const nights = calculateNights(start, end);
  if (!Number.isFinite(nights) || nights <= 0 || start >= end) return null;
  const base = property.pricePerNight ?? 0;
  const nightlyUsd = property.hostfullyPropertyId
    ? sumNightlyRatesUsd(start, end, property.dailyRates ?? {}, base).totalUsd
    : nights * base;
  if (!Number.isFinite(nightlyUsd) || nightlyUsd <= 0) return null;
  const extraGuestUsd = computeExtraGuestFeesUsd(guests, nights, property);
  const { ivaUsd, ishUsd, taxesUsd } = computeLodgingTaxesUsd(nightlyUsd + extraGuestUsd);
  const totalUsd = Math.round((nightlyUsd + extraGuestUsd + taxesUsd) * 100) / 100;
  if (!Number.isFinite(totalUsd)) return null;
  return { nightlyUsd, extraGuestUsd, ivaUsd, ishUsd, totalUsd };
}

export function quoteStayUsd(
  property: QuotableProperty,
  checkIn: Date,
  checkOut: Date,
  guests: number
): number | null {
  return quoteStay(property, checkIn, checkOut, guests)?.totalUsd ?? null;
}
