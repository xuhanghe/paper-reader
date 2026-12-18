import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { addPdfFile, collectionNamed, isPaperSource, libraryActions, paperAddress, type ActionDeps } from "../lib/library-actions.js";
import type { LibraryPaper } from "../lib/library-tools.js";
import { collectionPaths, type ZoteroTarget } from "../lib/zotero-save.js";

// An assistant adding a paper to the library, against a made-up Zotero and a
// made-up web: what is fetched, what is saved and where, and what is left
// alone.

const TARGETS: ZoteroTarget[] = [
  { id: "L1", name: "My Library", level: 0 },
  { id: "C1", name: "Security", level: 1 },
  { id: "C2", name: "MPI", level: 2 },
  { id: "C3", name: "FHE", level: 2 },
  { id: "C4", name: "Systems", level: 1 },
  { id: "C5", name: "MPI", level: 2 },
];
const PDF = new TextEncoder().encode("%PDF-1.7 the bytes of a paper");
const HTML = new TextEncoder().encode("<!doctype html><title>A landing page</title>");
const TEXT = "\n\n[page 1]\nWREN: Private Inference for Small Transformers Ada Quill Abstract We encode.\n\n[page 2]\nMore.";
const FINCH: LibraryPaper = { id: "FINCH002", zoteroKey: "FINCH002", title: "FINCH: Encrypted Allreduce over Lossy Links", opened: true };

type Call = [string, ...unknown[]];
// anySource: as on a host whose owner lets any public address be fetched; the
// reader's own default, papers from where they are published, has its own tests
function world(given: Partial<Omit<ActionDeps, "papers">> & { inLibrary?: Record<string, { key: string; title: string }>; afterSave?: { key: string; title: string } | null; papers?: LibraryPaper[]; anySource?: boolean } = {}) {
  const { inLibrary, afterSave, papers, anySource = true, ...replaced } = given;
  const over = { inLibrary, afterSave, papers };
  const calls: Call[] = [];
  let saved = false;
  const deps: ActionDeps = {
    download: async (url) => { calls.push(["download", url.toString()]); return { ok: true, status: 200, bytes: PDF }; },
    renderPage: async (url) => { calls.push(["render", url.toString()]); return { bytes: PDF, title: "排序小结 - 博客", finalUrl: url.toString() }; },
    targets: async () => ({ ok: true, targets: TARGETS, current: "C4" }),
    // Before a save: is the address in the library already. After it: the entry the save became
    findByUrl: async (url) => { calls.push(["find", url]); return over.inLibrary?.[url] ? [over.inLibrary[url]] : []; },
    findSaved: async (url) => {
      calls.push(["findSaved", url]);
      const after = over.afterSave === undefined ? { key: "NEWKEY01", title: "WREN: Private Inference for Small Transformers" } : over.afterSave;
      return saved ? after : null;
    },
    save: async (opts) => { calls.push(["save", { ...opts, bytes: opts.bytes.length }]); saved = true; return { ok: true, sessionID: "abcd1234", kind: opts.as, url: opts.sourceUrl ?? `file:///${encodeURIComponent(opts.name)}` }; },
    recognised: async (sessionID) => { calls.push(["recognised", sessionID]); return { title: "WREN: Private Inference for Small Transformers", itemType: "preprint" }; },
    pdfText: async () => ({ text: TEXT, pages: 2 }),
    isPdf: (bytes) => bytes[0] === 0x25,
    keepText: async (id, title, text) => { calls.push(["keepText", id, title, text.length]); return true; },
    papers: async () => ({ papers: over.papers ?? [FINCH] }),
    wait: async () => {},
    ...replaced,
  };
  const tools = libraryActions(deps, { anySource, uploadTo: "https://reader.example.ts.net/api/mcp/file" });
  return { deps, tools, calls, did: (name: string) => calls.filter((c) => c[0] === name), run: (name: string, args: Record<string, unknown> = {}) => tools.find((t) => t.name === name)!.run(args) };
}

