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
