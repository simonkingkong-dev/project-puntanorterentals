import { buildHostfullyGuestInformation, toHostfullyPhone } from '@/lib/hostfully/guest-information';

describe('buildHostfullyGuestInformation', () => {
  it('manda cada campo en el formato de la API', () => {
    expect(
      buildHostfullyGuestInformation({
        guestName: 'Ana  Pérez López',
        guestEmail: ' ana@example.com ',
        guestPhone: '+52 (984) 000-0000',
        guests: 5,
        children: 4,
        locale: 'es',
      })
    ).toEqual({
      firstName: 'Ana',
      lastName: 'Pérez López',
      fullName: 'Ana Pérez López',
      email: 'ana@example.com',
      phoneNumber: '+529840000000',
      adultCount: 1,
      childrenCount: 4,
      preferredLocale: 'es',
    });
  });

  it('omite lo que no es válido en vez de mandarlo', () => {
    const info = buildHostfullyGuestInformation({ guestName: 'Ana', guestPhone: 'sin número', locale: 'fr' });
    expect(info).not.toHaveProperty('phoneNumber');
    // Idioma y huéspedes van siempre: son parte de lo mínimo de una reserva.
    expect(info).toMatchObject({ preferredLocale: 'es', adultCount: 1, childrenCount: 0 });
    expect(toHostfullyPhone('984 000 0000')).toBe('9840000000');
  });
});
