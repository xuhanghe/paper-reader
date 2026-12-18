// Where the library's tools read this reader's own library from — the
// papers' folders, Zotero, and the notebook (lib/library-tools.ts) — and what
// adding a paper to it is done with (lib/library-actions.ts). Server-only.
import { createHmac, randomBytes } from "node:crypto";
import path from "node:path";
import { fetchViaChromePdf } from "@/lib/fetch-page";
import { createKnowledgeStore, KNOWLEDGE_DIR } from "@/lib/knowledge-store";
import { addPdfFile, isPaperSource, libraryActions, type ActionDeps } from "@/lib/library-actions";
import { libraryTools, LIBRARY_INSTRUCTIONS, type LibraryDeps, type LibraryPaper, type PaperText } from "@/lib/library-tools";
import type { McpServer, McpTool } from "@/lib/mcp";
import { PAPER_TEXT_CHARS } from "@/lib/pdf-text";
import { looksLikePdf, pdfOutlineFromBytes, pdfTextFromBytes } from "@/lib/pdf-text-server";
import { assertPublicUrl, fetchPublic, readCapped } from "@/lib/public-url";
import { READING_POSITIONS_KEY, readingPlaces } from "@/lib/reading-position";
import { forgetSearchCache, libraryDocs, readZotero, type ZoteroLibrary } from "@/lib/search-index";
import { readWholeThread } from "@/lib/session-recovery";
import { hasPaperText, listSessions, readPaperText, readWithdrawn, SESSIONS_ROOT, withoutWithdrawn, writePaperText } from "@/lib/session-store";
import { readKeptUiState } from "@/lib/ui-state-store";
import { allCollections, collectionTrails, membershipsOf, moveToCollection } from "@/lib/zotero-collections";
import { zoteroPdf } from "@/lib/zotero-file";
import { findInZoteroByUrl, findSavedInZotero, recognisedItem, savePdfToZotero, zoteroTargets } from "@/lib/zotero-save";
import { webApiKey } from "@/lib/zotero-server";

// Zotero is asked five things for one reading of it; an assistant calls
// several tools in a row, and they share one
const ZOTERO_TTL_MS = 15_000;
let zoteroRead: { at: number; library: Promise<ZoteroLibrary | null> } | null = null;
function zotero(): Promise<ZoteroLibrary | null> {
  if (!zoteroRead || Date.now() - zoteroRead.at > ZOTERO_TTL_MS) zoteroRead = { at: Date.now(), library: readZotero() };
  return zoteroRead.library;
}

async function papers(): Promise<{ papers: LibraryPaper[]; zoteroAnswered: boolean }> {
  // Opened in the Reader: a folder with what the Reader saves in it. One
  // holding a paper's text alone was made here, for a paper nobody has opened
  const [docs, sessions, library] = await Promise.all([libraryDocs([]), listSessions(), zotero()]);
  const opened = new Set(sessions.map((s) => s.id));
  const found: LibraryPaper[] = [];
  for (const doc of docs) {
    if (doc.locator.kind !== "paper") continue;
    const { paperId, title, zoteroKey } = doc.locator;
    const record = zoteroKey ? library?.items.get(zoteroKey) : undefined;
    found.push({
      id: paperId,
      zoteroKey,
      title,
      authors: record?.authors || undefined,
      year: record?.year || undefined,
      collections: record?.collections,
      abstract: record?.abstract || undefined,
      venue: record?.venue || undefined,
      addedAt: record?.addedAt,
      opened: opened.has(paperId),
    });
  }
  return { papers: found, zoteroAnswered: !!library };
}

// A paper nobody has opened has its text read here, from its PDF in Zotero:
// the text the viewer would have kept, kept where the viewer keeps it — so
// the Reader finds it there when the paper is opened, and nothing else of the
// Reader's takes the paper for one that was read. One reading of a paper at a
// time; a paper that gave nothing is not tried again for a while.
const RETRY_AFTER_MS = 60 * 60_000;
const beingRead = new Map<string, Promise<PaperText>>();
const gaveNothing = new Map<string, { at: number; why: string }>();

async function readFromPdf(paper: LibraryPaper & { zoteroKey: string }): Promise<PaperText> {
  const nothing = (why: string): PaperText => {
    gaveNothing.set(paper.id, { at: Date.now(), why });
    return { text: null, why };
  };
  let bytes: Uint8Array | null;
  try {
    bytes = await zoteroPdf(paper.zoteroKey);
  } catch {
    // Zotero may answer the next time: not remembered
    return { text: null, why: "Zotero is not answering on the host" };
  }
  if (!bytes) return nothing("it has no PDF in Zotero");
  let read: { text: string };
  try {
    read = await pdfTextFromBytes(bytes, PAPER_TEXT_CHARS);
  } catch (err) {
    console.error(`[connector] reading the text of ${paper.id} failed:`, err);
    return nothing("its PDF could not be read");
  }
  if (!read.text) return nothing("its PDF is a scan, with no text in it");
  if (!(await hasPaperText(paper.id))) await writePaperText(paper.id, paper.title, read.text);
  const kept = await readPaperText(paper.id);
  return kept === null ? { text: null, why: "its text could not be kept on the host" } : { text: kept };
}

async function paperText(paper: LibraryPaper, only?: "kept"): Promise<PaperText> {
  const kept = await readPaperText(paper.id);
  if (kept !== null) return { text: kept };
  const { zoteroKey } = paper;
  if (!zoteroKey) return { text: null, why: "it is not in Zotero, and the text of such a paper is kept when it is opened in the Reader" };
  const before = gaveNothing.get(paper.id);
  if (before && Date.now() - before.at < RETRY_AFTER_MS) return { text: null, why: before.why };
  if (only === "kept") return { text: null, why: "its PDF has not been read yet" };
  let run = beingRead.get(paper.id);
  if (!run) {
    run = readFromPdf({ ...paper, zoteroKey }).finally(() => beingRead.delete(paper.id));
    beingRead.set(paper.id, run);
  }
  return run;
}

