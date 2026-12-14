// An image the reader attaches to a question — pasted, dropped or chosen — as
// the data URL the question carries. That data URL is kept with the
// conversation and travels with the session every time it is loaded or
// saved, so a photo straight off a phone (12 megapixels, ten megabytes as a
// PNG) would be paid for on every one of those trips. A model looks at an
// image at about two thousand pixels on its longer edge at most, so a larger
// one is scaled to that, and a heavy one is stored as a JPEG. An image that
// is already small is kept byte for byte.
//
// The sizing rules are plain functions; reading and redrawing is client-only.

/** The longest edge an attached image is kept at, in pixels. */
export const MAX_IMAGE_EDGE = 2048;
/** An image within MAX_IMAGE_EDGE and no heavier than this is kept as it is. */
export const KEEP_AS_IS_BYTES = 1024 * 1024;

// What a canvas can draw and a still JPEG can stand in for: not an animation,
// not a vector drawing
const REDRAWABLE = new Set(["image/png", "image/jpeg", "image/webp", "image/bmp", "image/heic", "image/heif", "image/avif", "image/tiff"]);

/** The size an image of these dimensions is kept at: its own, or scaled down so its longer edge is `maxEdge`. */
export function attachedImageSize(width: number, height: number, maxEdge: number = MAX_IMAGE_EDGE): { width: number; height: number } {
  const longer = Math.max(width, height);
  if (!(longer > maxEdge)) return { width, height };
  const scale = maxEdge / longer;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Whether an image is attached exactly as it came: a kind that is not redrawn, or small enough in pixels and in bytes. */
export function keepsOriginal(type: string, bytes: number, width: number, height: number): boolean {
  if (!REDRAWABLE.has(type.toLowerCase())) return true;
  return Math.max(width, height) <= MAX_IMAGE_EDGE && bytes <= KEEP_AS_IS_BYTES;
}

function readAsDataUrl(file: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

/**
 * The file as the data URL a question carries: itself when it is small, a
 * scaled JPEG when it is not. Whatever goes wrong on the way to the smaller
 * one, the image is still attached, as it came. Null only when the file
 * cannot be read at all.
 */
export async function readAttachedImage(file: File): Promise<string | null> {
  const original = await readAsDataUrl(file);
  if (!original) return null;
  if (!REDRAWABLE.has(file.type.toLowerCase())) return original;
  let source = "";
  try {
    source = URL.createObjectURL(file);
    const image = new Image();
    image.src = source;
    await image.decode();
    const { naturalWidth, naturalHeight } = image;
    if (!naturalWidth || !naturalHeight || keepsOriginal(file.type, file.size, naturalWidth, naturalHeight)) return original;
    const { width, height } = attachedImageSize(naturalWidth, naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return original;
    // A JPEG has no transparency: what was see-through is drawn on white
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, width, height);
    const smaller = canvas.toDataURL("image/jpeg", 0.9);
    // A browser that cannot encode answers with an empty image or a bigger one
    return smaller.startsWith("data:image/jpeg") && smaller.length < original.length ? smaller : original;
  } catch {
    return original;
  } finally {
    if (source) URL.revokeObjectURL(source);
  }
}
