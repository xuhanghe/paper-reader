// The notebook kept from everything read: one card per paper — what the paper
// is, and what its reader did with it — and one profile of the reader across
// all of them. An agent asked about the library reads these first, and goes
// to a paper's text or a conversation's record only for the evidence.
//
// The cards are written by a model from what is already kept (a paper's
// thread, its Concepts, its highlights and notes) and are never the record
// themselves: every one can be thrown away and written again from the same
// sources. This file holds the parts of that with no model and no disk in
// them — what a card is written from, how to tell that a card is behind its
// sources, what is asked of the model, and what is accepted back.
import { createHash } from "node:crypto";
import { askedText } from "@/lib/session-recovery";
import type { ThreadEntry } from "@/lib/session-store";
import type { ConceptEntry, Highlight, MindmapNode } from "@/types/session";

// Raised when the cards' form or what they are written from changes, so
// every card is written again
export const CARD_VERSION = 1;
export const PROFILE_VERSION = 1;

export type PaperMeta = { title: string; authors?: string; year?: string; abstract?: string; collections?: string[] };
export type PaperNote = { text: string; comment?: string; page?: number };

/** Everything a paper's card is written from. */
export type PaperMaterial = {
  id: string;
  // Its item in Zotero, when it came from the library: what opens it again
  zoteroKey?: string;
  meta: PaperMeta;
  mindmap?: { title?: string; label?: string; children?: MindmapNode[] } | null;
  // The record of the conversations, deleted turns already left out
  thread: ThreadEntry[];
  concepts: ConceptEntry[];
  highlights: Highlight[];
  // Zotero's own notes and annotations on the paper that no highlight mirrors
  notes: PaperNote[];
};

/** Where a turn was asked, so a card's [turn N] can be opened. */
export type TurnPlace = { annotationId?: string; page?: number };

export type PaperSources = {
  text: string;
  asks: number;
  firstAskedAt?: number;
  lastAskedAt?: number;
  language: string;
  turns: Record<number, TurnPlace>;
  // What the reader left, apart from what Zotero holds: see isBehind
  session: string;
  zotero: string;
};

const CJK = /[぀-ヿ㐀-䶿一-鿿豈-﫿]/;
const HANGUL = /[가-힯]/;
const KANA = /[぀-ヿ]/;

