/**
 * Qué puede cambiar «Sincronizar» en una propiedad que ya existe: nunca las fotos, textos,
 * listas ni la marca de destacada que ya estén guardados. Los campos vacíos se rellenan y los
 * números (capacidad, precio base, habitaciones) siguen viniendo de Hostfully.
 */
const PLACEHOLDER_HOST = 'images.unsplash.com';

export function hasOwnContent(key: string, value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) {
    // La foto de relleno de una importación sin fotos no cuenta como propia.
    if (key === 'images') return value.some((u) => typeof u === 'string' && !u.includes(PLACEHOLDER_HOST));
    return value.length > 0;
  }
  return key === 'featured' && typeof value === 'boolean';
}

export function keepExistingContent<T extends object>(incoming: T, existing: object): Partial<T> {
  const current = existing as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(incoming).filter(([key]) => !hasOwnContent(key, current[key]))
  ) as Partial<T>;
}