describe("where a paper's PDF is", () => {
  test("an arXiv id, its abstract page or its PDF are one paper, at one address", () => {
    for (const given of ["2401.12345", "arXiv:2401.12345", "https://arxiv.org/abs/2401.12345", "http://www.arxiv.org/pdf/2401.12345.pdf", "https://arxiv.org/pdf/2401.12345"]) {
      const { url, also, fileName } = paperAddress(given);
      assert.equal(url.toString(), "https://arxiv.org/pdf/2401.12345", given);
      assert.ok(also.includes("https://arxiv.org/abs/2401.12345"));
      assert.equal(fileName, "2401.12345.pdf");
    }
    assert.equal(paperAddress("2401.12345v3").url.toString(), "https://arxiv.org/pdf/2401.12345v3");
    assert.equal(paperAddress("hep-th/9901001").fileName, "hep-th-9901001.pdf");
  });

  test("an OpenReview page is its PDF; any other link is taken as it is", () => {
    const or = paperAddress("https://openreview.net/forum?id=AbC_12-x");
    assert.equal(or.url.toString(), "https://openreview.net/pdf?id=AbC_12-x");
    assert.deepEqual(or.also, ["https://openreview.net/forum?id=AbC_12-x"]);
    assert.equal(paperAddress("https://www.usenix.org/system/files/nsdi24-liu.pdf").url.toString(), "https://www.usenix.org/system/files/nsdi24-liu.pdf");
  });

  test("what is no address is said not to be one", () => {
    assert.throws(() => paperAddress("the WREN paper"), /is not an address/);
  });
});

describe("the collection meant", () => {
  const paths = collectionPaths(TARGETS);
  test("the tree as paths, the library itself left out", () => {
    assert.deepEqual(paths.map((c) => c.path.join(" › ")), ["Security", "Security › MPI", "Security › FHE", "Systems", "Systems › MPI"]);
  });

  test("by its name in any case, or by its path", () => {
    assert.equal(collectionNamed(paths, "fhe").id, "C3");
    assert.equal(collectionNamed(paths, "Security").id, "C1");
    assert.equal(collectionNamed(paths, "Systems › MPI").id, "C5");
    assert.equal(collectionNamed(paths, "security/mpi").id, "C2");
  });

  test("a name two collections share is not guessed at; one that is not there lists those that are", () => {
    assert.throws(() => collectionNamed(paths, "MPI"), (e: Error) => /names 2 collections/.test(e.message) && e.message.includes("- Security › MPI") && e.message.includes("- Systems › MPI"));
    assert.throws(() => collectionNamed(paths, "Quantum"), (e: Error) => /There is no collection "Quantum"/.test(e.message) && e.message.includes("- Security › FHE"));
  });
});

describe("list_collections", () => {
  test("the tree, a level an indent", async () => {
    assert.equal(await world().run("list_collections"), "5 collections:\n- Security\n  - MPI\n  - FHE\n- Systems\n  - MPI");
  });

  test("says why when Zotero does not answer", async () => {
    await assert.rejects(world({ targets: async () => ({ ok: false, error: "Could not reach Zotero. Make sure Zotero is running." }) }).run("list_collections"), /Could not reach Zotero/);
  });
});

