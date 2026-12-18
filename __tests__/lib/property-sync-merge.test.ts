import { keepExistingContent } from '@/lib/property-sync-merge';

const incoming = {
  title: 'Nombre en Hostfully',
  description: 'Texto de Hostfully',
  images: ['https://img.hfcdn.net/a'],
  amenities: ['wifi', 'tv'],
  featured: false,
  maxGuests: 6,
  summary: 'Resumen nuevo',
};

describe('keepExistingContent', () => {
  it('no toca fotos, textos, listas ni destacada ya guardados', () => {
    const existing = {
      title: 'Mi título',
      description: 'Mi texto',
      images: ['https://firebasestorage.googleapis.com/mia.jpg'],
      amenities: ['wifi'],
      featured: true,
      maxGuests: 4,
      summary: '  ',
    };
    expect(keepExistingContent(incoming, existing)).toEqual({ maxGuests: 6, summary: 'Resumen nuevo' });
  });

  it('rellena lo que está vacío o solo tiene la foto de relleno', () => {
    const existing = { images: ['https://images.unsplash.com/photo-1'], amenities: [] };
    expect(keepExistingContent(incoming, existing)).toEqual(incoming);
  });
});
