import { createClient } from "@supabase/supabase-js";
import { nanoid } from "nanoid";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.warn("WARNING: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY not set. File uploads will fail.");
}

// Create Supabase client with service role for server-side operations
const supabase = createClient(
  SUPABASE_URL || "",
  SUPABASE_SERVICE_ROLE_KEY || "",
  {
    auth: { persistSession: false },
  }
);

const BUCKET_NAME = "certiva-files";

/**
 * Ensures the storage bucket exists, creating it if necessary.
 */
export async function ensureBucket(): Promise<void> {
  const { data, error } = await supabase.storage.getBucket(BUCKET_NAME);
  if (error && error.message?.includes("not found")) {
    const { error: createError } = await supabase.storage.createBucket(BUCKET_NAME, {
      public: true,
      fileSizeLimit: 5 * 1024 * 1024, // 5MB
      allowedMimeTypes: ["image/png", "image/jpeg", "image/jpg", "image/svg+xml", "image/webp"],
    });
    if (createError) {
      console.error("Error creating bucket:", createError);
      throw createError;
    }
    console.log(`Created storage bucket: ${BUCKET_NAME}`);
  } else if (error) {
    console.error("Error checking bucket:", error);
  } else {
    console.log(`Storage bucket '${BUCKET_NAME}' ready`);
  }
}

/**
 * Get the file extension from a MIME type.
 */
function getExtensionFromMime(mimeType: string): string {
  const map: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/svg+xml": "svg",
    "image/webp": "webp",
  };
  return map[mimeType] || "png";
}

/**
 * Upload a file buffer to Supabase Storage and return the public URL.
 * @param buffer - File buffer
 * @param mimeType - MIME type of the file
 * @param folder - Folder path within the bucket (e.g., "logos", "signatures")
 * @returns Public URL of the uploaded file
 */
export async function uploadFile(
  buffer: Buffer,
  mimeType: string,
  folder: string
): Promise<string> {
  const ext = getExtensionFromMime(mimeType);
  const fileName = `${folder}/${nanoid()}.${ext}`;

  const { data, error } = await supabase.storage.from(BUCKET_NAME).upload(fileName, buffer, {
    contentType: mimeType,
    upsert: false,
  });

  if (error) {
    console.error("Error uploading file:", error);
    throw new Error(`Failed to upload file: ${error.message}`);
  }

  // Get public URL
  const { data: urlData } = supabase.storage.from(BUCKET_NAME).getPublicUrl(data.path);
  return urlData.publicUrl;
}

/**
 * Upload a base64 data URL to Supabase Storage and return the public URL.
 * Useful for migrating existing base64 images.
 * @param dataUrl - base64 data URL (e.g., "data:image/png;base64,...")
 * @param folder - Folder path within the bucket
 * @returns Public URL of the uploaded file
 */
export async function uploadBase64(dataUrl: string, folder: string): Promise<string> {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new Error("Invalid base64 data URL");
  }

  const mimeType = match[1];
  const base64Data = match[2];
  const buffer = Buffer.from(base64Data, "base64");

  return uploadFile(buffer, mimeType, folder);
}

/**
 * Delete a file from Supabase Storage by its public URL.
 */
export async function deleteFile(publicUrl: string): Promise<void> {
  try {
    // Extract the file path from the URL
    const url = new URL(publicUrl);
    const pathPrefix = `/storage/v1/object/public/${BUCKET_NAME}/`;
    const filePath = url.pathname.replace(pathPrefix, "");

    if (filePath) {
      const { error } = await supabase.storage.from(BUCKET_NAME).remove([filePath]);
      if (error) {
        console.error("Error deleting file:", error);
      }
    }
  } catch (err) {
    console.error("Error parsing file URL for deletion:", err);
  }
}

export { supabase, BUCKET_NAME };

// ============= VIDEOS (cursos online) =============

const VIDEO_BUCKET = "certiva-videos";
const VIDEO_MAX_BYTES = 500 * 1024 * 1024; // 500MB, the Supabase project limit may be lower
const VIDEO_MIME_TYPES = ["video/mp4", "video/webm", "video/quicktime"];

let videoBucketReady = false;

