import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { documentText, pageTextOf, type TextDocument } from "../lib/pdf-text.js";
import { looksLikePdf, pdfTextFromBytes } from "../lib/pdf-text-server.js";
import { paperPages } from "../lib/endpoint-tools.js";

// A PDF's text as the Reader keeps it — the same from the viewer in the
// browser and from the server reading a paper nobody has opened.

const fakeDoc = (pages: string[][]): TextDocument => ({
  numPages: pages.length,
  getPage: async (n) => ({ getTextContent: async () => ({ items: pages[n - 1].map((str) => ({ str })) }) }),
});

// A real, if tiny, PDF: one line of text a page
function tinyPdf(pages: string[]): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  pages.forEach((line, i) => {
    const stream = `BT /F1 12 Tf 72 720 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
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

  test("what is not a PDF is told apart by how it begins", () => {
    assert.equal(looksLikePdf(new TextEncoder().encode("<!doctype html>")), false);
    assert.equal(looksLikePdf(new Uint8Array()), false);
  });
});
