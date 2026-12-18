// The notebook's pass over this reader's own library: what it reads (the
// papers' folders, Zotero, the workspaces' chats as the browsers keep them on
// the host), the model it asks (the claude CLI, reading files and nothing
// else), the one pass at a time this server runs, and the time of night it
// runs one by itself. The pass is lib/knowledge-digest. Server-only.
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { isDue, nextDue, scheduledTime, type KnowledgeIndex, type PaperMaterial, type PaperNote, type RunSummary, type WorkspaceTalk } from "@/lib/knowledge";
import { runDigest, type Progress } from "@/lib/knowledge-digest";
import { createKnowledgeStore, KNOWLEDGE_DIR } from "@/lib/knowledge-store";
import { parseJsonLine, readLines } from "@/lib/ndjson";
import { claudeStream } from "@/lib/providers";
import { readZotero } from "@/lib/search-index";
import { readWholeThread } from "@/lib/session-recovery";
import { readMindmapFile, readState, readWithdrawn, SESSIONS_ROOT, withoutWithdrawn } from "@/lib/session-store";
import { UI_STATE_DIR } from "@/lib/ui-state-store";
import type { ConceptEntry, Highlight, MindmapNode } from "@/types/session";

export const knowledgeStore = () => createKnowledgeStore(path.join(SESSIONS_ROOT, KNOWLEDGE_DIR));

// A card is the one place a model's reading of the reader is kept and read
// back for months, so it is written by the most careful model to hand
const MODEL = process.env.PAPER_READER_KNOWLEDGE_MODEL?.trim() || "claude:opus";
const EFFORT = "medium";
const TOOLS = "Read,Grep,Glob";
const TIME_LIMIT_MS = 12 * 60_000;

const titleOfName = (name: string) => name.replace(/\.pdf$/i, "").trim();