async function ensureVideoBucket(): Promise<void> {
  if (videoBucketReady) return;
  const { error } = await supabase.storage.getBucket(VIDEO_BUCKET);
  if (error) {
    const { error: createError } = await supabase.storage.createBucket(VIDEO_BUCKET, {
      public: true,
      fileSizeLimit: VIDEO_MAX_BYTES,
      allowedMimeTypes: VIDEO_MIME_TYPES,
    });
    if (createError && !createError.message?.toLowerCase().includes("already exists")) {
      throw createError;
    }
  }
  videoBucketReady = true;
}

/**
 * Create a one-time signed URL so the browser uploads the video straight to
 * Supabase Storage (videos are too big to pass through the server's memory).
 */
export async function createVideoUploadUrl(mimeType: string, folder: string): Promise<{
  signedUrl: string;
  publicUrl: string;
  path: string;
}> {
  if (!VIDEO_MIME_TYPES.includes(mimeType)) {
    throw new Error("Formato de video no permitido. Usa MP4, WebM o MOV.");
  }
  await ensureVideoBucket();
  const ext = mimeType === "video/webm" ? "webm" : mimeType === "video/quicktime" ? "mov" : "mp4";
  const path = `${folder}/${nanoid()}.${ext}`;
  const { data, error } = await supabase.storage.from(VIDEO_BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    throw new Error(`No se pudo preparar la subida: ${error?.message}`);
  }
  const { data: urlData } = supabase.storage.from(VIDEO_BUCKET).getPublicUrl(path);
  return { signedUrl: data.signedUrl, publicUrl: urlData.publicUrl, path };
}

/** Delete an uploaded course video by its public URL. */
export async function deleteVideoFile(publicUrl: string): Promise<void> {
  try {
    const url = new URL(publicUrl);
    const prefix = `/storage/v1/object/public/${VIDEO_BUCKET}/`;
    if (!url.pathname.startsWith(prefix)) return;
    const filePath = url.pathname.slice(prefix.length);
    const { error } = await supabase.storage.from(VIDEO_BUCKET).remove([filePath]);
    if (error) console.error("Error deleting video:", error);
  } catch (err) {
    console.error("Error parsing video URL for deletion:", err);
  }
}

// ============= ACTAS DE EXAMEN PRESENCIAL (privadas) =============

const ACTA_BUCKET = "certiva-actas";
const ACTA_MAX_BYTES = 10 * 1024 * 1024; // 10MB
export const ACTA_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"];

let actaBucketReady = false;

async function ensureActaBucket(): Promise<void> {
  if (actaBucketReady) return;
  const { error } = await supabase.storage.getBucket(ACTA_BUCKET);
  if (error) {
    // Private: the signed exam record has personal data, it's served with short-lived signed URLs
    const { error: createError } = await supabase.storage.createBucket(ACTA_BUCKET, {
      public: false,
      fileSizeLimit: ACTA_MAX_BYTES,
      allowedMimeTypes: ACTA_MIME_TYPES,
    });
    if (createError && !createError.message?.toLowerCase().includes("already exists")) {
      throw createError;
    }
  }
  actaBucketReady = true;
}

/** Upload the signed in-person exam record. Returns its storage path (not a public URL). */
export async function uploadActa(buffer: Buffer, mimeType: string, folder: string): Promise<string> {
  if (!ACTA_MIME_TYPES.includes(mimeType)) {
    throw new Error("Formato no permitido. Sube un PDF o una foto (JPG, PNG, WEBP o HEIC).");
  }
  if (buffer.length > ACTA_MAX_BYTES) {
    throw new Error("El archivo supera los 10 MB.");
  }
  await ensureActaBucket();
  const ext =
    mimeType === "application/pdf" ? "pdf" : mimeType === "image/png" ? "png" : mimeType === "image/webp" ? "webp" : mimeType === "image/heic" ? "heic" : "jpg";
  const path = `${folder}/${nanoid()}.${ext}`;
  const { error } = await supabase.storage.from(ACTA_BUCKET).upload(path, buffer, { contentType: mimeType, upsert: false });
  if (error) throw new Error(`No se pudo guardar el archivo: ${error.message}`);
  return path;
}

/** Short-lived link to view a stored exam record. */
export async function getActaSignedUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(ACTA_BUCKET).createSignedUrl(path, 600);
  if (error || !data) throw new Error(`No se pudo abrir el archivo: ${error?.message}`);
  return data.signedUrl;
}

export async function deleteActa(path: string): Promise<void> {
  const { error } = await supabase.storage.from(ACTA_BUCKET).remove([path]);
  if (error) console.error("Error deleting acta:", error);
}
