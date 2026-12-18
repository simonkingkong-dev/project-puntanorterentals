/**
 * Escribe concepto, huésped, teléfono y correo en un pago de Stripe anterior a las notas automáticas.
 * Uso: STRIPE_SECRET_KEY=... node scripts/add-stripe-payment-note.mjs <reservationId>
 * Lee la reserva con las credenciales de Firebase de .env.local.
 */
import dotenv from "dotenv";
import admin from "firebase-admin";
import Stripe from "stripe";

const stripeKey = process.env.STRIPE_SECRET_KEY;
dotenv.config({ path: new URL("../.env.local", import.meta.url).pathname, quiet: true });

const id = process.argv[2];
if (!id || !stripeKey) {
  console.error("Falta el id de la reserva o STRIPE_SECRET_KEY (clave real, no la de .env.local).");
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert({
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    privateKey: (process.env.FIREBASE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n"),
  }),
});
const db = admin.firestore();

const r = (await db.collection("reservations").doc(id).get()).data();
if (!r?.stripePaymentId) {
  console.error("Reserva sin pago de Stripe.");
  process.exit(1);
}
const property = (await db.collection("properties").doc(r.propertyId).get()).data();
const day = (t) => t.toDate().toISOString().slice(0, 10).split("-").reverse().join("/");
const clean = (v) => String(v ?? "").replace(/\s+/g, " ").trim();
const concepto = `Estancia: ${clean(property?.title)}, ${day(r.checkIn)} a ${day(r.checkOut)}`;
const nombre = clean(r.guestName) || "Sin nombre";
const telefono = clean(r.guestPhone) || "Sin teléfono";
const email = clean(r.guestEmail) || "Sin correo";

const pi = await new Stripe(stripeKey).paymentIntents.update(r.stripePaymentId, {
  description: concepto,
  metadata: { concepto, huesped_nombre: nombre, huesped_telefono: telefono, huesped_email: email },
});
console.log("Nota guardada en", pi.id, "→", pi.description);
process.exit(0);
