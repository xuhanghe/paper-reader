// Putting a document into Zotero, and finding it there again — through the
// connector API of the Zotero running on this machine, the one its browser
// extension uses. One place for the Reader's "save to Zotero" (the routes
// under app/api/zotero) and for an assistant adding a paper through the
// connector (lib/library-actions.ts). Server-only.
import { randomUUID } from "node:crypto";
import { CONNECTOR_BASE, ZOTERO_BASE } from "@/lib/zotero-server";
import { savesAsWebpage, webpageAttachmentMetadata, webpageItemsPayload } from "@/lib/zotero-webpage";

// HTTP headers must be ASCII — titles with CJK (or any non-Latin script) throw
// when set directly. JSON \uXXXX escapes survive Zotero's JSON.parse intact.
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u0080-￿]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")
  );
}

// File the session's items under the chosen target ("L1" = library root,
// "C<id>" = collection). A failure here leaves the item in the library root.
async function fileUnder(sessionID: string, target: unknown): Promise<string | undefined> {
  if (!target || typeof target !== "string") return undefined;
  const moveRes = await fetch(`${CONNECTOR_BASE}/connector/updateSession`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionID, target, tags: "" }),
    signal: AbortSignal.timeout(10000),
  });
  return moveRes.ok
    ? undefined
    : "Saved to Zotero, but filing into the chosen collection failed — it's in your library root.";
}

export type SaveOutcome =
  // sessionID: what Zotero knows this save by, for asking what it recognised.
  // url: the address the saved file carries in Zotero, for finding it again
  | { ok: true; sessionID: string; kind: "document" | "webpage"; url: string; warning?: string }
  | { ok: false; status: number; error: string };

/**
 * Save a PDF into Zotero via the connector API.
 *
 * A paper from disk goes in as a standalone attachment: Zotero runs metadata
 * recognition on it and builds the bibliographic item itself, which is what
 * you want for a paper.
 *
 * A web page rendered to PDF must not go that way. Recognition reads the text
 * and looks the document up — and a blog post *about* a paper, mentioning its
 * arXiv id throughout, comes back "recognised" as that paper. So a page is
 * saved as a webpage item carrying its own title and URL, with the PDF
 * attached to it (see lib/zotero-webpage.ts).
 */
export async function savePdfToZotero(opts: { name: string; bytes: Uint8Array; target?: unknown; sourceUrl?: string; as?: unknown }): Promise<SaveOutcome> {
  const { name, bytes, target, as } = opts;
  const sessionID = randomUUID().replace(/-/g, "").slice(0, 8);
  const title = String(name).replace(/\.pdf$/i, "");
  const sourceUrl = typeof opts.sourceUrl === "string" && opts.sourceUrl.trim() ? opts.sourceUrl.trim() : undefined;

  try {
    if (savesAsWebpage(as, sourceUrl)) {
      const save = { title, url: sourceUrl!, sessionID, connectorKey: `paper-reader-${sessionID}` };
      const itemRes = await fetch(`${CONNECTOR_BASE}/connector/saveItems`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(webpageItemsPayload(save)),
        signal: AbortSignal.timeout(30000),
      });
      if (!itemRes.ok) return { ok: false, status: 502, error: `Zotero refused the page (${itemRes.status}). Is Zotero running?` };
      const attachRes = await fetch(`${CONNECTOR_BASE}/connector/saveAttachment`, {
        method: "POST",
        headers: { "Content-Type": "application/pdf", "X-Metadata": asciiJson(webpageAttachmentMetadata(save)) },
        body: new Uint8Array(bytes),
        signal: AbortSignal.timeout(30000),
      });
      const warning = attachRes.ok
        ? await fileUnder(sessionID, target)
        : `Saved the page to Zotero, but attaching the PDF failed (${attachRes.status}).`;
      return { ok: true, sessionID, kind: "webpage", url: sourceUrl!, ...(warning ? { warning } : {}) };
    }

    // A file that came from no address carries its name as one
    const url = sourceUrl ?? `file:///${encodeURIComponent(name)}`;
    const saveRes = await fetch(`${CONNECTOR_BASE}/connector/saveStandaloneAttachment`, {
      method: "POST",
      headers: {
        "Content-Type": "application/pdf",
        "X-Metadata": asciiJson({ url, title, sessionID }),
      },
      body: new Uint8Array(bytes),
      signal: AbortSignal.timeout(30000),
    });
    if (!saveRes.ok) return { ok: false, status: 502, error: `Zotero refused the save (${saveRes.status}). Is Zotero running?` };
    const warning = await fileUnder(sessionID, target);
    return { ok: true, sessionID, kind: "document", url, ...(warning ? { warning } : {}) };
  } catch (err) {
    console.error("[zotero/save]", err);
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, status: 502, error: `Saving to Zotero failed: ${detail}. If Zotero isn't running, start it and try again.` };
  }
}

/**
 * What Zotero made of a document just saved as a paper, once it has finished
 * looking it up: the title it recognised, or "unrecognised" when it found no
 * paper in it — the document then stays an entry of its own. "pending" when
 * it is still looking after `timeoutMs`, or did not say: which entry the
 * document ends up under is not settled yet.
 */
