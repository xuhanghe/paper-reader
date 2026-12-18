import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { documentOutline, documentText, pageTextOf, type OutlineDocument, type TextDocument } from "../lib/pdf-text.js";
import { looksLikePdf, pdfOutlineFromBytes, pdfTextFromBytes } from "../lib/pdf-text-server.js";
import { paperPages } from "../lib/endpoint-tools.js";

// A PDF's text as the Reader keeps it — the same from the viewer in the
// browser and from the server reading a paper nobody has opened.

const fakeDoc = (pages: string[][]): TextDocument => ({
  numPages: pages.length,
  getPage: async (n) => ({ getTextContent: async () => ({ items: pages[n - 1].map((str) => ({ str })) }) }),
});

// A real, if tiny, PDF: one line of text a page; `sections`, a bookmark for
// each page named
function tinyPdf(pages: string[], sections: string[] = []): Uint8Array {
  const root = 4 + pages.length * 2;
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R${sections.length ? ` /Outlines ${root} 0 R` : ""} >>`,
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((line, i) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  if (sections.length) {
    objects.push(`<< /Type /Outlines /First ${root + 1} 0 R /Last ${root + sections.length} 0 R /Count ${sections.length} >>`);
    sections.forEach((title, i) => {
      const links = [i > 0 ? `/Prev ${root + i} 0 R` : "", i < sections.length - 1 ? `/Next ${root + i + 2} 0 R` : ""].join(" ");
      objects.push(`<< /Title (${title}) /Parent ${root} 0 R /Dest [${4 + i * 2} 0 R /Fit] ${links} >>`);
    });
  }
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

describe("a page's text", () => {
  test("its runs in order on one line, whatever is not a run of text left out", () => {
    assert.equal(pageTextOf([{ str: "Careful" }, { str: "  reading\n" }, { type: "beginMarkedContent" }, { str: "of\u0000papers" }, null]), "Careful reading of papers ");
  });
});

describe("a document's text", () => {
  test("page by page, each under its marker, as the papers' files have it", async () => {
    const text = await documentText(fakeDoc([["Title", "Authors"], ["Second", "page"]]));
    assert.equal(text, "\n\n[page 1]\nTitle Authors\n\n[page 2]\nSecond page");
    assert.deepEqual([...paperPages(`# A paper\n\n${text}`)], [[1, "Title Authors"], [2, "Second page"]]);
  });

  test("no further than asked: it stops after the page that reaches the limit", async () => {
    let read = 0;
    const doc: TextDocument = { numPages: 50, getPage: async () => { read += 1; return { getTextContent: async () => ({ items: [{ str: "x".repeat(400) }] }) }; } };
    const text = await documentText(doc, 1000);
    assert.equal(text.length, 1000);
    assert.equal(read, 3);
  });
});

describe("read on the server", () => {
  test("a PDF's bytes give the same text, and how many pages it has", async () => {
    const bytes = tinyPdf(["Hello paper", "Second page here"]);
    assert.equal(looksLikePdf(bytes), true);
    const { text, pages } = await pdfTextFromBytes(bytes);
    assert.equal(pages, 2);
    assert.equal(text, "\n\n[page 1]\nHello paper\n\n[page 2]\nSecond page here");
    assert.equal(bytes[0], 0x25, "the caller's bytes are left whole");
  });

  test("a PDF with nothing to read out of it gives no text at all", async () => {
    const { text, pages } = await pdfTextFromBytes(tinyPdf(["", ""]));
    assert.deepEqual([text, pages], ["", 2]);
  });

  test("the sections a PDF lists for itself, each with the page it opens on; none from one that lists none", async () => {
    assert.deepEqual(await pdfOutlineFromBytes(tinyPdf(["Hello paper", "Second page here", "Third"], ["1 Introduction", "2 Design", "References"])), [
      { title: "1 Introduction", depth: 1, page: 1 },
      { title: "2 Design", depth: 1, page: 2 },
      { title: "References", depth: 1, page: 3 },
    ]);
    assert.deepEqual(await pdfOutlineFromBytes(tinyPdf(["Hello paper"])), []);
  });

  test("what is not a PDF is told apart by how it begins", () => {
    assert.equal(looksLikePdf(new TextEncoder().encode("<!doctype html>")), false);
    assert.equal(looksLikePdf(new Uint8Array()), false);
  });
});

describe("a PDF's own list of sections", () => {
  // Bookmarks as pdf.js gives them: a place by name, a place outright, a page
  // by its number, and one that leads nowhere
  const doc = (outline: Awaited<ReturnType<OutlineDocument["getOutline"]>>): OutlineDocument => ({
    getOutline: async () => outline,
    getDestination: async (name) => (name === "sec.design" ? [{ num: 31, gen: 0 }, { name: "XYZ" }] : null),
    getPageIndex: async (ref) => {
      if ((ref as { num: number }).num === 31) return 3;
      if ((ref as { num: number }).num === 40) return 8;
      throw new Error("no such page");
    },
  });

  test("in order, by how deep each sits, with its page whichever way the bookmark names it", async () => {
    const entries = await documentOutline(doc([
      { title: "1  Introduction\r", dest: [0, { name: "Fit" }], items: [] },
      { title: "2 Design", dest: "sec.design", items: [{ title: "2.1 Deferred validation", dest: [{ num: 40, gen: 0 }], items: [{ title: "2.1.1 Too deep to list", dest: null }] }] },
      { title: "", dest: [1] },
      { title: "References", dest: "sec.gone" },
      { title: "Appendix", dest: [{ num: 99, gen: 0 }] },
    ]));
    assert.deepEqual(entries, [
      { title: "1 Introduction", depth: 1, page: 1 },
      { title: "2 Design", depth: 1, page: 4 },
      { title: "2.1 Deferred validation", depth: 2, page: 9 },
      { title: "References", depth: 1, page: undefined },
      { title: "Appendix", depth: 1, page: undefined },
    ]);
  });

  test("none when the PDF lists none, and no more than asked of a very long list", async () => {
    assert.deepEqual(await documentOutline(doc(null)), []);
    const long = Array.from({ length: 200 }, (_, i) => ({ title: `Section ${i + 1}`, dest: [i] }));
    assert.equal((await documentOutline(doc(long), 2, 30)).length, 30);
  });
});
