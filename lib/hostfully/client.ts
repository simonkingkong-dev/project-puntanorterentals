/**
 * Cliente para la API de Hostfully (PMS).
 * Documentación: https://dev.hostfully.com
 *
 * Requiere:
 * - HOSTFULLY_API_KEY en .env.local
 * - HOSTFULLY_AGENCY_UID (obtener desde Hostfully Agency Settings)
 * - HOSTFULLY_BASE_URL opcional (default: sandbox para desarrollo)
 */

const DEFAULT_BASE_URL = "https://sandbox.hostfully.com/api/v3.2";

function getBaseUrl(): string {
  return process.env.HOSTFULLY_BASE_URL || DEFAULT_BASE_URL;
}

function getApiKey(): string {
  const key = process.env.HOSTFULLY_API_KEY;
  if (!key) {
    throw new Error(
      "HOSTFULLY_API_KEY no está configurada. Añádela a .env.local"
    );
  }
  return key;
}

function getAgencyUid(): string | undefined {
  return process.env.HOSTFULLY_AGENCY_UID;
}

function isHostfullyDebugEnabled(): boolean {
  return process.env.HOSTFULLY_DEBUG === "true";
}

async function hostfullyFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const baseUrl = getBaseUrl();
  const apiKey = getApiKey();
  const url = path.startsWith("http") ? path : `${baseUrl}${path}`;

  const res = await fetch(url, {
    // Una llamada colgada frenaría la confirmación del pago y el cron.
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined,
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-HOSTFULLY-APIKEY": apiKey,
      ...options.headers,
    },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(
      `Hostfully API error ${res.status}: ${text || res.statusText}`
    );
  }

  const contentType = res.headers.get("content-type");
  if (contentType?.includes("application/json")) {
    return res.json() as Promise<T>;
  }
  return res.text() as unknown as T;
}

// --- Tipos de Hostfully ---

export interface HostfullyPropertyCalendarDay {
  date: string; // YYYY-MM-DD
  available?: boolean;
  status?: string;
  [key: string]: unknown;
}

export interface HostfullyPropertyCalendar {
  propertyUid: string;
  dates?: HostfullyPropertyCalendarDay[];
  [key: string]: unknown;
}

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function normalizeDateKey(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const direct = raw.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(direct)) return direct;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return toLocalDateStr(parsed);
}

export function isHostfullyDayAvailable(day: Record<string, unknown>): boolean {
  if (typeof day.available === "boolean") return day.available;
  if (typeof day.isAvailable === "boolean") return day.isAvailable;
  if (typeof day.bookable === "boolean") return day.bookable;
  if (day.availability && typeof day.availability === "object") {
    const nested = day.availability as Record<string, unknown>;
    if (typeof nested.unavailable === "boolean") return !nested.unavailable;
  }

  const status =
    typeof day.status === "string" ? day.status.toLowerCase().trim() : "";
  if (!status) return true;
  if (["available", "open", "free"].includes(status)) return true;
  if (
    [
      "booked",
      "reserved",
      "unavailable",
      "blocked",
      "hold",
      "onhold",
      "not_available",
      "not-available",
    ].includes(status)
  ) {
    return false;
  }
  return false;
}

const CALENDAR_DAY_DATE_KEYS = ["date", "from", "day", "startDate"] as const;

function dayDateKey(day: Record<string, unknown>): string | null {
  for (const key of CALENDAR_DAY_DATE_KEYS) {
    const date = normalizeDateKey(day[key]);
    if (date) return date;
  }
  return null;
}

/**
 * Encuentra el array de "días" (objetos crudos, sin transformar) en cualquier forma de
 * respuesta del calendario Hostfully — p. ej. `{dates: [...]}`, `{calendar: [...]}`, o
 * anidado como en v3.2: `{calendar: {entries: [...], propertyUid}}`. Cada elemento trae
 * tanto disponibilidad (`availability.unavailable`) como precio (`pricing.value`) según
 * la versión de la API, por eso disponibilidad y precio se extraen del mismo array.
 */
