// One pass over the notebook: every paper whose card is behind what was left
// on it gets its card written again, and then the profile, when a card it is
// written from has changed. What the pass reads, and the model it asks, are
// handed in, so the pass itself can be run against a folder of made-up papers.
// Server-only.
import path from "node:path";
import {
  cardFile,
  cardPrompt,
  hasTraces,
  isBehind,
  paperSources,
  parseCard,
  parseProfile,
  profilePrompt,
  profileSources,
  type CardRecord,
  type PaperMaterial,
  type ProfileCard,
  type RunSummary,
  type WorkspaceTalk,
} from "@/lib/knowledge";
import type { KnowledgeStore } from "@/lib/knowledge-store";

export type DigestDeps = {
  store: KnowledgeStore;
  // Where the papers' own folders are, as the model is told
  sessionsRoot: string;
  /** Every paper with a folder, and whether Zotero answered for its notes. */
  gather: () => Promise<{ materials: PaperMaterial[]; zoteroAnswered: boolean }>;
  /** What the reader wrote in each workspace's chat. */
  talks: () => Promise<WorkspaceTalk[]>;
  /** The model, asked once: its whole answer. Rejects when it cannot answer. */
  ask: (prompt: string, opts: { signal?: AbortSignal }) => Promise<string>;
  /** Whether a paper's text or record is there for the model to open. */
  exists: (file: string) => Promise<boolean>;
  now: () => number;
  model: string;
  // How many cards are written at once
  atOnce?: number;
};

export type DigestOptions = {
  by: RunSummary["by"];
  // Every card again, whether or not it is behind
  force?: boolean;
  // These papers only; the profile is still brought up to date
  only?: string[];
  signal?: AbortSignal;
};

export type Progress =
  | { phase: "gathering" }
  | { phase: "cards"; done: number; total: number; current: string[] }
  | { phase: "profile" };

const brief = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 300);

/** The language most of the reading is asked in, by questions. */
function commonLanguage(records: CardRecord[]): string {
  const weight = new Map<string, number>();
  for (const r of records) weight.set(r.language, (weight.get(r.language) ?? 0) + Math.max(1, r.asks));
  return [...weight].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "English";
}

