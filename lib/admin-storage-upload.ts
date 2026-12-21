import "server-only";
import { adminStorage } from "@/lib/firebase-admin";
import { v4 as uuidv4 } from "uuid";

const IMAGE_TYPES: Record<string, { ext: string; contentType: string }> = {
  jpeg: { ext: "jpg", contentType: "image/jpeg" },
  png: { ext: "png", contentType: "image/png" },
  webp: { ext: "webp", contentType: "image/webp" },
  gif: { ext: "gif", contentType: "image/gif" },
  heif: { ext: "avif", contentType: "image/avif" },
};

/** Tipo real según el contenido del archivo (no según su nombre). `null` si no es una foto admitida. */
export async function detectImageType(buffer: Buffer) {
  try {
    const sharp = (await import("sharp")).default;
    const { format, compression } = await sharp(buffer).metadata();
    // "heif" incluye HEIC (iPhone), que los navegadores no muestran: solo pasa AVIF.
    if (format === "heif" && compression !== "av1") return null;
    return IMAGE_TYPES[format ?? ""] ?? null;
  } catch {
    return null;
  }
}

/** Guarda una foto del panel y devuelve su URL con token (se lee aunque las reglas estén cerradas). */
export async function uploadAdminImage(
  buffer: Buffer,
  type: { ext: string; contentType: string },
  folder: string
): Promise<string> {
  const bucket = adminStorage.bucket();
  const path = `${folder}/${uuidv4()}.${type.ext}`;
  const token = uuidv4();
  await bucket.file(path).save(buffer, {
    metadata: {
      contentType: type.contentType,
      cacheControl: "public, max-age=31536000",
      metadata: { firebaseStorageDownloadTokens: token },
    },
  });
  return `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}`;
}

/** Capturas de reseñas: solo fotos reales, con el tipo que dice su contenido. */
export async function uploadAdminBuffer(
  buffer: Buffer,
  _declaredType: string,
  folder: string
): Promise<string> {
  const type = await detectImageType(buffer);
  if (!type) throw new Error("Solo se admiten fotos JPG, PNG, WebP, GIF o AVIF");
  return uploadAdminImage(buffer, type, folder);
}