export function findRawCalendarDayObjects(
  calendar: Record<string, unknown>
): Array<Record<string, unknown>> {
  const directArrayKeys = [
    "dates",
    "calendar",
    "days",
    "availability",
    "items",
    "results",
    "entries",
  ] as const;

  const asDayObjects = (arr: unknown[]): Array<Record<string, unknown>> =>
    arr.filter(
      (raw): raw is Record<string, unknown> =>
        !!raw && typeof raw === "object" && dayDateKey(raw as Record<string, unknown>) != null
    );

  for (const key of directArrayKeys) {
    const v = calendar[key];
    if (Array.isArray(v)) {
      const days = asDayObjects(v);
      if (days.length > 0) return days;
    }
  }

  const byDateKey: Array<Record<string, unknown>> = [];
  for (const [k, v] of Object.entries(calendar)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
    if (typeof v === "boolean") {
      byDateKey.push({ date: k, available: v });
    } else if (v && typeof v === "object") {
      byDateKey.push({ date: k, ...(v as Record<string, unknown>) });
    }
  }
  if (byDateKey.length > 0) return byDateKey;

  const queue: unknown[] = Object.values(calendar);
  const seen = new Set<unknown>();
  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || typeof current !== "object") continue;
    if (seen.has(current)) continue;
    seen.add(current);

    if (Array.isArray(current)) {
      const days = asDayObjects(current);
      if (days.length > 0) return days;
      continue;
    }

    for (const v of Object.values(current as Record<string, unknown>)) {
      queue.push(v);
    }
  }

  return [];
}

/** Extrae días con disponibilidad desde cualquier forma de respuesta del calendario Hostfully. */
export function extractCalendarDaysFromHostfullyCalendar(
  calendar: Record<string, unknown>
): Array<{ date: string; available: boolean }> {
  return findRawCalendarDayObjects(calendar).map((day) => ({
    date: dayDateKey(day)!,
    available: isHostfullyDayAvailable(day),
  }));
}

export interface HostfullyProperty {
  uid: string;
  name: string;
  address?: { city?: string; countryCode?: string; [key: string]: unknown };
  bedrooms?: number;
  bathrooms?: number;
  [key: string]: unknown;
}

export interface HostfullyLeadPaymentParams {
  leadUid: string;
  /** UID del order en Hostfully; si no se pasa, se obtiene del lead. */
  orderUid?: string;
  amount: number;
  currency?: string;
  paidAt?: Date;
  externalPaymentId?: string;
  note?: string;
}

function extractOrderUidFromHostfullyRecord(
  record: Record<string, unknown> | null | undefined
): string | undefined {
  if (!record) return undefined;
  const order = record.order;
  const candidates: unknown[] = [
    record.orderUid,
    typeof order === "object" && order != null && !Array.isArray(order)
      ? (order as Record<string, unknown>).uid
      : undefined,
    typeof order === "object" && order != null && !Array.isArray(order)
      ? (order as Record<string, unknown>).orderUid
      : undefined,
  ];
  for (const c of candidates) {
    const s = toOptionalString(c);
    if (s) return s;
  }
  return undefined;
}

/** Obtiene un lead por UID (incluye orderUid cuando la API lo expone). */
export async function getHostfullyLeadByUid(
  leadUid: string
): Promise<Record<string, unknown>> {
  const data = await hostfullyFetch<Record<string, unknown>>(
    `/leads/${encodeURIComponent(leadUid.trim())}`
  );
  const lead = (data?.lead ?? data) as Record<string, unknown>;
  return lead && typeof lead === "object" ? lead : {};
}

/**
 * Obtiene el order de un lead. La respuesta del lead NO trae el UID del order (verificado
 * en la documentación y en producción: el order existía pero nunca se encontraba), así que
 * se consulta GET /orders?leadUid=. Devuelve null si aún no existe.
 * @see https://dev.hostfully.com/reference/getall_9 — la doc muestra la ruta en v3.3.
 */