const deps: LibraryDeps = {
  papers,
  docs: () => libraryDocs([]),
  knowledge: createKnowledgeStore(path.join(SESSIONS_ROOT, KNOWLEDGE_DIR)),
  paperText,
  outline: async (paper) => {
    const bytes = paper.zoteroKey ? await zoteroPdf(paper.zoteroKey) : null;
    return bytes ? pdfOutlineFromBytes(bytes) : null;
  },
  places: async () => readingPlaces((await readKeptUiState())(READING_POSITIONS_KEY)),
  thread: async (id) => withoutWithdrawn(await readWholeThread(id), await readWithdrawn(id)),
};

// What an assistant may add, by PAPER_READER_CONNECTOR_ADD: left unset, papers
// from where papers are published; "any", whatever public address it names,
// web pages too; "off", nothing — its tools then only read
const adding = process.env.PAPER_READER_CONNECTOR_ADD?.trim().toLowerCase() ?? "";
const mayAdd = adding !== "off";
const anySource = adding === "any";

// The code a change is agreed to by is made with something only this process
// holds (kept on the process: a module may be loaded more than once)
const filingSecret = ((globalThis as { __paperReaderFilingSecret?: Buffer }).__paperReaderFilingSecret ??= randomBytes(16));

// Adding a paper, with the Reader's own steps: the fetch any public address
// gets, the page rendering of "open a URL", the save of "save to Zotero", the
// text the viewer keeps
const actions: ActionDeps = {
  download: async (url) => {
    const res = await fetchPublic(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; PaperReader)", Accept: "application/pdf,*/*;q=0.8" }, timeoutMs: 45000, within: anySource ? undefined : isPaperSource });
    const named = /filename\*?=(?:UTF-8''|")?([^";]+)/i.exec(res.headers.get("content-disposition") ?? "")?.[1];
    return { ok: res.ok, status: res.status, bytes: res.ok ? await readCapped(res, MAX_PAPER_BYTES) : new Uint8Array(), fileName: named ? decodeURIComponent(named) : undefined };
  },
  renderPage: async (url) => {
    await assertPublicUrl(url);
    const page = (await fetchViaChromePdf(url)) ?? (await fetchViaChromePdf(url));
    if (!page) return null;
    // Where the browser ended up is what was drawn: a page that led it home is not kept
    await assertPublicUrl(new URL(page.finalUrl || url));
    return { bytes: new Uint8Array(Buffer.from(page.pdfBase64, "base64")), title: page.title, finalUrl: page.finalUrl };
  },
  targets: zoteroTargets,
  findByUrl: findInZoteroByUrl,
  findSaved: findSavedInZotero,
  save: savePdfToZotero,
  recognised: (sessionID) => recognisedItem(sessionID, 20000),
  // A PDF that cannot be read is still added; why it could not is for the host's log
  pdfText: (bytes) => pdfTextFromBytes(bytes, PAPER_TEXT_CHARS).catch((err) => {
    console.error("[connector] reading the PDF's text failed:", err);
    return { text: "", pages: 0 };
  }),
  isPdf: looksLikePdf,
  keepText: async (id, title, text) => {
    if (await hasPaperText(id)) return false;
    await writePaperText(id, title, text);
    return true;
  },
  papers,
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  // A paper is filed through zotero.org, with the key the Reader's own moves
  // use; a host without one offers no filing
  ...(webApiKey()
    ? {
        filing: {
          collections: async () => {
            const { collections, answered } = await allCollections();
            return answered ? collectionTrails(collections) : null;
          },
          memberships: async (key) => {
            const found = await membershipsOf(key);
            return found.ok ? found.keys : null;
          },
          move: moveToCollection,
          code: (change) => createHmac("sha256", filingSecret).update(change).digest("hex").slice(0, 6),
        },
      }
    : {}),
};


// What has just been written is there for the next tool that reads: the few
// seconds the library is remembered for end with it
async function seenAtOnce<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } finally {
    zoteroRead = null;
    forgetSearchCache();
  }
}

// The tools that read keep what they have worked out between requests
const reading = libraryTools(deps);

/**
 * This reader's library, as an assistant connects to it. `origin`: the
 * address the assistant reached the reader at, which is where it sends a
 * file of its own to (app/api/mcp/file).
 */
export function libraryServer(origin: string): McpServer {
  const acting = libraryActions(actions, { anySource, uploadTo: `${origin}/api/mcp/file` })
    .filter((tool) => mayAdd || !tool.writes)
    .map((tool): McpTool => (tool.writes ? { ...tool, run: (args) => seenAtOnce(() => tool.run(args)) } : tool));
  return { name: "paper-reader", title: "Paper Reader library", version: "1.0.0", instructions: LIBRARY_INSTRUCTIONS, tools: [...reading, ...acting] };
}

/** A PDF the assistant sent from its own machine, added to the library; null where adding is off. */
export function addLibraryFile(file: { bytes: Uint8Array; name?: string; collection?: string; allowDuplicate?: boolean }): Promise<string> | null {
  return mayAdd ? seenAtOnce(() => addPdfFile(actions, file)) : null;
}

/** The most a paper's PDF may weigh, fetched or sent. */
export const MAX_PAPER_BYTES = 100 * 1024 * 1024;
