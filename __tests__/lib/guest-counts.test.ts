import { formatGuestCounts, resolveGuestCounts, validateGuestCounts } from '@/lib/guest-counts';

describe('validateGuestCounts', () => {
  it('en una unidad de 5 admite 1 adulto y 4 menores', () => {
    expect(validateGuestCounts({ adults: 1, children: 4 }, 5)).toEqual({
      ok: true,
      counts: { adults: 1, children: 4, guests: 5 },
    });
  });

  it('rechaza 5 menores sin adulto y pasarse de la capacidad', () => {
    expect(validateGuestCounts({ adults: 0, children: 5 }, 5).ok).toBe(false);
    expect(validateGuestCounts({ adults: 2, children: 4 }, 5).ok).toBe(false);
  });

  it('acepta el formato anterior que solo manda el total', () => {
    expect(validateGuestCounts({ guests: 3 }, 5)).toEqual({
      ok: true,
      counts: { adults: 3, children: 0, guests: 3 },
    });
  });
});

describe('resolveGuestCounts / formatGuestCounts', () => {
  it('cuenta como adultos las reservas sin desglose y deja siempre un adulto', () => {
    expect(resolveGuestCounts({ guests: 2 })).toEqual({ adults: 2, children: 0, guests: 2 });
    expect(resolveGuestCounts({ guests: 2, children: 4 })).toEqual({ adults: 1, children: 1, guests: 2 });
    expect(formatGuestCounts({ guests: 3, children: 1 })).toBe('2 adultos, 1 menor');
    expect(formatGuestCounts({ guests: 3, children: 2 }, 'en')).toBe('1 adult, 2 children');
  });
});
