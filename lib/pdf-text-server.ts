// A PDF read on the server, for a paper nobody has opened in the Reader yet:
// the same text the viewer would have kept (lib/pdf-text.ts), from the same
// pdf.js, run in Node instead of a browser — and the list of sections the
// PDF carries. Server-only.
import { documentOutline, documentText, PAPER_TEXT_CHARS, type OutlineDocument, type OutlineEntry, type TextDocument } from "@/lib/pdf-text";

async function withPdf<T>(bytes: Uint8Array, read: (doc: TextDocument & OutlineDocument) => Promise<T>): Promise<T> {
  // The build for Node: no DOM, no worker thread. Left to itself pdf.js
  // imports its worker by file name at run time, which a bundled server has
  // no file for; handed the module, it uses that.
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // @ts-expect-error pdf.js ships no types for its worker
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker ??= await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  // pdf.js takes the buffer for itself; the caller's copy stays whole
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true, disableFontFace: true, isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    return await read(doc);
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** The text of a PDF given as bytes; "" when nothing can be read out of it (a scan). */
export function pdfTextFromBytes(bytes: Uint8Array, maxChars = PAPER_TEXT_CHARS): Promise<{ text: string; pages: number }> {
  return withPdf(bytes, async (doc) => {
    const text = await documentText(doc, maxChars);
    return { text: /\S/.test(text.replace(/\[page \d+\]/g, "")) ? text : "", pages: doc.numPages };
  });
}

/** The sections a PDF lists for itself (its bookmarks); none when it lists none. */
export function pdfOutlineFromBytes(bytes: Uint8Array): Promise<OutlineEntry[]> {
  return withPdf(bytes, (doc) => documentOutline(doc));
}

/** Whether bytes are a PDF, by how every PDF begins. */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}
