// A PDF's text as the Reader keeps it: page by page, each under its
// [page N] marker. One definition for the viewer in the browser, which reads
// the document it has open, and for the server, which reads a paper nobody
// has opened yet (lib/pdf-text-server.ts) — a paper's text is the same file
// whichever of them wrote it.

/** As much of pdf.js's document as the text needs. */
export type TextDocument = {
  numPages: number;
  getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>;
};

/** A page's text: its runs in order, on one line. */
export function pageTextOf(items: unknown[]): string {
  return items
    .map((item) => (item && typeof item === "object" && "str" in item ? String((item as { str: unknown }).str ?? "") : ""))
    .join(" ")
    .replace(/\u0000/g, " ")
    .replace(/\s+/g, " ");
}

/** The document's text up to `maxChars`, stopping after the page that reaches it. */
export async function documentText(doc: TextDocument, maxChars = 60000): Promise<string> {
  let text = "";
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    text += `\n\n[page ${p}]\n${pageTextOf(content.items)}`;
    if (text.length >= maxChars) break;
  }
  return text.slice(0, maxChars);
}

// How much of a paper is kept as its text (what the Reader has always kept)
export const PAPER_TEXT_CHARS = 150000;

// ── The PDF's own list of its sections ──

/** One line of a PDF's bookmarks: a section's heading, how deep it sits, and the page it opens on. */
export type OutlineEntry = { title: string; depth: number; page?: number };

type OutlineNode = { title?: string; dest?: string | unknown[] | null; items?: OutlineNode[] };

/** As much of pdf.js's document as its bookmarks need. */
export type OutlineDocument = {
  getOutline(): Promise<OutlineNode[] | null | undefined>;
  getDestination(name: string): Promise<unknown[] | null>;
  getPageIndex(ref: never): Promise<number>;
};

/**
 * The sections a PDF lists for itself, in order, down to `maxDepth` levels.
 * Empty when it lists none: most papers typeset with bookmarks do, a scan or
 * a page printed to PDF does not.
 */
export async function documentOutline(doc: OutlineDocument, maxDepth = 2, maxEntries = 80): Promise<OutlineEntry[]> {
  const entries: OutlineEntry[] = [];
  // A bookmark points at a place by name or outright; the place begins with the page
  const pageOf = async (dest: OutlineNode["dest"]): Promise<number | undefined> => {
    try {
      const place = typeof dest === "string" ? await doc.getDestination(dest) : dest;
      const at = Array.isArray(place) ? place[0] : undefined;
      if (typeof at === "number" && Number.isInteger(at)) return at + 1;
      if (at && typeof at === "object") return (await doc.getPageIndex(at as never)) + 1;
    } catch {
      // a bookmark that leads nowhere is still a heading
    }
    return undefined;
  };
  const walk = async (nodes: OutlineNode[] | null | undefined, depth: number): Promise<void> => {
    for (const node of nodes ?? []) {
      if (entries.length >= maxEntries) return;
      const title = String(node.title ?? "").replace(/[\u0000-\u001f\s]+/g, " ").trim();
      if (title) entries.push({ title: title.slice(0, 160), depth, page: await pageOf(node.dest) });
      if (depth < maxDepth) await walk(node.items, depth + 1);
    }
  };
  await walk(await doc.getOutline(), 1);
  return entries;
}