export type Recognition = { title: string; itemType: string } | "unrecognised" | "pending";
export async function recognisedItem(sessionID: string, timeoutMs = 30000): Promise<Recognition> {
  try {
    const res = await fetch(`${CONNECTOR_BASE}/connector/getRecognizedItem`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionID }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 204) return "unrecognised";
    if (res.status !== 200) return "pending";
    const item = (await res.json()) as { title?: unknown; itemType?: unknown };
    return typeof item.title === "string" && item.title.trim() ? { title: item.title.trim(), itemType: String(item.itemType ?? "") } : "unrecognised";
  } catch {
    return "pending";
  }
}

// ── Where a save can be filed ──

/** A place to file under, as the connector lists them: the library ("L1"), then its collections in tree order. */
export type ZoteroTarget = { id: string; name: string; level: number };
export type TargetsOutcome = { ok: true; targets: ZoteroTarget[]; current: string } | { ok: false; error: string };

/** The collection tree for a "save to Zotero" (the same list the Zotero browser extension shows). */
export async function zoteroTargets(): Promise<TargetsOutcome> {
  try {
    const res = await fetch(`${CONNECTOR_BASE}/connector/getSelectedCollection`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(4000),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, error: `Zotero responded with ${res.status}` };
    const data = await res.json();
    return { ok: true, targets: data.targets ?? [], current: data.id ? `C${data.id}` : "L1" };
  } catch {
    return { ok: false, error: "Could not reach Zotero. Make sure Zotero is running." };
  }
}

/** Each collection with the collections it sits in: "Security › MPI". The library itself is left out. */
export function collectionPaths(targets: ZoteroTarget[]): { id: string; path: string[] }[] {
  const out: { id: string; path: string[] }[] = [];
  const trail: string[] = [];
  for (const target of targets) {
    if (!/^C/.test(target.id)) continue;
    const depth = Math.max(1, Number(target.level) || 1);
    trail.length = depth - 1;
    trail[depth - 1] = target.name;
    out.push({ id: target.id, path: trail.slice(0, depth) });
  }
  return out;
}

// ── Finding it again ──

type ZoteroItem = {
  key: string;
  data: { itemType?: string; title?: string; url?: string; parentItem?: string; deleted?: number };
};

// http/https, trailing slash and fragment do not make a different page
function normalise(url: string): string {
  return url.trim().replace(/^http:\/\//i, "https://").replace(/#.*$/, "").replace(/\/+$/, "").toLowerCase();
}

async function fetchItem(key: string): Promise<ZoteroItem | null> {
  try {
    const res = await fetch(`${ZOTERO_BASE}/items/${encodeURIComponent(key)}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    return res.ok ? ((await res.json()) as ZoteroItem) : null;
  } catch {
    return null;
  }
}

/**
 * The entry a file just saved has become: among the newest files in the
 * library, the latest that carries the address the save gave it (SaveOutcome's
 * url) — or the paper Zotero has since put it under. Looked for by date and
 * not by search: a file from disk has only its name for an address, which
 * other files share, and the search has its own idea of what matches.
 */
export async function findSavedInZotero(url: string): Promise<{ key: string; title: string; itemType: string } | null> {
  try {
    const params = new URLSearchParams({ itemType: "attachment", sort: "dateAdded", direction: "desc", limit: "15" });
    const res = await fetch(`${ZOTERO_BASE}/items?${params}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (!res.ok) return null;
    const file = ((await res.json()) as ZoteroItem[]).find((item) => item.data.url === url);
    const shown = file?.data.parentItem ? await fetchItem(file.data.parentItem) : file;
    return shown ? { key: shown.key, title: shown.data.title || url, itemType: shown.data.itemType || "" } : null;
  } catch {
    return null;
  }
}

/**
 * Is this URL already in the library? Quick search does not look at URLs, but
 * its "everything" mode does — attachments included, which is where a saved
 * page's URL usually lives. Matches are reported by the entry the reader would
 * see: the parent item when the hit is an attachment.
 */
export async function findInZoteroByUrl(url: string): Promise<{ key: string; title: string; itemType: string }[]> {
  const wanted = normalise(url);
  if (!wanted) return [];
  try {
    const params = new URLSearchParams({ q: url, qmode: "everything", limit: "25" });
    const res = await fetch(`${ZOTERO_BASE}/items?${params}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (!res.ok) return [];
    const hits = ((await res.json()) as ZoteroItem[]).filter((item) => normalise(item.data.url ?? "") === wanted);

    const seen = new Set<string>();
    const items: { key: string; title: string; itemType: string }[] = [];
    for (const hit of hits) {
      const shown = hit.data.parentItem ? await fetchItem(hit.data.parentItem) : hit;
      if (!shown || seen.has(shown.key)) continue;
      seen.add(shown.key);
      items.push({ key: shown.key, title: shown.data.title || url, itemType: shown.data.itemType || "" });
    }
    return items;
  } catch {
    return [];
  }
}