export async function getHostfullyOrderByLeadUid(
  leadUid: string
): Promise<Record<string, unknown> | null> {
  const qs = `?leadUid=${encodeURIComponent(leadUid.trim())}`;
  let data: Record<string, unknown>;
  try {
    data = await hostfullyFetch<Record<string, unknown>>(`/orders${qs}`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const base = getBaseUrl();
    if (/Hostfully API error 404/.test(msg) && base.includes("/v3.2")) {
      data = await hostfullyFetch<Record<string, unknown>>(
        `${base.replace("/v3.2", "/v3.3")}/orders${qs}`
      );
    } else {
      throw e;
    }
  }
  const list = (data?.orders ?? data?.content ?? (Array.isArray(data) ? data : [])) as unknown;
  if (!Array.isArray(list) || list.length === 0) return null;
  const first = list[0];
  return first && typeof first === "object" ? (first as Record<string, unknown>) : null;
}

/**
 * Cuerpos de POST /transactions, en orden de preferencia. Con `fullPayment` Hostfully
 * salda el balance del order tal como él lo calculó; si su total difiere de lo realmente
 * cobrado, se registra el importe real (así el desfase queda visible en vez de ocultarse).
 */
export function buildTransactionPayloads(input: {
  orderUid: string;
  amountUsd: number;
  orderTotal?: number;
  externalPaymentId?: string;
  notes?: string;
}): Array<Record<string, unknown>> {
  const { orderUid, amountUsd, externalPaymentId, notes } = input;
  const full = { orderUid, type: "SALE", status: "SUCCESS", fullPayment: true, manual: true, notes };
  const manualAmount = { orderUid, type: "SALE", status: "SUCCESS", amount: amountUsd, manual: true, notes };
  const processorAmount = {
    orderUid,
    type: "SALE",
    status: "SUCCESS",
    amount: amountUsd,
    manual: false,
    transactionId: externalPaymentId,
    notes,
  };
  const totalsMatch =
    input.orderTotal == null || Math.abs(input.orderTotal - amountUsd) <= 0.01;
  return totalsMatch ? [full, processorAmount, manualAmount] : [manualAmount, processorAmount, full];
}

// --- Funciones de la API ---

/**
 * Obtiene el calendario de disponibilidad de una propiedad Hostfully.
 * @param propertyUid - UID de la propiedad en Hostfully
 * @param startDate - Inicio del rango (YYYY-MM-DD)
 * @param endDate - Fin del rango (YYYY-MM-DD)
 * @see https://dev.hostfully.com/reference/findbypropertyuid_1 — query: `from`, `to`
 */
export async function getPropertyCalendar(
  propertyUid: string,
  startDate: string,
  endDate: string
): Promise<HostfullyPropertyCalendar> {
  const params = new URLSearchParams({ from: startDate, to: endDate });
  return hostfullyFetch<HostfullyPropertyCalendar>(
    `/property-calendar/${encodeURIComponent(propertyUid)}?${params}`
  );
}

/**
 * Verifica si las fechas están disponibles según Hostfully.
 * Devuelve true solo si todas las noches del rango están disponibles.
 * Usa fecha local (servidor) para evitar desfases por UTC al generar YYYY-MM-DD.
 */
export async function checkHostfullyAvailability(
  hostfullyPropertyUid: string,
  checkIn: Date,
  checkOut: Date
): Promise<{ available: boolean; error?: string }> {
  try {
    const start = toLocalDateStr(new Date(checkIn));
    const end = toLocalDateStr(new Date(checkOut));

    const calendar = await getPropertyCalendar(
      hostfullyPropertyUid,
      start,
      end
    );

    const dates = extractCalendarDaysFromHostfullyCalendar(calendar as Record<string, unknown>);
    if (process.env.NODE_ENV === "development" && isHostfullyDebugEnabled()) {
      const unavailableCount = dates.filter((d) => d.available === false).length;
      console.log("[Hostfully checkAvailability]", {
        propertyUid: hostfullyPropertyUid,
        start,
        end,
        daysReturned: dates.length,
        unavailableCount,
        sampleDates: dates.slice(0, 3).map((d) => ({ date: d.date, available: d.available })),
      });
    }

    // Iterar noche a noche (check-in inclusive, check-out exclusive) en hora local
    const current = new Date(checkIn.getFullYear(), checkIn.getMonth(), checkIn.getDate());
    const endDateLocal = new Date(checkOut.getFullYear(), checkOut.getMonth(), checkOut.getDate());

    while (current < endDateLocal) {
      const dateStr = toLocalDateStr(current);
      const day = dates.find((d) => d.date === dateStr);
      if (!day) {
        if (process.env.NODE_ENV === "development" && isHostfullyDebugEnabled()) {
          console.warn("[Hostfully checkAvailability] Fecha sin dato en respuesta:", dateStr);
        }
        return { available: false };
      }
      if (day.available === false) {
        return { available: false };
      }
      current.setDate(current.getDate() + 1);
    }

    return { available: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Error Hostfully";
    return { available: false, error: msg };
  }
}

/**
 * Registra un pago sobre el order vinculado a un lead en Hostfully.
 * @see https://dev.hostfully.com/reference/create — POST /transactions
 */
export async function registerHostfullyLeadPayment(
  params: HostfullyLeadPaymentParams
): Promise<{ synced: boolean; path?: string; error?: string; orderUid?: string; orderTotal?: number }> {
  const leadUid = params.leadUid?.trim();
  if (!leadUid) return { synced: false, error: "leadUid requerido" };
  const amount = Number(params.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    return { synced: false, error: "amount inválido" };
  }

  const notes =
    params.note ??
    (params.externalPaymentId ? `Pago Stripe ${params.externalPaymentId}` : undefined);

  // El order puede crearse un instante después que el lead: se reintenta antes de rendirse
  // (sin order no hay dónde registrar el pago y la reserva queda "sin pagar").
  let orderUid = params.orderUid?.trim() || undefined;
  let orderTotal: number | undefined;
  const ORDER_LOOKUP_ATTEMPTS = 3;
  let lookupError = "";
  for (let attempt = 1; !orderUid && attempt <= ORDER_LOOKUP_ATTEMPTS; attempt++) {
    try {
      const order = await getHostfullyOrderByLeadUid(leadUid);
      orderUid = toOptionalString(order?.uid);
      const t = Number(order?.totalAmount);
      if (orderUid && Number.isFinite(t)) orderTotal = t;
    } catch (e) {
      lookupError = e instanceof Error ? e.message : String(e);
    }
    if (!orderUid) {
      // Respaldo: algunas cuentas sí exponen el order dentro del lead.
      try {
        orderUid = extractOrderUidFromHostfullyRecord(await getHostfullyLeadByUid(leadUid));
      } catch {
        /* se informa abajo */
      }
    }
    if (!orderUid && attempt < ORDER_LOOKUP_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  if (!orderUid) {
    return {
      synced: false,
      error: `orderUid no encontrado para el lead ${leadUid}${lookupError ? `: ${lookupError}` : ""}`,
    };
  }

  const transactionPayloads = buildTransactionPayloads({
    orderUid,
    amountUsd: amount,
    orderTotal,
    externalPaymentId: params.externalPaymentId,
    notes,
  });

  let lastErr = "Hostfully payment sync failed";
  for (const body of transactionPayloads) {
    try {
      await hostfullyFetch<Record<string, unknown>>("/transactions", {
        method: "POST",
        body: JSON.stringify(body),
      });
      return { synced: true, path: "/transactions", orderUid, orderTotal };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      // Sin respuesta (tiempo agotado, red) el pago pudo quedar registrado: no se manda otra vez.
      if (!/Hostfully API error \d{3}/.test(lastErr)) return { synced: false, error: lastErr, orderUid, orderTotal };
      if (process.env.NODE_ENV === "development" && isHostfullyDebugEnabled()) {
        console.warn("[Hostfully payment sync] Variante /transactions rechazada", {
          body,
          error: lastErr,
        });
      }
    }
  }

  // Compatibilidad con cuentas/API antiguas
  const paidAtIso = (params.paidAt ?? new Date()).toISOString();
  const currency = (params.currency ?? "USD").toUpperCase();
  const legacyPayloads: Array<Record<string, unknown>> = [
    { amount, currency, paidAt: paidAtIso, externalPaymentId: params.externalPaymentId, note: notes },
    { payment: { amount, currency, paidAt: paidAtIso, externalPaymentId: params.externalPaymentId, note: notes } },
  ];
  const legacyPaths = [
    `/leads/${encodeURIComponent(leadUid)}/payments`,
    `/leads/${encodeURIComponent(leadUid)}/payment`,
    `/leads/${encodeURIComponent(leadUid)}/transactions`,
  ];
  for (const path of legacyPaths) {
    for (const body of legacyPayloads) {
      try {
        await hostfullyFetch<Record<string, unknown>>(path, {
          method: "POST",
          body: JSON.stringify(body),
        });
        return { synced: true, path };
      } catch (e) {
        lastErr = e instanceof Error ? e.message : String(e);
        if (!/Hostfully API error \d{3}/.test(lastErr)) return { synced: false, error: lastErr };
      }
    }
  }
  return { synced: false, error: lastErr };
}

/**
 * Lista propiedades de la agencia (requiere HOSTFULLY_AGENCY_UID).
 */
export async function listProperties(): Promise<HostfullyProperty[]> {
  const agencyUid = getAgencyUid();
  if (!agencyUid) {
    throw new Error(
      "HOSTFULLY_AGENCY_UID no está configurada. Obténla en Hostfully Agency Settings."
    );
  }
  const data = await hostfullyFetch<Record<string, unknown>>(
    `/properties?agencyUid=${encodeURIComponent(agencyUid)}`
  );

  const list = (data?.content ?? data?.data ?? data?.properties ?? []) as HostfullyProperty[];
  return Array.isArray(list) ? list : [];
}

/**
 * Obtiene el detalle completo de una propiedad por UID.
 * Nota: la ruta exacta puede variar según la versión de la API; si dev.hostfully.com
 * documenta otro path, actualiza aquí.
 */
export async function getPropertyDetails(
  propertyUid: string
): Promise<Record<string, unknown>> {
  return hostfullyFetch<Record<string, unknown>>(
    `/properties/${encodeURIComponent(propertyUid)}`
  );
}

/** Devuelve descripciones por idioma para una propiedad. */
export async function getPropertyDescriptions(
  propertyUid: string
): Promise<Array<Record<string, unknown>>> {
  const data = await hostfullyFetch<Record<string, unknown>>(
    `/property-descriptions?propertyUid=${encodeURIComponent(propertyUid)}`
  );
  const list = (data?.propertyDescriptions ?? data?.content ?? data?.data ?? []) as unknown;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

/** Devuelve fotos de la propiedad (varios tamaños de URL). */
export async function getPropertyPhotos(
  propertyUid: string
): Promise<Array<Record<string, unknown>>> {
  const data = await hostfullyFetch<Record<string, unknown>>(
    `/photos?propertyUid=${encodeURIComponent(propertyUid)}`
  );
  const list = (data?.photos ?? data?.content ?? data?.data ?? []) as unknown;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

/** Devuelve amenidades activas de la propiedad. */
export async function getPropertyAmenities(
  propertyUid: string
): Promise<Array<Record<string, unknown>>> {
  const data = await hostfullyFetch<Record<string, unknown>>(
    `/amenities?propertyUid=${encodeURIComponent(propertyUid)}`
  );
  const list = (data?.amenities ?? data?.content ?? data?.data ?? []) as unknown;
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

/**
 * Obtiene los días bloqueados/ocupados de una propiedad para generar iCal.
 */
export async function getBlockedDates(
  hostfullyPropertyUid: string,
  startDate: string,
  endDate: string
): Promise<Array<{ date: string; available: boolean }>> {
  const calendar = await getPropertyCalendar(
    hostfullyPropertyUid,
    startDate,
    endDate
  );
  if (!calendar || typeof calendar !== "object") return [];
  return extractCalendarDaysFromHostfullyCalendar(calendar as Record<string, unknown>);
}
/**
 * Crea un lead de tipo BOOKING en Hostfully para bloquear calendario.
 * IMPORTANTE: revisa la documentación oficial de Hostfully v3.2 para ajustar el payload
 * exacto según tu cuenta (campos de huésped, moneda, etc.).
 *
 * Si el payload no incluye agencyUid o viene vacío, se rellena automáticamente
 * usando HOSTFULLY_AGENCY_UID. Si esa variable no está configurada, se lanza
 * un error explícito.
 */
export async function createHostfullyBookingLead(
  payload: Record<string, unknown>,
  options: { includeAgencyUid?: boolean } = {}
): Promise<Record<string, unknown>> {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('createHostfullyBookingLead: payload must be a non-null object');
  }
  getApiKey(); // Fail fast if API key is not configured
  const body: Record<string, unknown> = { ...payload };

  const includeAgencyUid = options.includeAgencyUid ?? true;
  if (includeAgencyUid) {
    const hasAgencyField = Object.prototype.hasOwnProperty.call(body, "agencyUid");
    const currentAgency = hasAgencyField ? String(body["agencyUid"] ?? "").trim() : "";

    if (!currentAgency) {
      const agencyUid = getAgencyUid()?.trim();
      if (!agencyUid) {
        throw new Error(
          "HOSTFULLY_AGENCY_UID no está configurada. Obténla en Hostfully Agency Settings."
        );
      }
      body["agencyUid"] = agencyUid;
    }
  }

  let bodyString: string;
  try {
    bodyString = JSON.stringify(body);
  } catch (e) {
    throw new Error('createHostfullyBookingLead: payload contains circular references and cannot be serialized to JSON');
  }

  return hostfullyFetch<Record<string, unknown>>("/leads", {
    method: "POST",
    body: bodyString,
  });
}

/**
 * Borra un lead en Hostfully (DELETE /leads/{uid}). Los BLOCK siempre se pueden borrar.
 * Si ya no existe (404) se considera borrado: liberar dos veces es inocuo.
 */
export async function deleteHostfullyLead(
  leadUid: string
): Promise<{ deleted: true; alreadyGone: boolean }> {
  const uid = leadUid?.trim();
  if (!uid) throw new Error("deleteHostfullyLead: leadUid requerido");
  getApiKey(); // falla pronto si no hay API key
  try {
    await hostfullyFetch<unknown>(`/leads/${encodeURIComponent(uid)}`, { method: "DELETE" });
    return { deleted: true, alreadyGone: false };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/Hostfully API error 404/.test(msg)) return { deleted: true, alreadyGone: true };
    throw e;
  }
}

/**
 * UID del lead en la respuesta de POST /leads. Hostfully lo envuelve: `{ lead: { uid } }`
 * (leerlo en `uid` del nivel superior devolvía undefined: el lead se creaba pero su UID
 * nunca se guardaba y, sin él, el pago ni siquiera se intentaba registrar).
 */
export function extractLeadUid(response: unknown): string | undefined {
  if (!response || typeof response !== "object") return undefined;
  const r = response as Record<string, unknown>;
  const inner = r.lead && typeof r.lead === "object" ? (r.lead as Record<string, unknown>) : undefined;
  for (const c of [inner?.uid, inner?.leadUid, r.uid, r.leadUid]) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return undefined;
}

export interface HostfullyLead {
  uid?: string;
  leadUid?: string;
  propertyUid?: string;
  agencyUid?: string;
  type?: string;
  leadType?: string;
  status?: string;
  bookingStatus?: string;
  eventCategory?: string;
  createdAt?: string;
  updatedAt?: string;
  checkIn?: string;
  checkOut?: string;
  guestEmail?: string;
  guestName?: string;
  [key: string]: unknown;
}

function toOptionalString(v: unknown): string | undefined {
  if (v == null) return undefined;
  if (typeof v === "string") return v;
  const s = String(v);
  return s.trim() ? s : undefined;
}

/** Leads de una propiedad con entrada en `day` (YYYY-MM-DD) o al día siguiente. */
export async function searchHostfullyLeadsByStay(
  propertyUid: string,
  day: string
): Promise<HostfullyLead[]> {
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const params = new URLSearchParams({
    propertyUid,
    checkInFrom: day,
    checkInTo: next.toISOString().slice(0, 10),
  });
  const data = await hostfullyFetch<Record<string, unknown>>(`/leads?${params.toString()}`);
  const list = data?.leads as unknown;
  return Array.isArray(list) ? (list as HostfullyLead[]) : [];
}

/**
 * Consulta leads via Hostfully (polling).
 * Nota: los nombres exactos de query params pueden variar por versión de API; aquí
 * intentamos los más comunes para soportar tu polling sin romper ejecución.
 */
export async function searchHostfullyLeads(filters: {
  agencyUid?: string;
  createdFrom?: string | Date;
  createdTo?: string | Date;
}): Promise<HostfullyLead[]> {
  const params = new URLSearchParams();

  const agencyUid = toOptionalString(filters.agencyUid);
  if (agencyUid) params.set("agencyUid", agencyUid);

  const createdFrom =
    filters.createdFrom instanceof Date
      ? filters.createdFrom.toISOString()
      : filters.createdFrom;
  const createdTo =
    filters.createdTo instanceof Date ? filters.createdTo.toISOString() : filters.createdTo;

  const createdFromS = toOptionalString(createdFrom);
  const createdToS = toOptionalString(createdTo);

  if (createdFromS) params.set("createdFrom", createdFromS);
  if (createdToS) params.set("createdTo", createdToS);

  const qs = params.toString();
  const path = `/leads${qs ? `?${qs}` : ""}`;

  const data = await hostfullyFetch<Record<string, unknown>>(path);
  const list =
    (data?.content ??
      data?.data ??
      (data as Record<string, unknown>)?.leads ??
      (data as Record<string, unknown>)?.items ??
      (data as Record<string, unknown>)?.results ??
      []) as unknown;

  if (!Array.isArray(list)) return [];
  return list as HostfullyLead[];
}
