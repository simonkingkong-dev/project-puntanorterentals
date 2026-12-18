import { quoteStayUsd } from '@/lib/reservation-quote';
import { toCalendarDate, toLocalDay } from '@/lib/calendar-day';

const property = {
  hostfullyPropertyId: 'h1',
  pricePerNight: 50,
  dailyRates: { '2026-12-20': 100, '2026-12-21': 100 },
  includedGuests: 2,
  extraGuestFeePerNight: 10,
};

describe('quoteStayUsd', () => {
  it('usa la tarifa de cada noche, los huéspedes extra y los impuestos', () => {
    // (100 + 100) + 1 extra × 2 noches × 10 = 220; IVA 35 + ISH 13
    expect(quoteStayUsd(property, new Date('2026-12-20T05:00:00Z'), new Date('2026-12-22T05:00:00Z'), 3)).toBe(268);
  });

  it('no cotiza un rango sin noches o invertido', () => {
    const day = new Date('2026-12-20T05:00:00Z');
    expect(quoteStayUsd(property, day, day, 2)).toBeNull();
    expect(quoteStayUsd(property, new Date('2026-12-22T05:00:00Z'), day, 2)).toBeNull();
  });
});

describe('quoteStayUsd con huéspedes no válidos', () => {
  const from = new Date('2026-12-20T05:00:00Z');
  const to = new Date('2026-12-22T05:00:00Z');
  it.each([NaN, 0, -1, 2.5, 51])('no cotiza %p huéspedes', (guests) => {
    expect(quoteStayUsd(property, from, to, guests)).toBeNull();
  });
});

describe('toCalendarDate', () => {
  it.each([
    ['Isla Mujeres (UTC-5)', '2026-12-20T05:00:00Z'],
    ['Los Ángeles (UTC-8)', '2026-12-20T08:00:00Z'],
    ['Madrid (UTC+1)', '2026-12-19T23:00:00Z'],
    ['Tokio (UTC+9)', '2026-12-19T15:00:00Z'],
  ])('medianoche del 20 en %s sigue siendo el 20', (_zone, iso) => {
    expect(toCalendarDate(new Date(iso)).getDate()).toBe(20);
  });

  it('aplicarla dos veces no suma un día', () => {
    const once = toCalendarDate(new Date('2026-12-20T12:00:00Z'));
    expect(toCalendarDate(once).toISOString()).toBe(once.toISOString());
  });

  it('toLocalDay deja la fecha guardada igual que la del calendario', () => {
    const picked = new Date(2026, 11, 20);
    const stored = toCalendarDate(picked);
    expect(toLocalDay(stored.toISOString()).getTime()).toBe(picked.getTime());
  });
});