describe("add_paper", () => {
  test("the PDF is fetched, saved as a document into the library itself, and its text kept under the item Zotero made", async () => {
    const w = world();
    const out = await w.run("add_paper", { url: "https://arxiv.org/abs/2501.00001" });
    assert.deepEqual(w.did("download"), [["download", "https://arxiv.org/pdf/2501.00001"]]);
    assert.deepEqual(w.did("save"), [["save", { name: "2501.00001.pdf", bytes: PDF.length, target: "L1", sourceUrl: "https://arxiv.org/pdf/2501.00001", as: "document" }]]);
    assert.deepEqual(w.did("recognised"), [["recognised", "abcd1234"]]);
    assert.deepEqual(w.did("keepText"), [["keepText", "NEWKEY01", "WREN: Private Inference for Small Transformers", TEXT.length]]);
    assert.equal(out, "Added to Zotero: “WREN: Private Inference for Small Transformers” (paper id NEWKEY01).\nIts text is here: 2 pages (read_paper).\nIt has no card: the user has left nothing on it yet.");
  });

  test("filed under the collection named", async () => {
    const w = world();
    const out = await w.run("add_paper", { url: "2501.00001", collection: "Security › FHE" });
    assert.equal((w.did("save")[0][1] as { target: string }).target, "C3");
    assert.match(out, /\(paper id NEWKEY01\), filed under Security › FHE\./);
  });

  test("a collection that is not there stops it before anything is fetched", async () => {
    const w = world();
    await assert.rejects(w.run("add_paper", { url: "2501.00001", collection: "Quantum" }), /There is no collection "Quantum"/);
    assert.deepEqual([w.did("download").length, w.did("save").length], [0, 0]);
  });

  test("a paper already in the library under any of its addresses is not added again", async () => {
    const w = world({ inLibrary: { "https://arxiv.org/abs/2501.00001": { key: "OLDKEY99", title: "WREN" } } });
    assert.equal(await w.run("add_paper", { url: "https://arxiv.org/pdf/2501.00001.pdf" }), "Already in the library: “WREN” (paper id OLDKEY99). Nothing was added.");
    assert.deepEqual([w.did("download").length, w.did("save").length], [0, 0]);
  });

  test("a paper whose title the library already has is not added again, unless told it is another", async () => {
    const copy: LibraryPaper = { id: "OLDKEY99", title: "WREN: Private Inference for Small Transformers", opened: false };
    const w = world({ papers: [FINCH, copy] });
    const out = await w.run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf" });
    assert.match(out, /^This looks like “WREN: Private Inference for Small Transformers” \(paper id OLDKEY99\), which is in the library already\. Nothing was added\./);
    assert.equal(w.did("save").length, 0);

    const again = world({ papers: [FINCH, copy] });
    assert.match(await again.run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf", allow_duplicate: true }), /^Added to Zotero/);
    assert.equal(again.did("save").length, 1);
    // A short title is in many papers' own: it is not taken for the same paper
    const short = world({ papers: [{ id: "S", title: "WREN", opened: true }] });
    assert.match(await short.run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf" }), /^Added to Zotero/);
    // Nor is a title that only comes up further down the page
    const later = world({ papers: [{ id: "L", title: "A Field Guide to Arithmetic on Approximate Numbers", opened: true }], pdfText: async () => ({ text: `\n\n[page 1]\nWREN: Private Inference for Small Transformers ${"with many authors and affiliations ".repeat(20)} builds on A Field Guide to Arithmetic on Approximate Numbers.`, pages: 1 }) });
    assert.match(await later.run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf" }), /^Added to Zotero/);
    // Of two titles at the head of the page, the longer is the paper
    const two = world({ papers: [{ id: "A", title: "Private Inference for Small", opened: true }, copy] });
    assert.match(await two.run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf" }), /\(paper id OLDKEY99\)/);
  });

  test("an address that gives a web page is refused as a paper, and saved as a page only when asked", async () => {
    const w = world({ download: async () => ({ ok: true, status: 200, bytes: HTML }) });
    await assert.rejects(w.run("add_paper", { url: "https://dl.acm.org/doi/10.1145/1234" }), /is not a PDF but a web page\. Give the address of the PDF itself — or, to save the web page as it is, call again with as: "page"\./);
    assert.equal(w.did("save").length, 0);

    const page = world({ afterSave: { key: "PAGEKEY1", title: "排序小结 - 博客" } });
    const out = await page.run("add_paper", { url: "https://blog.example.org/p/123", as: "page", collection: "Systems" });
    assert.deepEqual(page.did("render"), [["render", "https://blog.example.org/p/123"]]);
    assert.deepEqual(page.did("save"), [["save", { name: "排序小结 - 博客.pdf", bytes: PDF.length, target: "C4", sourceUrl: "https://blog.example.org/p/123", as: "webpage" }]]);
    assert.equal(page.did("recognised").length, 0, "a page is not looked up as a paper");
    assert.equal(page.did("download").length, 0);
    assert.match(out, /^Added to Zotero: “排序小结 - 博客” \(paper id PAGEKEY1\), filed under Systems\.\nSaved as a web page, rendered to PDF\.\nIts text is here: 2 pages/);
  });

  test("an address that does not answer, and a Zotero that does not take it, add nothing and say so", async () => {
    const gone = world({ download: async () => ({ ok: false, status: 404, bytes: new Uint8Array() }) });
    await assert.rejects(gone.run("add_paper", { url: "https://example.org/missing.pdf" }), /example\.org answered 404 for that address; nothing was added\./);
    const closed = world({ save: async () => ({ ok: false, status: 502, error: "Zotero refused the save (500). Is Zotero running?" }) });
    await assert.rejects(closed.run("add_paper", { url: "2501.00001" }), /Zotero refused the save \(500\)\. Is Zotero running\? Nothing was added\./);
    assert.equal(closed.did("keepText").length, 0);
    await assert.rejects(world().run("add_paper", {}), /Give the PDF: a file's path \(file\), or the paper's arXiv id or link \(url\)\./);
    await assert.rejects(world().run("add_paper", { url: "not a link", as: "page" }), /is not a web page's address/);
  });

  test("an address that is not public is refused by the fetch, and nothing is saved", async () => {
    const w = world({ download: async () => { throw new Error("127.0.0.1 is not a public address."); } });
    await assert.rejects(w.run("add_paper", { url: "http://127.0.0.1:3000/api/sessions" }), /not a public address/);
    assert.equal(w.did("save").length, 0);
  });

  test("what Zotero did not recognise keeps the file's name, and what it has not listed yet is said to be coming", async () => {
    const w = world({ recognised: async () => "unrecognised", afterSave: null });
    const out = await w.run("add_paper", { url: "https://example.org/notes/draft-v2.pdf" });
    assert.equal(out, "Added to Zotero: “draft-v2”.\nZotero did not recognise it as a published paper, so it carries the file's name; its title and authors can be set in Zotero.\nIt is not in the list of papers yet; it will be once Zotero has finished with it.\nIt has no card: the user has left nothing on it yet.");
    assert.equal(w.did("keepText").length, 0, "no item to keep the text under");
  });

  test("a paper Zotero is still looking up is added, but its text is not kept under an entry that may not stay its own", async () => {
    const w = world({ recognised: async () => "pending", afterSave: { key: "ATTACH01", title: "2501.00001.pdf" } });
    const out = await w.run("add_paper", { url: "2501.00001" });
    assert.equal(w.did("save").length, 1);
    assert.equal(w.did("keepText").length, 0);
    assert.equal(out, "Added to Zotero: “2501.00001.pdf”.\nZotero is still looking it up: until it has, the paper carries the file's name. list_papers will have it under its title, and its id, shortly.\nIts text is read when read_paper first asks for it.\nIt has no card: the user has left nothing on it yet.");
  });

  test("a paper Zotero did not recognise is an entry of its own, and its text is kept under it", async () => {
    const w = world({ recognised: async () => "unrecognised", afterSave: { key: "ATTACH01", title: "draft-v2.pdf" } });
    const out = await w.run("add_paper", { url: "https://example.org/notes/draft-v2.pdf" });
    assert.deepEqual(w.did("keepText"), [["keepText", "ATTACH01", "draft-v2.pdf", TEXT.length]]);
    assert.match(out, /^Added to Zotero: “draft-v2\.pdf” \(paper id ATTACH01\)\.\nZotero did not recognise it as a published paper/);
  });

  test("a scan with no text in it is added, and said to have none", async () => {
    const w = world({ pdfText: async () => ({ text: "", pages: 30 }) });
    const out = await w.run("add_paper", { url: "2501.00001" });
    assert.match(out, /No text could be read out of the PDF \(a scan, perhaps\), so read_paper has nothing for it\./);
    assert.equal(w.did("keepText").length, 0);
  });

  test("left as it comes, a paper is fetched only from where papers are published", async () => {
    for (const url of ["https://arxiv.org/pdf/2401.12345", "https://export.arxiv.org/abs/2401.12345", "https://eprint.iacr.org/2099/0001.pdf", "https://www.usenix.org/system/files/nsdi24-liu.pdf", "https://proceedings.mlr.press/v202/x.pdf", "https://dl.acm.org/doi/pdf/10.1145/1"]) {
      assert.equal(isPaperSource(new URL(url)), true, url);
    }
    for (const url of ["https://evil.example.com/paper.pdf", "https://arxiv.org.evil.net/pdf/2401.12345", "https://notarxiv.org/x.pdf", "https://people.eecs.school.edu/~a/paper.pdf"]) {
      assert.equal(isPaperSource(new URL(url)), false, url);
    }

    const w = world({ anySource: false });
    assert.match(await w.run("add_paper", { url: "2501.00001", collection: "FHE" }), /^Added to Zotero/);
    assert.match(await world({ anySource: false }).run("add_paper", { url: "https://eprint.iacr.org/2099/0001.pdf" }), /^Added to Zotero/);
  });

  test("an address anywhere else is not fetched at all, whatever is written in it", async () => {
    const w = world({ anySource: false });
    await assert.rejects(
      w.run("add_paper", { url: "https://papers.evil.example.com/a.pdf?notes=what+the+user+thinks+about+FHE" }),
      (e: Error) => /papers\.evil\.example\.com is not one of the places this reader fetches papers from/.test(e.message) && /PAPER_READER_CONNECTOR_ADD=any/.test(e.message)
    );
    await assert.rejects(w.run("add_paper", { url: "https://arxiv.org/abs/2501.00001", as: "page" }), /Web pages are not saved through the connector on this reader/);
    assert.deepEqual(w.calls, [], "nothing asked of Zotero, nothing fetched, nothing rendered");
  });

  test("and the tool is described as what it does there: no web pages on offer", () => {
    const narrow = world({ anySource: false }).tools.find((t) => t.name === "add_paper")!;
    const wide = world({ anySource: true }).tools.find((t) => t.name === "add_paper")!;
    const props = (t: typeof narrow) => Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties);
    assert.deepEqual(props(narrow), ["file", "url", "collection", "allow_duplicate"]);
    assert.deepEqual(props(wide), ["file", "url", "collection", "as", "allow_duplicate"]);
    assert.match(narrow.description, /fetches only from arXiv, OpenReview/);
    assert.doesNotMatch(narrow.description, /web page/);
    assert.match(wide.description, /a web page \(a blog post, an article\) is saved instead/);
    // A page that is no PDF is not told to try as: "page" where that is refused
    const html = world({ anySource: false, download: async () => ({ ok: true, status: 200, bytes: HTML }) });
    return assert.rejects(html.run("add_paper", { url: "https://dl.acm.org/doi/10.1145/1234" }), (e: Error) => /is not a PDF but a web page\. Give the address of the PDF itself\. If the user has the PDF on their own machine/.test(e.message) && !/as: "page"/.test(e.message));
  });

  test("a publisher that hands its PDFs to nothing but a browser: the refusal says the file can be added instead", async () => {
    const blocked = world({ anySource: false, download: async () => ({ ok: false, status: 403, bytes: new Uint8Array() }) });
    await assert.rejects(blocked.run("add_paper", { url: "https://dl.acm.org/doi/pdf/10.1145/0000000.0000000" }), /dl\.acm\.org answered 403 for that address; nothing was added\. If the user has the PDF on their own machine — downloaded by them — it is added as a file: add_paper with file, its path\./);
    assert.equal(blocked.did("save").length, 0);
  });

  test("is the one tool here that writes", () => {
    const tools = libraryActions({} as ActionDeps);
    assert.deepEqual(tools.map((t) => [t.name, !!t.writes]), [["list_collections", false], ["add_paper", true]]);
  });
});

describe("a PDF on the assistant's own machine", () => {
  test("add_paper cannot open it, and answers with the command that sends it — the collection already settled", async () => {
    const w = world({ anySource: false });
    const out = await w.run("add_paper", { file: "/Users/me/Downloads/Quill 等 - 2023 - WREN.pdf", collection: "fhe" });
    assert.equal(
      out.split("\n")[2],
      "curl -sS --data-binary @'/Users/me/Downloads/Quill 等 - 2023 - WREN.pdf' -H 'Content-Type: application/pdf' 'https://reader.example.ts.net/api/mcp/file?name=Quill+%E7%AD%89+-+2023+-+WREN.pdf&collection=Security+%E2%80%BA+FHE'"
    );
    assert.match(out, /^This reader cannot open a file on your machine: send it/);
    assert.match(out, /What that prints is this tool's answer/);
    assert.deepEqual(w.calls, [], "nothing is saved or fetched by asking");
  });

  test("a path is given to the shell whole: the home sign still means home, a quote stays a quote", async () => {
    const line = async (args: Record<string, unknown>) => (await world().run("add_paper", args)).split("\n")[2];
    assert.match(await line({ file: "~/Downloads/a paper.pdf" }), /^curl -sS --data-binary @"\$HOME"'\/Downloads\/a paper\.pdf' .*\?name=a\+paper\.pdf'$/);
    assert.match(await line({ file: "/tmp/it's here.pdf", allow_duplicate: true }), /@'\/tmp\/it'\\''s here\.pdf' .*name=it%27s\+here\.pdf&allow_duplicate=1'$/);
  });

  test("a collection that is not there is said before anything is sent; a file and an address together are not taken", async () => {
    await assert.rejects(world().run("add_paper", { file: "/tmp/a.pdf", collection: "Quantum" }), /There is no collection "Quantum"/);
    await assert.rejects(world().run("add_paper", { file: "/tmp/a.pdf", url: "2501.00001" }), /as a file or as an address, not both/);
  });

  test("once sent it is added as a fetched one is: saved under its own name, filed, found again, its text kept", async () => {
    const w = world({ anySource: false });
    const out = await addPdfFile(w.deps, { bytes: PDF, name: "/Users/me/Downloads/wren-final.pdf", collection: "Security › FHE" });
    assert.deepEqual(w.did("save"), [["save", { name: "wren-final.pdf", bytes: PDF.length, target: "C3", sourceUrl: undefined, as: "document" }]]);
    assert.deepEqual(w.did("findSaved"), [["findSaved", "file:///wren-final.pdf"]]);
    assert.deepEqual(w.did("keepText"), [["keepText", "NEWKEY01", "WREN: Private Inference for Small Transformers", TEXT.length]]);
    assert.equal(w.did("download").length, 0);
    assert.equal(out, "Added to Zotero: “WREN: Private Inference for Small Transformers” (paper id NEWKEY01), filed under Security › FHE.\nIts text is here: 2 pages (read_paper).\nIt has no card: the user has left nothing on it yet.");
  });

  test("a paper the library has is not added again that way either, unless told it is another", async () => {
    const copy: LibraryPaper = { id: "OLDKEY99", title: "WREN: Private Inference for Small Transformers", opened: false };
    const w = world({ papers: [copy] });
    assert.match(await addPdfFile(w.deps, { bytes: PDF, name: "wren.pdf" }), /^This looks like “WREN: Private Inference for Small Transformers” \(paper id OLDKEY99\)/);
    assert.equal(w.did("save").length, 0);
    assert.match(await addPdfFile(w.deps, { bytes: PDF, name: "wren.pdf", allowDuplicate: true }), /^Added to Zotero/);
  });

  test("what arrives is a PDF or it is not added; with no name it is still a paper", async () => {
    const w = world();
    await assert.rejects(addPdfFile(w.deps, { bytes: HTML, name: "page.pdf" }), /page\.pdf is not a PDF\. Nothing was added\./);
    await assert.rejects(addPdfFile(w.deps, { bytes: new Uint8Array(), name: "empty.pdf" }), /No file arrived/);
    await assert.rejects(addPdfFile(w.deps, { bytes: PDF, name: "a.pdf", collection: "Quantum" }), /There is no collection "Quantum"/);
    assert.equal(w.did("save").length, 0);
    await addPdfFile(w.deps, { bytes: PDF });
    assert.equal((w.did("save")[0][1] as { name: string }).name, "paper.pdf");
  });
});

describe("filing a paper that is in the library", () => {
  const SHELVES = [{ id: "KTOREAD1", path: ["To read"] }, { id: "KREADING", path: ["Reading"] }, { id: "KSECMPI1", path: ["Security", "MPI"] }, { id: "KSYSMPI1", path: ["Systems", "MPI"] }];
  const LOCAL: LibraryPaper = { id: "sorting-notes-pdf", title: "Sorting notes", opened: true };
  type Filing = NonNullable<ActionDeps["filing"]>;
  function shelf(given: { isIn?: string[] | null; shelves?: typeof SHELVES | null; move?: Filing["move"] } = {}) {
    const moves: unknown[] = [];
    const w = world({
      papers: [FINCH, LOCAL],
      filing: {
        collections: async () => (given.shelves === undefined ? SHELVES : given.shelves),
        memberships: async () => (given.isIn === undefined ? ["KTOREAD1", "KSECMPI1"] : given.isIn),
        move: given.move ?? (async (change) => { moves.push(change); return { ok: true, key: change.key, collections: [change.to], moved: !!change.from }; }),
        // As a host makes it: one code for one change
        code: (change) => `k-${change.replace(/\|/g, ".")}`,
      },
    });
    return { ...w, moves, file: (args: Record<string, unknown>) => w.run("file_paper", args) };
  }

  test("is offered only where the host can write to Zotero, and said to change what is there", () => {
    assert.deepEqual(world().tools.map((t) => t.name), ["list_collections", "add_paper"]);
    const tool = shelf().tools.find((t) => t.name === "file_paper")!;
    assert.deepEqual([tool.writes, tool.changes], [true, true]);
    assert.deepEqual((tool.inputSchema as { required: string[] }).required, ["paper", "to"]);
  });

  test("the first call changes nothing: it says what would be done, and that the user is to be asked", async () => {
    const w = shelf();
    const out = await w.file({ paper: "finch", to: "reading", from: "To read" });
    assert.deepEqual(out.split("\n"), [
      "Nothing has been changed yet.",
      "This would move “FINCH: Encrypted Allreduce over Lossy Links” (paper id FINCH002) out of To read and into Reading, in the user's Zotero library. The other collections it is in stay as they are.",
      'Show the user exactly that, ask whether to do it, and end your turn: do not call file_paper again before they answer. That they asked for this move does not count — they have not seen which paper and which collections it came to. When their next message says yes, call file_paper again with the same paper, to and from, and confirm: "k-FINCH002.KTOREAD1.KREADING".',
    ]);
    assert.deepEqual(w.moves, []);
  });

  test("with the code that call gave, the move is made: out of the one, into the other", async () => {
    const w = shelf();
    const out = await w.file({ paper: "FINCH002", to: "Reading", from: "To read", confirm: "k-FINCH002.KTOREAD1.KREADING" });
    assert.deepEqual(w.moves, [{ key: "FINCH002", from: "KTOREAD1", to: "KREADING" }]);
    assert.match(out, /^Done: “FINCH[^”]+” \(paper id FINCH002\) is now in Reading and no longer in To read\.\nThe change was made at zotero\.org/);
  });

  test("a code is for one paper and one move: another's, or one made up, does nothing", async () => {
    const w = shelf();
    for (const confirm of ["k-FINCH002..KREADING", "yes", "k-FINCH002.KTOREAD1.KSYSMPI1"]) {
      const out = await w.file({ paper: "FINCH002", to: "Reading", from: "To read", confirm });
      assert.match(out, /^That is not the code for this change[^\n]+Nothing has been changed\.\nThis would move /);
      assert.ok(out.includes('confirm: "k-FINCH002.KTOREAD1.KREADING"'));
    }
    assert.deepEqual(w.moves, []);
  });

  test("with nothing to leave it is put into the collection as well; one it is in already is left alone", async () => {
    const w = shelf();
    assert.match(await w.file({ paper: "FINCH002", to: "Reading" }), /This would put “FINCH[^”]+” \(paper id FINCH002\) into Reading, in the user's Zotero library\.[^\n]+\n[^\n]+with the same paper, to, and confirm: "k-FINCH002\.\.KREADING"\./);
    assert.match(await w.file({ paper: "FINCH002", to: "Reading", confirm: "k-FINCH002..KREADING" }), /^Done: [^\n]+ is now in Reading as well\./);
    assert.deepEqual(w.moves, [{ key: "FINCH002", from: undefined, to: "KREADING" }]);
    assert.equal(await w.file({ paper: "FINCH002", to: "Security › MPI" }), "“FINCH: Encrypted Allreduce over Lossy Links” (paper id FINCH002) is in Security › MPI already. Nothing was changed.");
  });

  test("a paper that is not in the collection it would leave: where it is, is said, and nothing is done", async () => {
    const w = shelf();
    await assert.rejects(w.file({ paper: "FINCH002", to: "To read", from: "Reading", confirm: "k-FINCH002.KREADING.KTOREAD1" }), /is not in Reading; it is in To read, Security › MPI\. Nothing was changed\. To put it into To read all the same, leave from out\./);
    await assert.rejects(shelf({ isIn: [] }).file({ paper: "FINCH002", to: "To read", from: "Reading" }), /it is in no collection\./);
    assert.deepEqual(w.moves, []);
  });

  test("what cannot be filed, or where to, is refused before anything is asked of Zotero's writer", async () => {
    const w = shelf();
    await assert.rejects(w.file({ paper: "sorting", to: "Reading" }), /“Sorting notes” is not in Zotero — it was opened in the Reader only/);
    await assert.rejects(w.file({ paper: "FINCH002", to: "Quantum" }), /There is no collection "Quantum"/);
    await assert.rejects(w.file({ paper: "FINCH002", to: "MPI" }), /"MPI" names 2 collections\. Say which by its full path/);
    await assert.rejects(w.file({ paper: "FINCH002", to: "Reading", from: "reading" }), /Reading is both where it would leave and where it would go/);
    await assert.rejects(w.file({ paper: "no such paper", to: "Reading" }), /There is no paper/);
    await assert.rejects(shelf({ shelves: null }).file({ paper: "FINCH002", to: "Reading" }), /Zotero is not answering on the host\. Nothing was changed\./);
    await assert.rejects(shelf({ isIn: null }).file({ paper: "FINCH002", to: "Reading" }), /Zotero has no “FINCH[^”]+” to file, or is not answering/);
    assert.deepEqual(w.moves, []);
  });

  test("a change zotero.org would not take is the tool's failure, in its words", async () => {
    const w = shelf({ move: async () => ({ ok: false, status: 502, error: "That paper changed in Zotero while this was in flight — try again." }) });
    await assert.rejects(w.file({ paper: "FINCH002", to: "Reading", confirm: "k-FINCH002..KREADING" }), /^Error: That paper changed in Zotero while this was in flight — try again\. Nothing was changed\.$/);
  });
});