/** The language the reader asks in, by what most of their questions are written in. */
export function readerLanguage(questions: string[]): string {
  let cjk = 0;
  let kana = 0;
  let hangul = 0;
  let counted = 0;
  for (const q of questions) {
    if (!q.trim()) continue;
    counted += 1;
    if (KANA.test(q)) kana += 1;
    else if (HANGUL.test(q)) hangul += 1;
    else if (CJK.test(q)) cjk += 1;
  }
  if (!counted) return "English";
  if (kana * 2 > counted) return "Japanese";
  if (hangul * 2 > counted) return "Korean";
  if ((cjk + kana) * 2 > counted) return "Chinese";
  return "English";
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 24);
const day = (ts: number) => (Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString().slice(0, 10) : "");
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);
// A block kept as written, without runs of blank lines, cut at a paragraph when it can be
function clipBlock(text: string, n: number): { text: string; whole: boolean } {
  const tidy = text.replace(/\r/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (tidy.length <= n) return { text: tidy, whole: true };
  const cut = tidy.slice(0, n);
  const at = cut.lastIndexOf("\n\n");
  return { text: `${(at > n * 0.6 ? cut.slice(0, at) : cut).trimEnd()} …`, whole: false };
}

const QUESTION_CHARS = 2600;
const ANSWER_CHARS = 1100;
const NOTE_CHARS = 700;

const mapOutline = (node: MindmapNode, depth: number, out: string[]) => {
  if (depth > 2 || !node?.label) return;
  out.push(`${"  ".repeat(depth)}- ${flat(node.label)}${node.note ? `: ${clip(flat(node.note), 220)}` : ""}${node.page ? ` [p. ${node.page}]` : ""}`);
  for (const child of node.children ?? []) mapOutline(child, depth + 1, out);
};

const turnOf = (text: string) => Number(/^\[turn (\d+)\]/.exec(text)?.[1]) || undefined;
const pageOf = (text: string) => {
  const found = /\(page (\d+)\)|I am (?:at|looking at) page (\d+)|This conversation is about page (\d+)/.exec(text);
  return found ? Number(found[1] ?? found[2] ?? found[3]) : undefined;
};

/**
 * What a paper's card is written from, as one document the model reads, and
 * the two marks that say whether a card written from it is still current.
 */
export function paperSources(material: PaperMaterial): PaperSources {
  const { id, meta, thread, concepts, highlights, notes } = material;
  const lines: string[] = [];
  lines.push(`# What I left on “${meta.title}”`, "", `paper id: ${id}`);
  const byline = [meta.authors, meta.year].filter(Boolean).join(" · ");
  if (byline) lines.push(byline);
  if (meta.collections?.length) lines.push(`in my collections: ${meta.collections.join(", ")}`);
  if (meta.abstract?.trim()) lines.push("", "## Abstract (the library's record)", "", clip(flat(meta.abstract), 2400));

  const outline: string[] = [];
  for (const child of material.mindmap?.children ?? []) mapOutline(child, 0, outline);
  if (outline.length) lines.push("", "## The paper's structure (its mind map, made by a model)", "", ...outline);

  // The conversations, each as a unit, in the order they were begun
  const conversations = new Map<string, ThreadEntry[]>();
  for (const entry of thread) {
    const key = entry.annotationId || "general";
    conversations.set(key, [...(conversations.get(key) ?? []), entry]);
  }
  const labelOf = new Map(concepts.map((c) => [c.annotationId, c.label]));
  const turns: Record<number, TurnPlace> = {};
  const questions: string[] = [];
  let asks = 0;
  let firstAskedAt: number | undefined;
  let lastAskedAt: number | undefined;
  let counted = 0;
  if (conversations.size) lines.push("", "## My questions, with what I was answered", "", "My questions are whole. Each answer is its opening only; all of it is in thread.jsonl.");
  let n = 0;
  for (const [key, entries] of conversations) {
    n += 1;
    const label = labelOf.get(key);
    lines.push("", `### Conversation ${n}${label ? ` — “${clip(flat(label), 90)}”` : ""}`);
    for (const entry of entries) {
      if (entry.role === "user") {
        counted += 1;
        asks += 1;
        const turn = turnOf(entry.text) ?? counted;
        const page = pageOf(entry.text);
        if (Number.isFinite(entry.ts) && entry.ts > 0) {
          firstAskedAt = Math.min(firstAskedAt ?? entry.ts, entry.ts);
          lastAskedAt = Math.max(lastAskedAt ?? entry.ts, entry.ts);
        }
        turns[turn] = { ...(entry.annotationId ? { annotationId: entry.annotationId } : {}), ...(page ? { page } : {}) };
        const asked = askedText(entry.text).replace(/^\[turn \d+\]\s*/, "");
        questions.push(asked.split("My question:").pop() ?? asked);
        const attached = entry.hasImage || entry.imageFile || entry.imageFiles?.length ? " · with a figure I captured" : "";
        lines.push("", `[turn ${turn}] ${[day(entry.ts), page ? `page ${page}` : "", entry.kind === "followup" ? "a follow-up" : ""].filter(Boolean).join(" · ")}${attached}`, `I asked: ${clipBlock(asked, QUESTION_CHARS).text}`);
      } else {
        const answer = clipBlock(entry.text, ANSWER_CHARS);
        lines.push(`I was answered${answer.whole ? "" : ` (the first ${answer.text.length} of ${entry.text.length} characters)`}: ${answer.text}`);
      }
    }
  }

  const kept = concepts.filter((c) => c.takeaways?.some((t) => t.trim()));
  if (kept.length) {
    lines.push("", "## What each conversation established (the Concepts tab)", "", "Written by a model from the conversation, except those marked ✎, which I wrote or changed myself.");
    for (const c of kept) lines.push(`- ${c.edited ? "✎ " : ""}“${clip(flat(c.label || ""), 90)}”: ${c.takeaways!.map((t) => flat(t)).filter(Boolean).join("; ")}`);
  }

  const marked = highlights.filter((h) => h.text?.trim() || h.note?.trim());
  if (marked.length || notes.length) {
    lines.push("", "## My highlights and notes", "");
    for (const h of marked) lines.push(`- ${h.pageNumber ? `[p. ${h.pageNumber}] ` : ""}“${clip(flat(h.text || ""), NOTE_CHARS)}”${h.note?.trim() ? ` — my note: ${clip(flat(h.note), NOTE_CHARS)}` : ""}`);
    for (const note of notes) lines.push(`- ${note.page ? `[p. ${note.page}] ` : ""}${note.text.trim() ? `“${clip(flat(note.text), NOTE_CHARS)}”` : ""}${note.comment?.trim() ? ` — my note: ${clip(flat(note.comment), NOTE_CHARS)}` : ""}`);
  }

  return {
    text: lines.join("\n") + "\n",
    asks,
    firstAskedAt,
    lastAskedAt,
    language: readerLanguage(questions),
    turns,
    session: hash(JSON.stringify([
      CARD_VERSION,
      thread.map((e) => [e.role, e.text]),
      concepts.map((c) => [c.annotationId, c.label, c.takeaways ?? [], !!c.edited]),
      marked.map((h) => [h.text, h.note ?? "", h.pageNumber ?? 0]),
    ])),
    // Sorted: Zotero hands its notes over in an order that moves as it syncs
    zotero: hash(JSON.stringify(notes.map((x) => JSON.stringify([x.page ?? 0, x.text, x.comment ?? ""])).sort())),
  };
}

/** One question of the reader's with what it was answered, under the number a card cites it by. */
export type Exchange = { turn: number; ts: number; page?: number; followup: boolean; figure: boolean; question: string; answers: string[] };
export type Conversation = { key: string; exchanges: Exchange[] };

/**
 * A paper's record as its conversations, each question whole and numbered
 * exactly as paperSources numbers it — so the [turn N] a card cites is the
 * turn found here.
 */
export function conversationsOf(thread: ThreadEntry[]): Conversation[] {
  const grouped = new Map<string, ThreadEntry[]>();
  for (const entry of thread) {
    const key = entry.annotationId || "general";
    grouped.set(key, [...(grouped.get(key) ?? []), entry]);
  }
  const conversations: Conversation[] = [];
  let counted = 0;
  for (const [key, entries] of grouped) {
    const exchanges: Exchange[] = [];
    for (const entry of entries) {
      if (entry.role === "user") {
        counted += 1;
        exchanges.push({
          turn: turnOf(entry.text) ?? counted,
          ts: entry.ts,
          page: pageOf(entry.text),
          followup: entry.kind === "followup",
          figure: !!(entry.hasImage || entry.imageFile || entry.imageFiles?.length),
          question: askedText(entry.text).replace(/^\[turn \d+\]\s*/, ""),
          answers: [],
        });
      } else if (exchanges.length) {
        exchanges[exchanges.length - 1].answers.push(entry.text);
      }
    }
    if (exchanges.length) conversations.push({ key, exchanges });
  }
  return conversations;
}

/** Whether a paper has anything of its reader's on it: a card is written only for one that has. */
export function hasTraces(material: PaperMaterial): boolean {
  return (
    material.thread.some((e) => e.role === "user") ||
    material.highlights.some((h) => h.text?.trim() || h.note?.trim()) ||
    material.notes.length > 0
  );
}

export type CardRecord = {
  title: string;
  zoteroKey?: string;
  session: string;
  zotero: string;
  digestedAt: number;
  model: string;
  asks: number;
  firstAskedAt?: number;
  lastAskedAt?: number;
  language: string;
  turns: Record<number, TurnPlace>;
};

/**
 * Whether a card is behind what it was written from. With Zotero not
 * answering, its notes are unknown rather than gone, so they are not counted
 * against a card that has them.
 */
export function isBehind(record: Pick<CardRecord, "session" | "zotero"> | undefined, sources: Pick<PaperSources, "session" | "zotero">, zoteroAnswered: boolean): boolean {
  if (!record) return true;
  if (record.session !== sources.session) return true;
  return zoteroAnswered && record.zotero !== sources.zotero;
}

// ── What is asked of the model ──

export const CARD_SECTIONS = ["The paper", "What I dug into", "What I came to understand", "Where I was stuck", "My reactions", "Open", "Connections"] as const;

const WHO_SAID_WHAT = `Who said what matters more than anything else here:
- My questions, my notes, and anything marked ✎ are my own words. They are the evidence of what I care about, what I already knew and what I did not.
- An answer is what a model told me. It may be wrong, and I may not have taken it in. Something counts as understood by me only when I showed it: I restated it, built on it in a later question, agreed with it, or it is in the takeaways of the Concepts tab. Otherwise it was only explained to me.
- What the paper claims comes from the paper's own text, not from an answer about it.
Never state a guess about me as a fact. What the record does not show is left out.`;

export function cardPrompt(opts: { id: string; title: string; language: string; sourcesPath: string; paperPath?: string; threadPath?: string }): string {
  const further = [
    opts.paperPath && `- ${opts.paperPath} — the paper's full text, with [page N] markers`,
    opts.threadPath && `- ${opts.threadPath} — every answer in full, one JSON object per line ({role, text, annotationId}); my questions start with [turn N]`,
  ].filter(Boolean);
  return `You keep my research notebook. Write the card for one paper I have read: what the paper is and, the part nobody else can write, what I did with it — what I dug into, what I came to understand, where I was stuck, what I doubted, what is still open.

The paper: “${opts.title}” (paper id ${opts.id})

Everything I left on it is collected in one file. Read all of it before you write: ${opts.sourcesPath}
${further.length ? `When you need more than it holds:\n${further.join("\n")}\n` : ""}
${WHO_SAID_WHAT}

Write in ${opts.language}, the language I ask in; technical terms, names and quoted words stay as the paper has them. Markdown, with exactly these sections in this order, each under a "## " heading with exactly this English name:

# ${opts.title}

## The paper
Three to six sentences: the problem, what it proposes, how it shows it, what came out. From the paper itself, with pages as [p. N].

## What I dug into
One bullet for each thing I spent questions on — a concept, a mechanism, a figure, a claim. Related questions are one bullet; the most asked about comes first. Say what I wanted to know, and why it mattered to me when the record shows why. Each bullet ends with its turns, like [turn 3, 4, 9].

## What I came to understand
What I can be said to have taken away, a line each, each ending with its turns. Only by the rule above.

## Where I was stuck
What I asked more than once, said I did not follow, or restated wrongly and was corrected on — and whether it was settled in the end. With turns. Write "(nothing in the record)" when there is none.

## My reactions
Where I questioned the paper, set it against something else, or had an idea of my own. Quote my words briefly, with the turn. Write "(nothing in the record)" when there is none.

## Open
What I left unanswered or unfinished, and what I would have to read or check to close it. Only what the record supports; "(nothing in the record)" otherwise.

## Connections
Other papers, systems or ideas I brought in from outside this paper, and the ones it leans on that I asked about. A line each.

Be specific and brief: a card is read in two minutes, and a bullet is one or two sentences. Your whole answer is the card, beginning with the "# " line: nothing before it, nothing after it.`;
}

const unfenced = (text: string) => {
  const fence = /^```[a-z]*\n([\s\S]*?)\n```\s*$/.exec(text.trim());
  return fence ? fence[1] : text;
};

// The document in a model's answer: from its "# " line on, with a wrapping
// code fence and anything said before it dropped
function documentIn(answer: string, sections: readonly string[], atLeast: number): string | null {
  const text = unfenced(answer.replace(/\r/g, ""));
  const start = text.search(/^# \S/m);
  if (start < 0) return null;
  const body = text.slice(start).replace(/\n```\s*$/, "").trim();
  const present = sections.filter((name) => new RegExp(`^## ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`, "mi").test(body));
  return present.length >= atLeast ? body : null;
}

/** The card in a model's answer, or null when what came back is not one. */
export function parseCard(answer: string): string | null {
  return documentIn(answer, CARD_SECTIONS, 5);
}

/** A card as it is kept: what it is of and when it was written, then the card. */
export function cardFile(id: string, record: CardRecord, card: string): string {
  const head = [
    "---",
    `paper: ${id}`,
    `title: ${JSON.stringify(record.title)}`,
    `written: ${new Date(record.digestedAt).toISOString()}`,
    `questions: ${record.asks}`,
    ...(record.lastAskedAt ? [`last_asked: ${day(record.lastAskedAt)}`] : []),
    "---",
  ];
  return `${head.join("\n")}\n\n${card.trim()}\n`;
}

/** A kept file without its heading block. */
export function withoutHead(file: string): string {
  return file.replace(/^---\n[\s\S]*?\n---\n+/, "");
}

// ── The profile ──

export const PROFILE_SECTIONS = ["What I work on", "What I am after now", "What I know, and what is shaky", "My open questions", "Threads between papers", "How I read"] as const;

export type WorkspaceTalk = { name: string; messages: { at?: number; text: string }[] };
export type ProfileCard = { id: string; title: string; card: string; asks: number; firstAskedAt?: number; lastAskedAt?: number };

const TALK_CHARS = 1200;
const TALK_MESSAGES = 120;

/** What the profile is written from: the cards, newest reading first, then what was said in the workspaces. */
export function profileSources(cards: ProfileCard[], talks: WorkspaceTalk[], today: number): { text: string; fingerprint: string } {
  const ordered = [...cards].sort((a, b) => (b.lastAskedAt ?? 0) - (a.lastAskedAt ?? 0));
  const lines: string[] = ["# What my profile is written from", "", `today: ${day(today)}`, "", "## When I read what", ""];
  for (const c of ordered) {
    const span = c.firstAskedAt && c.lastAskedAt ? (day(c.firstAskedAt) === day(c.lastAskedAt) ? day(c.lastAskedAt) : `${day(c.firstAskedAt)} to ${day(c.lastAskedAt)}`) : "no questions, notes only";
    lines.push(`- “${clip(flat(c.title), 110)}” (paper id ${c.id}) — ${c.asks} question${c.asks === 1 ? "" : "s"}, ${span}`);
  }
  lines.push("", "## The cards, the most recently read first");
  for (const c of ordered) lines.push("", `<card paper="${c.id}">`, withoutHead(c.card).trim(), "</card>");
  const said = talks.map((t) => ({ ...t, messages: t.messages.filter((m) => m.text.trim()).slice(-TALK_MESSAGES) })).filter((t) => t.messages.length);
  if (said.length) {
    lines.push("", "## What I wrote to the agent in my workspaces", "", "My own messages only, oldest first: where I think aloud about my own work.");
    for (const t of said) {
      lines.push("", `### Workspace “${clip(flat(t.name), 80)}”`);
      for (const m of t.messages) lines.push(`- ${m.at ? `${day(m.at)}: ` : ""}${clip(flat(m.text), TALK_CHARS)}`);
    }
  }
  const text = lines.join("\n") + "\n";
  // The day is left out of the mark: a profile is not behind because a night passed
  return { text, fingerprint: hash(JSON.stringify([PROFILE_VERSION, ordered.map((c) => [c.id, withoutHead(c.card)]), said])) };
}

export function profilePrompt(opts: { language: string; sourcesPath: string; cardsDir: string; sessionsRoot: string }): string {
  return `You keep my research notebook. From the cards of the papers I have read and from what I wrote in my workspaces, write my profile: the page an assistant reads first, to know whom it is helping think and where they are.

All of the material is in one file. Read all of it before you write: ${opts.sourcesPath}
Behind it, when a card is not enough: ${opts.sessionsRoot}/<paper id>/thread.jsonl holds every question I asked about a paper and its answers (one JSON object per line; my questions start with [turn N]), and ${opts.sessionsRoot}/<paper id>/paper.md the paper's text.

${WHO_SAID_WHAT}
Two more rules for a profile:
- When matters. What I asked in the last few weeks says more about where I am now than what I asked months ago; the file gives the dates.
- Do not make much of little. One question about something is not an interest in it, and reading a paper is not working on its topic. When the record does not show what my own project is, say so in a line rather than invent one.

Write in ${opts.language}; technical terms and names stay as they are. Name a paper by a short form of its title, linked to its card: [short title](card:<paper id>). Markdown, with exactly these sections in this order, each under a "## " heading with exactly this English name:

# Research profile

## What I work on
The areas my reading falls into, each with the papers that show it, the most read first. Then, in a line or two, what my own work seems to be, if the record shows it.

## What I am after now
The questions and directions of the most recent weeks, and any plans or ideas of my own from the workspaces. Dated where the record dates them.

## What I know, and what is shaky
A map of my background as my questions show it: what I handle with ease, what I learned recently from these papers, and what I was still stuck on. Concrete terms, not adjectives.

## My open questions
Across all the papers, merged where two papers left the same thing open; each with the paper it came from.

## Threads between papers
Where two or more papers I read meet: the same mechanism, the same problem, one answering what another left open — as my own questions show it, or plainly from the cards.

## How I read
How I ask (what I ask first, how I check my understanding), and which kind of explanation moved me forward and which did not: what an assistant should do to be understood by me.

Be specific and brief; the whole profile is one page. Your whole answer is the profile, beginning with the "# " line: nothing before it, nothing after it.`;
}

/** The profile in a model's answer, or null when what came back is not one. */
export function parseProfile(answer: string): string | null {
  return documentIn(answer, PROFILE_SECTIONS, 4);
}

// ── What is kept beside the cards ──

export type RunSummary = { startedAt: number; finishedAt?: number; written: number; current: number; failed: number; profile: "written" | "current" | "failed" | "none"; by: "schedule" | "hand"; stopped?: boolean };

export type KnowledgeIndex = {
  version: 1;
  // The cards there are, each with what it was written from
  papers: Record<string, CardRecord>;
  // The papers whose card could not be written last time; the card from
  // before, when there is one, is kept and tried again on the next pass
  failed?: Record<string, { title: string; at: number; error: string }>;
  profile?: { fingerprint: string; writtenAt: number; model: string };
  profileError?: string;
  lastRun?: RunSummary;
};

export const emptyIndex = (): KnowledgeIndex => ({ version: 1, papers: {} });

export function parseIndex(text: string): KnowledgeIndex {
  try {
    const value = JSON.parse(text) as KnowledgeIndex;
    if (value && value.version === 1 && value.papers && typeof value.papers === "object") return value;
  } catch {
    // unreadable: the cards are written again
  }
  return emptyIndex();
}

// ── When the nightly pass runs ──

/** "03:30" as minutes into the day; null for "off" or anything else. */
export function parseTimeOfDay(value: string | undefined): number | null {
  const found = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(value ?? "");
  if (!found) return null;
  const hours = Number(found[1]);
  const minutes = Number(found[2]);
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/**
 * The time of day the notebook is brought up to date by itself, as minutes
 * into the day; null when it is not. A hosted reader does it at 03:30 unless
 * told otherwise; one on the reader's own machine only when a time is set.
 */
export function scheduledTime(env: Record<string, string | undefined>): number | null {
  const set = env.PAPER_READER_KNOWLEDGE_AT?.trim();
  if (set) return parseTimeOfDay(set);
  return env.PAPER_READER_ALLOWED_LOGINS?.trim() ? parseTimeOfDay("03:30") : null;
}

/** The most recent moment the pass was due, at or before `now`, in local time. */
export function lastDue(now: Date, minutes: number): Date {
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), Math.floor(minutes / 60), minutes % 60, 0, 0);
  if (due.getTime() > now.getTime()) due.setDate(due.getDate() - 1);
  return due;
}

/** Whether the pass is owed: the last time it was due, it has not been begun since. */
export function isDue(now: Date, minutes: number, lastStartedAt: number | undefined): boolean {
  return (lastStartedAt ?? 0) < lastDue(now, minutes).getTime();
}

/** The next moment the pass is due after `now`. */
export function nextDue(now: Date, minutes: number): Date {
  const due = lastDue(now, minutes);
  due.setDate(due.getDate() + 1);
  return due;
}
