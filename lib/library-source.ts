// Where the library's tools read this reader's own library from — the
// papers' folders, Zotero, and the notebook (lib/library-tools.ts) — and what
// adding a paper to it is done with (lib/library-actions.ts). Server-only.
import path from "node:path";
import { fetchViaChromePdf } from "@/lib/fetch-page";
import { createKnowledgeStore, KNOWLEDGE_DIR } from "@/lib/knowledge-store";
import { addPdfFile, isPaperSource, libraryActions, type ActionDeps } from "@/lib/library-actions";
import { libraryTools, LIBRARY_INSTRUCTIONS, type LibraryDeps, type LibraryPaper } from "@/lib/library-tools";
import type { McpServer, McpTool } from "@/lib/mcp";
import { PAPER_TEXT_CHARS } from "@/lib/pdf-text";
import { looksLikePdf, pdfTextFromBytes } from "@/lib/pdf-text-server";
import { assertPublicUrl, fetchPublic, readCapped } from "@/lib/public-url";
import { forgetSearchCache, libraryDocs, readZotero, sessionIds, type ZoteroLibrary } from "@/lib/search-index";
import { readWholeThread } from "@/lib/session-recovery";
import { hasPaperText, readPaperText, readWithdrawn, SESSIONS_ROOT, withoutWithdrawn, writePaperText } from "@/lib/session-store";
import { findInZoteroByUrl, findSavedInZotero, recognisedItem, savePdfToZotero, zoteroTargets } from "@/lib/zotero-save";

// Zotero is asked five things for one reading of it; an assistant calls
// several tools in a row, and they share one
const ZOTERO_TTL_MS = 15_000;
let zoteroRead: { at: number; library: Promise<ZoteroLibrary | null> } | null = null;
function zotero(): Promise<ZoteroLibrary | null> {
  if (!zoteroRead || Date.now() - zoteroRead.at > ZOTERO_TTL_MS) zoteroRead = { at: Date.now(), library: readZotero() };
  return zoteroRead.library;
}

async function papers(): Promise<{ papers: LibraryPaper[]; zoteroAnswered: boolean }> {
  const [docs, ids, library] = await Promise.all([libraryDocs([]), sessionIds(), zotero()]);
  const opened = new Set(ids);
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
      opened: opened.has(paperId),
    });
  }
  return { papers: found, zoteroAnswered: !!library };
}

const deps: LibraryDeps = {
  papers,
  docs: () => libraryDocs([]),
  knowledge: createKnowledgeStore(path.join(SESSIONS_ROOT, KNOWLEDGE_DIR)),
  paperText: (id) => readPaperText(id),
  thread: async (id) => withoutWithdrawn(await readWholeThread(id), await readWithdrawn(id)),
};

// What an assistant may add, by PAPER_READER_CONNECTOR_ADD: left unset, papers
// from where papers are published; "any", whatever public address it names,
// web pages too; "off", nothing — its tools then only read
const adding = process.env.PAPER_READER_CONNECTOR_ADD?.trim().toLowerCase() ?? "";
const mayAdd = adding !== "off";
const anySource = adding === "any";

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
