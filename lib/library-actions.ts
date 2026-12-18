// What an assistant connected to the library can do to it, beside reading
// (lib/library-tools.ts): add a paper — one it has this reader fetch, or a
// PDF sent from its own machine — and file a paper that is there under a
// collection, once the user has agreed to that very move. Each step is the
// Reader's own — the save into Zotero its "save to Zotero" uses, the page
// rendering its "open a URL" uses, the text its viewer keeps, the move its
// drag and drop makes — handed in, so this file only puts them in order, and
// is tested against made-up ones. Nothing here removes anything from the
// library, and which collections a paper is in is all it changes.
import { findPaper, type LibraryPaper } from "@/lib/library-tools";
import type { McpTool } from "@/lib/mcp";
import type { MoveOutcome } from "@/lib/zotero-collections";
import { collectionPaths, type Recognition, type SaveOutcome, type TargetsOutcome } from "@/lib/zotero-save";

export type ActionDeps = {
  /** A public address fetched, every redirect checked (lib/public-url.ts); throws for one that is not public. */
  download(url: URL): Promise<{ ok: boolean; status: number; bytes: Uint8Array; fileName?: string }>;
  /** A web page as the browser draws it, as a PDF (lib/fetch-page.ts). */
  renderPage(url: URL): Promise<{ bytes: Uint8Array; title: string; finalUrl: string } | null>;
  targets(): Promise<TargetsOutcome>;
  findByUrl(url: string): Promise<{ key: string; title: string }[]>;
  save(opts: { name: string; bytes: Uint8Array; target: string; sourceUrl?: string; as: "document" | "webpage" }): Promise<SaveOutcome>;
  /** The entry a save has become, by the address the save was given (SaveOutcome's url); null while Zotero has none. */
  findSaved(url: string): Promise<{ key: string; title: string } | null>;
  recognised(sessionID: string): Promise<Recognition>;
  pdfText(bytes: Uint8Array): Promise<{ text: string; pages: number }>;
  isPdf(bytes: Uint8Array): boolean;
  /** Keeps a paper's text under its id unless one is kept already; whether it wrote. */
  keepText(id: string, title: string, text: string): Promise<boolean>;
  papers(): Promise<{ papers: LibraryPaper[] }>;
  wait(ms: number): Promise<void>;
  /** Filing a paper that is in the library; absent on a host with no way to write to Zotero. */
  filing?: {
    /** Every collection by its key and its path; null when Zotero is not answering. */
    collections(): Promise<{ id: string; path: string[] }[] | null>;
    /** The keys of the collections a paper is in; null when Zotero does not have it, or is not answering. */
    memberships(key: string): Promise<string[] | null>;
    move(change: { key: string; from?: string; to: string }): Promise<MoveOutcome>;
    /** A short code standing for one change: the same for the same change, and not to be guessed. */
    code(change: string): string;
  };
};

class Refusal extends Error {}

// Where papers are published. An assistant chooses the address a paper is
// fetched from, and what it chooses may have been put in its head by a page
// or a paper it read: an address of the writer's own, with what the assistant
// knows of this library spelled out in it, would carry that out of the house.
// So unless the host's owner has said any address will do, a paper is fetched
// from these and nowhere else, and no redirect leads away from them.
export const PAPER_SOURCES = [
  "arxiv.org", "openreview.net", "aclanthology.org", "iacr.org", "usenix.org", "mlr.press", "neurips.cc", "nips.cc", "thecvf.com",
  "acm.org", "ieee.org", "computer.org", "vldb.org", "ndss-symposium.org", "jmlr.org", "aaai.org", "ijcai.org", "iclr.cc",
  "biorxiv.org", "medrxiv.org", "nature.com", "science.org", "springer.com", "pnas.org", "doi.org",
];
const SOURCES_IN_WORDS = "arXiv, OpenReview, the ACL Anthology, IACR ePrint, USENIX, PMLR, NeurIPS, CVF, ACM, IEEE and the like";

/** Whether an address is at one of the places papers are published. */
export function isPaperSource(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return PAPER_SOURCES.some((source) => host === source || host.endsWith(`.${source}`));
}

const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const squash = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * The address a paper's PDF is at, from what was given: a link to the PDF, or
 * the page arXiv or OpenReview shows it on, or an arXiv id. `also` are the
 * other addresses the same paper may already be in the library under.
 */
