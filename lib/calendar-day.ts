/**
 * Día de calendario que eligió el huésped. El navegador manda su medianoche local, que en husos
 * al este de UTC cae en el día anterior en el servidor (Madrid 20 dic → 19 dic 23:00 UTC).
 * Sumar 12 h antes de leer la fecha UTC devuelve el día correcto entre UTC-11 y UTC+12.
 * El resultado son las 11:59 UTC de ese día: aplicar la función otra vez devuelve lo mismo, y
 * ningún navegador (medianoche local en múltiplos de 15 min) envía esa hora.
 */
export function toCalendarDate(d: Date): Date {
  const shifted = new Date(d.getTime() + 12 * 60 * 60 * 1000);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 11, 59));
}

/** El mismo día como medianoche local: así lo entrega el calendario del navegador. */
export function toLocalDay(d: Date | string): Date {
  const day = toCalendarDate(new Date(d));
  return new Date(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate());
}