/** Every paper with a folder of its own, with all that was left on it. */
export async function gatherLibrary(): Promise<{ materials: PaperMaterial[]; zoteroAnswered: boolean }> {
  const zotero = await readZotero();
  let ids: string[] = [];
  try {
    ids = (await readdir(SESSIONS_ROOT, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith(".")).map((e) => e.name);
  } catch {
    ids = [];
  }
  const materials: PaperMaterial[] = [];
  for (const id of ids) {
    // Only a folder that holds a saved paper: reading one that does not
    // would go looking for a file from before folders, and move it
    if (!(await stat(path.join(SESSIONS_ROOT, id, "state.json")).catch(() => null))) continue;
    const state = await readState(id);
    if (!state) continue;
    const zoteroKey = typeof state.zoteroKey === "string" && state.zoteroKey ? state.zoteroKey : undefined;
    const record = zoteroKey ? zotero?.items.get(zoteroKey) : undefined;
    const highlights = Array.isArray(state.highlights) ? (state.highlights as Highlight[]) : [];
    const mirrored = new Set(highlights.map((h) => h.zoteroKey).filter(Boolean));
    const notes: PaperNote[] = [];
    if (zotero && zoteroKey) {
      for (const a of zotero.annotations) if (a.paper === zoteroKey && !mirrored.has(a.key)) notes.push({ text: a.text, comment: a.comment, page: a.page });
      for (const n of zotero.notes) if (n.parent === zoteroKey && n.text.trim()) notes.push({ text: "", comment: n.text.slice(0, 4000) });
    }
    materials.push({
      id,
      zoteroKey,
      meta: {
        title: record?.title || titleOfName(String(state.pdfName ?? id)),
        authors: record?.authors,
        year: record?.year,
        abstract: record?.abstract,
        collections: record?.collections,
      },
      mindmap: ((await readMindmapFile(id)) ?? state.mindmap ?? null) as { children?: MindmapNode[] } | null,
      thread: withoutWithdrawn(await readWholeThread(id), await readWithdrawn(id)),
      concepts: Array.isArray(state.concepts) ? (state.concepts as ConceptEntry[]) : [],
      highlights,
      notes,
    });
  }
  return { materials, zoteroAnswered: !!zotero };
}

/**
 * What the reader wrote in each workspace's chat. The chats are kept by the
 * browser; the copy every browser keeps level on the host is read here, as a
 * file, and never written.
 */
export async function readTalks(): Promise<WorkspaceTalk[]> {
  try {
    const store = JSON.parse(await readFile(path.join(SESSIONS_ROOT, UI_STATE_DIR, "ui-state.json"), "utf8")) as { keys?: Record<string, { value?: string }> };
    const value = (key: string): unknown => {
      try {
        return JSON.parse(store.keys?.[key]?.value ?? "null");
      } catch {
        return null;
      }
    };
    const workspaces = value("paper-reader:research-workspaces:v1");
    if (!Array.isArray(workspaces)) return [];
    return workspaces.flatMap((w: { id?: unknown; name?: unknown }) => {
      if (typeof w?.id !== "string") return [];
      const chat = value(`paper-reader:workspace-chat:${w.id}`) as { messages?: { role?: unknown; content?: unknown }[] } | null;
      const messages = (Array.isArray(chat?.messages) ? chat!.messages : [])
        .filter((m) => m?.role === "user" && typeof m.content === "string" && m.content.trim())
        .map((m) => ({ text: m.content as string }));
      return messages.length ? [{ name: typeof w.name === "string" ? w.name : w.id, messages }] : [];
    });
  } catch {
    return [];
  }
}

/** The model, asked once, with the library's files to read and nothing to write with. */
export async function askNotebookModel(prompt: string, opts: { signal?: AbortSignal } = {}): Promise<string> {
  const timeout = AbortSignal.timeout(TIME_LIMIT_MS);
  const stream = claudeStream(prompt, {
    model: MODEL,
    effort: EFFORT,
    cwd: SESSIONS_ROOT,
    // Read-only, preapproved: the run cannot ask, and must not write
    permissionArgs: ["--allowedTools", TOOLS],
    extraArgs: ["--tools", TOOLS, "--no-session-persistence"],
    mcp: false,
    signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
  });
  let answer = "";
  let failure = "";
  await readLines(stream as ReadableStream<Uint8Array>, (line) => {
    const event = parseJsonLine(line) as Record<string, unknown> | undefined;
    if (event?.type !== "result") return;
    if (typeof event.result === "string") answer = event.result;
    if (event.is_error) failure = answer || "The model stopped with an error.";
  });
  if (opts.signal?.aborted) throw new Error("Stopped.");
  if (timeout.aborted) throw new Error("The model took too long.");
  if (failure) throw new Error(failure);
  if (!answer.trim()) throw new Error("The model gave no answer. Is the claude CLI signed in on this machine?");
  return answer;
}

// ── One pass at a time ──

type Running = { startedAt: number; by: RunSummary["by"]; progress: Progress; controller: AbortController };
type Shared = { running: Running | null; timer: ReturnType<typeof setInterval> | null };

// Kept on the process, not the module: the routes and the server's own
// startup are bundled apart, and must see the same pass
const shared: Shared = ((globalThis as { __paperReaderKnowledge?: Shared }).__paperReaderKnowledge ??= { running: null, timer: null });

/** Begins a pass unless one is running; answers whether it began one. */
export function startDigest(opts: { by: RunSummary["by"]; force?: boolean; only?: string[] }): boolean {
  if (shared.running) return false;
  const controller = new AbortController();
  const running: Running = { startedAt: Date.now(), by: opts.by, progress: { phase: "gathering" }, controller };
  shared.running = running;
  const exists = (file: string) => stat(file).then(() => true, () => false);
  void runDigest(
    { store: knowledgeStore(), sessionsRoot: SESSIONS_ROOT, gather: gatherLibrary, talks: readTalks, ask: askNotebookModel, exists, now: Date.now, model: MODEL },
    { ...opts, signal: controller.signal },
    (progress) => { running.progress = progress; }
  )
    .then((summary) => console.log(`[knowledge] pass ended: ${summary.written} written, ${summary.current} current, ${summary.failed} failed, profile ${summary.profile}${summary.stopped ? ", stopped" : ""}`))
    .catch((error) => console.error("[knowledge] pass failed", error))
    .finally(() => {
      if (shared.running === running) shared.running = null;
    });
  return true;
}

export function stopDigest(): boolean {
  if (!shared.running) return false;
  shared.running.controller.abort();
  return true;
}

export type KnowledgeOverview = {
  running: { startedAt: number; by: RunSummary["by"]; progress: Progress } | null;
  // When the next pass begins by itself; absent when none is scheduled
  nextAt?: number;
  lastRun?: RunSummary;
  profile?: { writtenAt: number };
  profileError?: string;
  papers: { id: string; title: string; writtenAt: number; asks: number; lastAskedAt?: number }[];
  failed: { id: string; title: string; error: string }[];
};

export function overviewOf(index: KnowledgeIndex, now = new Date()): KnowledgeOverview {
  const at = scheduledTime(process.env);
  return {
    running: shared.running ? { startedAt: shared.running.startedAt, by: shared.running.by, progress: shared.running.progress } : null,
    ...(at === null ? {} : { nextAt: nextDue(now, at).getTime() }),
    lastRun: index.lastRun,
    profile: index.profile ? { writtenAt: index.profile.writtenAt } : undefined,
    profileError: index.profileError,
    papers: Object.entries(index.papers)
      .map(([id, r]) => ({ id, title: r.title, writtenAt: r.digestedAt, asks: r.asks, lastAskedAt: r.lastAskedAt }))
      .sort((a, b) => (b.lastAskedAt ?? 0) - (a.lastAskedAt ?? 0)),
    failed: Object.entries(index.failed ?? {}).map(([id, f]) => ({ id, title: f.title, error: f.error })),
  };
}

// ── By itself, at night ──

const CHECK_EVERY_MS = 10 * 60_000;
const FIRST_CHECK_MS = 90_000;

/**
 * Called once when the server starts. Where a time is set (a hosted reader
 * has one unless told otherwise), the pass begins whenever that time of day
 * has come round and no pass has begun since — at the next look when the
 * machine was asleep or the server down at the time itself.
 */
export function startKnowledgeSchedule(): void {
  const at = scheduledTime(process.env);
  if (at === null || shared.timer) return;
  const look = async () => {
    try {
      if (shared.running) return;
      const index = await knowledgeStore().readIndex();
      if (isDue(new Date(), at, index.lastRun?.startedAt)) startDigest({ by: "schedule" });
    } catch (error) {
      console.error("[knowledge] could not look at the schedule", error);
    }
  };
  shared.timer = setInterval(look, CHECK_EVERY_MS);
  shared.timer.unref?.();
  setTimeout(look, FIRST_CHECK_MS).unref?.();
  console.log(`[knowledge] the notebook is brought up to date daily at ${String(Math.floor(at / 60)).padStart(2, "0")}:${String(at % 60).padStart(2, "0")}`);
}