export function paperAddress(given: string): { url: URL; also: string[]; fileName?: string } {
  const raw = given.trim();
  const arxivId = /^(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i.exec(raw)?.[1];
  let url: URL;
  try {
    url = new URL(arxivId ? `https://arxiv.org/abs/${arxivId}` : raw);
  } catch {
    throw new Refusal(`"${raw.slice(0, 120)}" is not an address. Give the link to the paper's PDF, its arXiv link or id, or a web page's link.`);
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "arxiv.org" || host.endsWith(".arxiv.org")) {
    const id = /^\/(?:abs|pdf|html)\/(.+?)(?:\.pdf)?\/?$/.exec(url.pathname)?.[1];
    if (id) return { url: new URL(`https://arxiv.org/pdf/${id}`), also: [`https://arxiv.org/abs/${id}`, `https://arxiv.org/pdf/${id}.pdf`], fileName: `${id.replace(/\//g, "-")}.pdf` };
  }
  if (host === "openreview.net" && (url.pathname === "/forum" || url.pathname === "/pdf") && url.searchParams.get("id")) {
    const id = url.searchParams.get("id")!;
    return { url: new URL(`https://openreview.net/pdf?id=${encodeURIComponent(id)}`), also: [`https://openreview.net/forum?id=${id}`], fileName: `${id}.pdf` };
  }
  return { url, also: [] };
}

/** The collection meant by a name, or by its path ("Security › MPI", "Security/MPI"). */
export function collectionNamed(paths: { id: string; path: string[] }[], wanted: string): { id: string; path: string[] } {
  const parts = wanted.split(/\s*[›>/]\s*/).map((p) => p.trim().toLowerCase()).filter(Boolean);
  const ends = (path: string[]) => parts.length <= path.length && parts.every((p, i) => path[path.length - parts.length + i].toLowerCase() === p);
  const found = paths.filter((c) => ends(c.path));
  // The whole path, when it also ends a longer one
  const exact = found.filter((c) => c.path.length === parts.length);
  const pick = exact.length === 1 ? exact : found;
  if (pick.length === 1) return pick[0];
  const list = (pick.length ? pick : paths).slice(0, 60).map((c) => `- ${c.path.join(" › ")}`).join("\n");
  throw new Refusal(pick.length ? `"${wanted}" names ${pick.length} collections. Say which by its full path:\n${list}` : `There is no collection "${wanted}". The collections are:\n${list}\nA new one is made in Zotero or in the Reader, not here.`);
}

// Where a paper is filed: the library itself ("L1") unless a collection is named
type Place = { target: string; filed: string };
async function placeFor(deps: ActionDeps, collection: string): Promise<Place> {
  if (!collection) return { target: "L1", filed: "" };
  const outcome = await deps.targets();
  if (!outcome.ok) throw new Refusal(outcome.error);
  const found = collectionNamed(collectionPaths(outcome.targets), collection);
  return { target: found.id, filed: found.path.join(" › ") };
}

// A PDF in hand — fetched here, or sent from the assistant's machine — put
// into Zotero: unless the library has the paper already, saved, filed, and
// its text kept under the entry Zotero makes of it.
async function addDocument(deps: ActionDeps, doc: { bytes: Uint8Array; name: string; place: Place; sourceUrl?: string; asPage?: boolean; allowDuplicate?: boolean }): Promise<string> {
  const { bytes, name, place, asPage = false } = doc;
  const read = await deps.pdfText(bytes).catch(() => ({ text: "", pages: 0 }));
  if (!asPage && !doc.allowDuplicate && read.text) {
    // A paper's title stands at the head of its first page: a title the
    // library has there is this paper again. A short title is in many
    // papers' own, so it proves nothing; of several, the longest is meant.
    const opening = squash(read.text.replace(/\[page \d+\]/, "").slice(0, 500));
    const { papers } = await deps.papers();
    const same = papers
      .filter((p) => squash(p.title).length >= 16 && opening.includes(squash(p.title)))
      .sort((a, b) => squash(b.title).length - squash(a.title).length)[0];
    if (same) return `This looks like “${same.title}” (paper id ${same.id}), which is in the library already. Nothing was added. If it is a different paper, add it again with allow_duplicate.`;
  }

  const saved = await deps.save({ name: /\.pdf$/i.test(name) ? name : `${name}.pdf`, bytes, target: place.target, sourceUrl: doc.sourceUrl, as: asPage ? "webpage" : "document" });
  if (!saved.ok) throw new Refusal(`${saved.error} Nothing was added.`);

  // Zotero looks a paper up after taking it, and the entry it makes is the
  // paper. Until it has finished, which entry that is is not settled, and
  // text kept under the wrong one would be lost.
  const recognition = asPage ? "unrecognised" : await deps.recognised(saved.sessionID);
  const recognised = typeof recognition === "object" ? recognition : null;
  let item: { key: string; title: string } | null = null;
  for (let attempt = 0; attempt < 6 && !item; attempt++) {
    if (attempt) await deps.wait(1000);
    item = await deps.findSaved(saved.url);
  }
  const settled = recognition !== "pending";
  const title = recognised?.title || item?.title || name.replace(/\.pdf$/i, "");
  const kept = item && settled && read.text ? await deps.keepText(item.key, title, read.text) : false;

  const lines = [
    `Added to Zotero: “${title}”${item && settled ? ` (paper id ${item.key})` : ""}${place.filed ? `, filed under ${place.filed}` : ""}.`,
    asPage ? "Saved as a web page, rendered to PDF." : recognised ? "" : settled ? "Zotero did not recognise it as a published paper, so it carries the file's name; its title and authors can be set in Zotero." : "Zotero is still looking it up: until it has, the paper carries the file's name. list_papers will have it under its title, and its id, shortly.",
    saved.warning ?? "",
    !settled ? "Its text is read when read_paper first asks for it." : !item ? "It is not in the list of papers yet; it will be once Zotero has finished with it." : kept ? `Its text is here: ${read.pages} page${read.pages === 1 ? "" : "s"} (read_paper).` : read.text ? "" : "No text could be read out of the PDF (a scan, perhaps), so read_paper has nothing for it.",
    "It has no card: the user has left nothing on it yet.",
  ];
  return lines.filter(Boolean).join("\n");
}

/**
 * A PDF sent from the assistant's own machine — one the user downloaded, or
 * one its publisher hands to nothing but a browser — added as add_paper adds
 * one it fetched itself. The answer is add_paper's.
 */
export async function addPdfFile(deps: ActionDeps, file: { bytes: Uint8Array; name?: string; collection?: string; allowDuplicate?: boolean }): Promise<string> {
  const name = (text(file.name).split(/[\\/]/).pop() || "paper.pdf").slice(0, 200);
  if (!file.bytes.length) throw new Refusal("No file arrived: the request's body is the PDF itself.");
  if (!deps.isPdf(file.bytes)) throw new Refusal(`${name} is not a PDF. Nothing was added.`);
  return addDocument(deps, { bytes: file.bytes, name, place: await placeFor(deps, text(file.collection)), allowDuplicate: file.allowDuplicate });
}

// A path as a shell takes it, whatever is in it; ~ stays the user's home
const shellPath = (path: string) => {
  const quoted = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return path.startsWith("~/") ? `"$HOME"${quoted(path.slice(1))}` : quoted(path);
};

/**
 * `anySource`: the host's owner lets an assistant have any public address
 * fetched, and web pages saved; otherwise papers come from PAPER_SOURCES only.
 * `uploadTo`: the address a file on the assistant's machine is sent to (the
 * route that answers with addPdfFile).
 */
export function libraryActions(deps: ActionDeps, { anySource = false, uploadTo = "" }: { anySource?: boolean; uploadTo?: string } = {}): McpTool[] {
  const asFile = "If the user has the PDF on their own machine — downloaded by them — it is added as a file: add_paper with file, its path.";
  const elsewhere = `${asFile} The host's owner can also allow any address: PAPER_READER_CONNECTOR_ADD=any.`;
  const listCollections: McpTool = {
    name: "list_collections",
    title: "Collections in the library",
    description: "The collections of the user's Zotero library, as a tree: where a paper can be filed when it is added.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    async run() {
      const outcome = await deps.targets();
      if (!outcome.ok) throw new Refusal(outcome.error);
      const paths = collectionPaths(outcome.targets);
      if (!paths.length) return "The library has no collections; a paper added goes into the library itself.";
      return [`${paths.length} collection${paths.length === 1 ? "" : "s"}:`, ...paths.map((c) => `${"  ".repeat(c.path.length - 1)}- ${c.path[c.path.length - 1]}`)].join("\n");
    },
  };

  const addPaper: McpTool = {
    name: "add_paper",
    title: "Add a paper to the library",
    writes: true,
    description: [
      "Add a paper to the user's Zotero library, where it reaches every device of theirs: a PDF and the collection to file it under. Zotero works out its title and authors, and its text is kept so read_paper can read it at once.",
      "The PDF is either a file on the user's machine (file: its path) or an address this reader fetches it from (url).",
      anySource
        ? "As url: the PDF's link, an arXiv or OpenReview link, or an arXiv id. With as: \"page\", a web page (a blog post, an article) is saved instead, rendered to a PDF."
        : `As url: an arXiv id or link, an OpenReview link, or the PDF's link where the paper is published — this reader fetches only from ${SOURCES_IN_WORDS}.`,
      "For a paper its publisher will not hand to this reader, or one that is anywhere else, the user downloads the PDF and it is added as a file.",
      "A paper already in the library is not added again. Only for a paper the user asked to have added or agreed to; it cannot be undone from here.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "The path of a PDF on the machine the assistant runs on. The answer is then a command to run: it sends the file, and what it prints is this tool's answer." },
        url: { type: "string", description: anySource ? "Instead of file: the paper's PDF link, its arXiv or OpenReview link, an arXiv id like 2401.12345 — or, with as: \"page\", a web page's link." : "Instead of file: an arXiv id like 2401.12345, an arXiv or OpenReview link, or the PDF's link at the paper's publisher." },
        collection: { type: "string", description: "The collection to file it under, by name or path (\"Security › MPI\"); list_collections has them. Left out: the library itself." },
        ...(anySource ? { as: { type: "string", enum: ["paper", "page"], description: "paper (default): the address must give a PDF. page: save the web page itself, rendered to a PDF." } } : {}),
        allow_duplicate: { type: "boolean", description: "Add it even though a paper of the same title seems to be in the library already." },
      },
      additionalProperties: false,
    },
    async run(args) {
      const asPage = text(args.as) === "page";
      const input = text(args.url);
      const file = text(args.file);
      if (file && input) throw new Refusal("Give the PDF as a file or as an address, not both.");
      if (!file && !input) throw new Refusal("Give the PDF: a file's path (file), or the paper's arXiv id or link (url).");

      if (file) {
        // The file is on the assistant's machine, not here: it sends it. A
        // collection that is not there is said now, before anything is sent.
        const place = await placeFor(deps, text(args.collection));
        const query = new URLSearchParams({ name: file.split(/[\\/]/).pop() || "paper.pdf", ...(place.filed ? { collection: place.filed } : {}), ...(args.allow_duplicate === true ? { allow_duplicate: "1" } : {}) });
        return [
          "This reader cannot open a file on your machine: send it, and it is added as it arrives. Run:",
          "",
          `curl -sS --data-binary @${shellPath(file)} -H 'Content-Type: application/pdf' '${uploadTo || "<this connector's address>/file"}?${query}'`,
          "",
          "What that prints is this tool's answer: the paper added and its id, or why it was not.",
        ].join("\n");
      }

      let address: { url: URL; also: string[]; fileName?: string };
      if (asPage) {
        try {
          address = { url: new URL(input), also: [] };
        } catch {
          throw new Refusal(`"${input.slice(0, 120)}" is not a web page's address.`);
        }
      } else {
        address = paperAddress(input);
      }
      if (!anySource) {
        if (asPage) throw new Refusal(`Web pages are not saved through the connector on this reader: it fetches only from where papers are published (${SOURCES_IN_WORDS}). The user can save the page from the Reader itself; the host's owner can also allow it: PAPER_READER_CONNECTOR_ADD=any.`);
        if (!isPaperSource(address.url)) throw new Refusal(`${address.url.hostname} is not one of the places this reader fetches papers from on an assistant's word: ${SOURCES_IN_WORDS}. Give the paper's address at one of them, if it has one. ${elsewhere}`);
      }

      // Where it goes, settled before anything is fetched
      const place = await placeFor(deps, text(args.collection));

      for (const known of new Set([address.url.toString(), ...address.also])) {
        const there = (await deps.findByUrl(known))[0];
        if (there) return `Already in the library: “${there.title}” (paper id ${there.key}). Nothing was added.`;
      }

      if (asPage) {
        const page = await deps.renderPage(address.url);
        if (!page) throw new Refusal("That page could not be rendered: the site blocked access or timed out.");
        return addDocument(deps, { bytes: page.bytes, name: page.title, place, sourceUrl: page.finalUrl || address.url.toString(), asPage });
      }
      const got = await deps.download(address.url);
      // A publisher that hands its PDFs to nothing but a browser answers with a refusal, or with a page
      if (!got.ok) throw new Refusal(`${address.url.hostname} answered ${got.status} for that address; nothing was added. ${asFile}`);
      if (!deps.isPdf(got.bytes)) throw new Refusal(`${address.url} is not a PDF but a web page. Give the address of the PDF itself${anySource ? ' — or, to save the web page as it is, call again with as: "page"' : ""}. ${asFile}`);
      const name = address.fileName || got.fileName || decodeURIComponent(address.url.pathname.split("/").filter(Boolean).pop() || "paper");
      return addDocument(deps, { bytes: got.bytes, name, place, sourceUrl: address.url.toString(), allowDuplicate: args.allow_duplicate === true });
    },
  };

  // Filing changes what is in the user's library, so it is theirs to say yes
  // to, each time. The app the assistant runs in asks them before a tool
  // marked as this one is; and here the first call does nothing but say what
  // would be done, with a code the second call must bring back — so the
  // assistant has been told to ask before it is able to do it.
  const filing = deps.filing;
  const fileUnder: McpTool = {
    name: "file_paper",
    title: "File a paper under a collection",
    writes: true,
    changes: true,
    description: [
      "Put a paper that is already in the user's Zotero library into a collection, or move it out of one collection into another (from) — how a reading queue is kept there: To read, Reading, Done.",
      "This changes the user's library, so it takes their yes, each time, and two calls with a message of theirs in between. Called without confirm it changes nothing: it answers with what it would do — which paper and which collections their words were taken to mean — and a code. Show the user that and end your turn. Their having asked for the move is not this yes: they have not yet seen what it came to. Only when their next message agrees, call again with the same paper, to and from, and the code as confirm.",
      "The other collections the paper is in are left as they are, and nothing is removed from the library. A collection is made in Zotero or in the Reader, not here.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        paper: { type: "string", description: "The paper id, or the paper's title or a distinct part of it." },
        to: { type: "string", description: "The collection to put it in, by name or path (\"Reading\", \"Security › MPI\"); list_collections has them." },
        from: { type: "string", description: "The collection to take it out of, for a move. Left out: it is only put into the other." },
        confirm: { type: "string", description: "The code the first call answered with, once the user has agreed to that change." },
      },
      required: ["paper", "to"],
      additionalProperties: false,
    },
    async run(args) {
      if (!filing) throw new Refusal("Papers cannot be filed from here on this reader.");
      const paper = findPaper((await deps.papers()).papers, text(args.paper));
      const key = paper.zoteroKey;
      if (!key) throw new Refusal(`“${paper.title}” is not in Zotero — it was opened in the Reader only — so it is in no collection and cannot be put in one.`);
      if (!text(args.to)) throw new Refusal("Say which collection to put it in (to).");
      const collections = await filing.collections();
      if (!collections) throw new Refusal("Zotero is not answering on the host. Nothing was changed.");
      const to = collectionNamed(collections, text(args.to));
      const from = text(args.from) ? collectionNamed(collections, text(args.from)) : undefined;
      const [into, outOf] = [to.path.join(" › "), from?.path.join(" › ")];
      if (from?.id === to.id) throw new Refusal(`${into} is both where it would leave and where it would go. Nothing was changed.`);
      const memberships = await filing.memberships(key);
      if (!memberships) throw new Refusal(`Zotero has no “${paper.title}” to file, or is not answering on the host. Nothing was changed.`);
      const named = `“${paper.title}” (paper id ${paper.id})`;
      if (from && !memberships.includes(from.id)) {
        const inNow = collections.filter((c) => memberships.includes(c.id)).map((c) => c.path.join(" › "));
        throw new Refusal(`${named} is not in ${outOf}; it is in ${inNow.length ? inNow.join(", ") : "no collection"}. Nothing was changed. To put it into ${into} all the same, leave from out.`);
      }
      if (!from && memberships.includes(to.id)) return `${named} is in ${into} already. Nothing was changed.`;

      const change = from ? `move ${named} out of ${outOf} and into ${into}` : `put ${named} into ${into}`;
      const code = filing.code([key, from?.id ?? "", to.id].join("|"));
      const given = text(args.confirm);
      if (given !== code) {
        return [
          given ? "That is not the code for this change: a code stands for one paper and one move, and a new one is given when the reader has restarted. Nothing has been changed." : "Nothing has been changed yet.",
          `This would ${change}, in the user's Zotero library. The other collections it is in stay as they are.`,
          `Show the user exactly that, ask whether to do it, and end your turn: do not call file_paper again before they answer. That they asked for this move does not count — they have not seen which paper and which collections it came to. When their next message says yes, call file_paper again with the same paper, to${from ? " and from" : ""}, and confirm: "${code}".`,
        ].join("\n");
      }

      const outcome = await filing.move({ key, from: from?.id, to: to.id });
      if (!outcome.ok) throw new Refusal(`${outcome.error} Nothing was changed.`);
      return [
        `Done: ${named} is ${from ? `now in ${into} and no longer in ${outOf}` : `now in ${into} as well`}.`,
        "The change was made at zotero.org: Zotero shows it on each of the user's devices after its next sync, and list_papers here follows a moment later.",
      ].join("\n");
    },
  };

  return [listCollections, addPaper, ...(filing ? [fileUnder] : [])];
}
