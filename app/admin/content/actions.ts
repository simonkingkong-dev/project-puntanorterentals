"use server";

import { requireAdminAuth } from "@/lib/auth/admin/admin";
import { revalidatePath } from "next/cache";
import { adminDb } from "@/lib/firebase-admin";
import { getSiteContentAdmin } from "@/lib/firebase-admin-queries";
import { isMissingFirestoreIndexError } from "@/lib/firestore-query-utils";

const SITE_CONTENT_COLLECTION = "siteContent";

type ContentType = "text" | "textarea" | "image" | "url" | "imageGallery";

/** Carga todo el contenido del sitio vía Admin SDK (evita Firestore desde el cliente). */
export async function getSiteContentForAdmin() {
  await requireAdminAuth();
  return getSiteContentAdmin();
}

/**
 * Actualiza un campo del contenido del sitio usando Admin SDK.
 * Evita "Missing or insufficient permissions" al no depender del cliente Firestore.
 */
export async function updateSiteContentAdmin(
  section: string,
  key: string,
  value: string,
  type: ContentType = "text"
): Promise<{ success: boolean; error?: string }> {
  await requireAdminAuth();
  try {
    let snapshot;
    try {
      snapshot = await adminDb
        .collection(SITE_CONTENT_COLLECTION)
        .where("section", "==", section)
        .where("key", "==", key)
        .limit(1)
        .get();
    } catch (error) {
      if (!isMissingFirestoreIndexError(error)) throw error;
      const allInSection = await adminDb
        .collection(SITE_CONTENT_COLLECTION)
        .where("section", "==", section)
        .get();
      snapshot = {
        empty: !allInSection.docs.some((doc) => doc.data().key === key),
        docs: allInSection.docs.filter((doc) => doc.data().key === key).slice(0, 1),
      };
    }

    const data = {
      section,
      key,
      value,
      type,
      updatedAt: new Date(),
    };

    if (snapshot.empty) {
      await adminDb.collection(SITE_CONTENT_COLLECTION).add(data);
    } else {
      const docRef = snapshot.docs[0].ref;
      await docRef.update(data);
    }

    revalidatePath("/admin/content");
    revalidatePath("/");
    revalidatePath("/about");
    revalidatePath("/help");
    revalidatePath("/terms");
    revalidatePath("/privacy");
    revalidatePath("/cancellation");
    revalidatePath("/services");
    revalidatePath("/properties");
    return { success: true };
  } catch (error) {
    console.error("Error updating site content:", error);
    return { success: false, error: "Error al guardar el contenido" };
  }
}
