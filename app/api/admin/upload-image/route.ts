import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/auth/admin/admin";
import { detectImageType, uploadAdminImage } from "@/lib/admin-storage-upload";

const FOLDERS = new Set(["properties", "site-content", "testimonials"]);
const MAX_BYTES = 15 * 1024 * 1024;

/**
 * POST /api/admin/upload-image (multipart: file, folder)
 * Única vía de subida del panel: el almacén no admite escrituras desde el navegador.
 */
export async function POST(request: NextRequest) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ error: "No autorizado" }, { status: 401 });
  }
  try {
    const form = await request.formData();
    const file = form.get("file");
    const folder = String(form.get("folder") ?? "");
    if (!(file instanceof Blob) || !FOLDERS.has(folder)) {
      return NextResponse.json({ error: "Falta el archivo o la carpeta no es válida" }, { status: 400 });
    }
    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: "La foto pesa más de 15 MB" }, { status: 413 });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    const type = await detectImageType(buffer);
    if (!type) {
      return NextResponse.json({ error: "Solo se admiten fotos JPG, PNG, WebP, GIF o AVIF" }, { status: 400 });
    }
    return NextResponse.json({ url: await uploadAdminImage(buffer, type, folder) });
  } catch (error) {
    console.error("Error al subir la imagen:", error);
    return NextResponse.json({ error: "No se pudo subir la imagen" }, { status: 500 });
  }
}