export async function runDigest(deps: DigestDeps, opts: DigestOptions, report: (progress: Progress) => void = () => {}): Promise<RunSummary> {
  const { store } = deps;
  const index = await store.readIndex();
  const summary: RunSummary = { startedAt: deps.now(), written: 0, current: 0, failed: 0, profile: "none", by: opts.by };
  // Written before anything else: a pass that dies half way has still begun,
  // and is not begun again until it is next due
  index.lastRun = summary;
  await store.writeIndex(index);
  const stopped = () => !!opts.signal?.aborted;

  try {
    report({ phase: "gathering" });
    const { materials, zoteroAnswered } = await deps.gather();
    const withTraces = materials.filter(hasTraces);

    // A paper that is gone, or has nothing left on it any more, loses its
    // card — but only on a pass that saw the library, and saw all of it
    if (!opts.only && materials.length) {
      const still = new Set(withTraces.map((m) => m.id));
      for (const id of Object.keys(index.papers)) {
        if (still.has(id)) continue;
        delete index.papers[id];
        await store.removeCard(id);
      }
      for (const id of Object.keys(index.failed ?? {})) if (!still.has(id)) delete index.failed![id];
    }

    const jobs: { material: PaperMaterial; sources: ReturnType<typeof paperSources> }[] = [];
    for (const material of withTraces) {
      if (opts.only && !opts.only.includes(material.id)) continue;
      const sources = paperSources(material);
      const record = index.papers[material.id];
      const kept = record ? await store.readCard(material.id) : null;
      if (!opts.force && kept && !isBehind(record, sources, zoteroAnswered)) {
        summary.current += 1;
        continue;
      }
      jobs.push({ material, sources });
    }

    // The index is one file, written by whichever card finishes: one at a time
    let writing: Promise<unknown> = Promise.resolve();
    const saveIndex = () => (writing = writing.then(() => store.writeIndex(index)).catch(() => {}));

    let done = 0;
    const current = new Set<string>();
    const tell = () => report({ phase: "cards", done, total: jobs.length, current: [...current] });
    const writeCard = async ({ material, sources }: (typeof jobs)[number]) => {
      const { id, meta } = material;
      current.add(meta.title);
      tell();
      try {
        const sourcesPath = await store.writeRunFile(`${id}.sources.md`, sources.text);
        const paperPath = path.join(deps.sessionsRoot, id, "paper.md");
        const threadPath = path.join(deps.sessionsRoot, id, "thread.jsonl");
        const answer = await deps.ask(
          cardPrompt({
            id,
            title: meta.title,
            language: sources.language,
            sourcesPath,
            paperPath: (await deps.exists(paperPath)) ? paperPath : undefined,
            threadPath: (await deps.exists(threadPath)) ? threadPath : undefined,
          }),
          { signal: opts.signal }
        );
        const card = parseCard(answer);
        if (!card) throw new Error("What came back was not a card.");
        const record: CardRecord = {
          title: meta.title,
          ...(material.zoteroKey ? { zoteroKey: material.zoteroKey } : {}),
          session: sources.session,
          zotero: sources.zotero,
          digestedAt: deps.now(),
          model: deps.model,
          asks: sources.asks,
          firstAskedAt: sources.firstAskedAt,
          lastAskedAt: sources.lastAskedAt,
          language: sources.language,
          turns: sources.turns,
        };
        await store.writeCard(id, cardFile(id, record, card));
        index.papers[id] = record;
        if (index.failed) delete index.failed[id];
        summary.written += 1;
      } catch (error) {
        // Stopped by hand is not a card that failed
        if (!stopped()) {
          summary.failed += 1;
          index.failed = { ...(index.failed ?? {}), [id]: { title: meta.title, at: deps.now(), error: brief(error) } };
        }
      } finally {
        done += 1;
        current.delete(meta.title);
        tell();
        await saveIndex();
      }
    };

    tell();
    const queue = [...jobs];
    const workers = Array.from({ length: Math.max(1, Math.min(deps.atOnce ?? 2, queue.length)) }, async () => {
      for (;;) {
        const job = stopped() ? undefined : queue.shift();
        if (!job) return;
        await writeCard(job);
      }
    });
    await Promise.all(workers);
    await writing;

    if (stopped()) {
      summary.stopped = true;
    } else {
      // The profile, from every card there now is
      const cards: ProfileCard[] = [];
      for (const [id, record] of Object.entries(index.papers)) {
        const card = await store.readCard(id);
        if (card) cards.push({ id, title: record.title, card, asks: record.asks, firstAskedAt: record.firstAskedAt, lastAskedAt: record.lastAskedAt });
      }
      if (cards.length) {
        const sources = profileSources(cards, await deps.talks().catch(() => []), deps.now());
        const kept = await store.readProfile();
        if (!opts.force && kept && index.profile?.fingerprint === sources.fingerprint) {
          summary.profile = "current";
        } else {
          report({ phase: "profile" });
          try {
            const sourcesPath = await store.writeRunFile("profile.sources.md", sources.text);
            const answer = await deps.ask(
              profilePrompt({ language: commonLanguage(Object.values(index.papers)), sourcesPath, cardsDir: store.papersDir, sessionsRoot: deps.sessionsRoot }),
              { signal: opts.signal }
            );
            const profile = parseProfile(answer);
            if (!profile) throw new Error("What came back was not a profile.");
            const writtenAt = deps.now();
            await store.writeProfile(`---\nwritten: ${new Date(writtenAt).toISOString()}\npapers: ${cards.length}\n---\n\n${profile.trim()}\n`);
            index.profile = { fingerprint: sources.fingerprint, writtenAt, model: deps.model };
            delete index.profileError;
            summary.profile = "written";
          } catch (error) {
            if (stopped()) summary.stopped = true;
            else {
              summary.profile = "failed";
              index.profileError = brief(error);
            }
          }
        }
      }
    }
  } finally {
    summary.finishedAt = deps.now();
    index.lastRun = summary;
    await store.writeIndex(index).catch(() => {});
    await store.clearRun();
  }
  return summary;
}
