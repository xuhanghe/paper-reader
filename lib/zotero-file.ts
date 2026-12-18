// The file a paper is read from, as Zotero keeps it on this machine: which of
// an item's attachments, and where its file is. One definition for the route
// the viewer loads a paper through (app/api/zotero/file) and for the server
// when it reads a paper nobody has opened (lib/library-source.ts).
// Server-only.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ZOTERO_BASE } from "@/lib/zotero-server";

export type ZoteroAttachment = {
  key: string;
  data: { itemType?: string; contentType?: string; filename?: string; title?: string; url?: string };
};

// Attachment formats the reader can display, in order of preference
const READABLE_TYPES = ["application/pdf", "text/html"];

function pickAttachment(children: ZoteroAttachment[]): ZoteroAttachment | null {
  for (const type of READABLE_TYPES) {
    const match = children.find((c) => c.data?.contentType === type);
    if (match) return match;
  }
  return null;
}

export type AttachmentFound =
  | { found: "attachment"; attachment: ZoteroAttachment }
  // An item with nothing the reader can display; `types` is what it does have
  | { found: "nothing-readable"; types: string[] }
  | { found: "no-item"; status: number };

/**
 * The attachment an item is read from: the item itself when it is one, else
 * the best of its children. Throws when Zotero cannot be reached.
 */
export async function readableAttachment(key: string): Promise<AttachmentFound> {
  const itemRes = await fetch(`${ZOTERO_BASE}/items/${key}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
  if (!itemRes.ok) return { found: "no-item", status: itemRes.status };
  const item = (await itemRes.json()) as ZoteroAttachment;

  let attachment: ZoteroAttachment | null = null;
  let types: string[] = [];
  if (item.data?.contentType) {
    attachment = READABLE_TYPES.includes(item.data.contentType) ? item : null;
    types = [item.data.contentType];
  } else {
    const childrenRes = await fetch(`${ZOTERO_BASE}/items/${key}/children`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (childrenRes.ok) {
      const attachments = ((await childrenRes.json()) as ZoteroAttachment[]).filter((c) => c.data?.contentType);
      types = attachments.map((c) => c.data.contentType!);
      attachment = pickAttachment(attachments);
    }
  }
  return attachment ? { found: "attachment", attachment } : { found: "nothing-readable", types };
}

export type AttachmentFile =
  | { path: string }
  | { body: ReadableStream<Uint8Array> }
  | { error: "location" }
  | { error: "status"; status: number };

/**
 * Where an attachment's file is. Zotero's local API answers /file with a
 * redirect to a file:// URL, which fetch cannot follow: the path is read off
 * it. An answer that carries the bytes themselves is handed on as it is.
 */
export async function attachmentFile(attachmentKey: string): Promise<AttachmentFile> {
  const res = await fetch(`${ZOTERO_BASE}/items/${attachmentKey}/file`, { signal: AbortSignal.timeout(30000), cache: "no-store", redirect: "manual" });
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get("location");
    return location?.startsWith("file://") ? { path: fileURLToPath(location) } : { error: "location" };
  }
  return res.ok && res.body ? { body: res.body } : { error: "status", status: res.status };
}

/**
 * The bytes of an item's PDF; null when it has none — no attachment, or only
 * a page's snapshot. Throws when Zotero cannot be reached.
 */
export async function zoteroPdf(key: string): Promise<Uint8Array | null> {
  const item = await readableAttachment(key);
  if (item.found !== "attachment" || item.attachment.data.contentType !== "application/pdf") return null;
  const file = await attachmentFile(item.attachment.key);
  if ("path" in file) return new Uint8Array(await readFile(file.path));
  if ("body" in file) return new Uint8Array(await new Response(file.body).arrayBuffer());
  return null;
}
