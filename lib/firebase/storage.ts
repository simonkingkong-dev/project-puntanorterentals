async function send(file: File, folder: string): Promise<string> {
  const form = new FormData();
  form.append("file", file);
  form.append("folder", folder);
  const res = await fetch("/api/admin/upload-image", { method: "POST", body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.url) {
    throw new Error(data.error ?? "No se pudo subir la imagen.");
  }
  return data.url as string;
}

// Una a una: varias fotos grandes a la vez agotarían la memoria del servidor.
let queue: Promise<unknown> = Promise.resolve();

/**
 * Sube una foto del panel a través del servidor y devuelve su URL.
 * @param file El archivo a subir.
 * @param path La carpeta dentro de Storage ('properties', 'site-content' o 'testimonials').
 */
export const uploadImageToStorage = (file: File, path: string): Promise<string> => {
  if (!file) {
    return Promise.reject(new Error("No se proporcionó ningún archivo para subir."));
  }
  const run = queue.then(() => send(file, path));
  queue = run.catch(() => undefined);
  return run;
};
