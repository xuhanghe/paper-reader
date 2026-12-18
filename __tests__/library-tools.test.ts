import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CARD_SECTIONS, cardFile, conversationsOf, emptyIndex, paperSources, type CardRecord, type KnowledgeIndex } from "../lib/knowledge.js";
import { cardParts, findPaper, libraryTools, type LibraryDeps, type LibraryPaper, type PaperText } from "../lib/library-tools.js";
import type { OutlineEntry } from "../lib/pdf-text.js";
import type { SearchDoc } from "../lib/search-index.js";
import type { ThreadEntry } from "../lib/session-store.js";

// The library as an assistant outside the Reader reads it, against a made-up
// one: three papers, one of them worked on.

const DAY = Date.UTC(2026, 2, 3, 12);

const LARCH: LibraryPaper = { id: "LARCH001", zoteroKey: "LARCH001", title: "LARCH: Cheaper Checkpoints for Long-Running Distributed Training", authors: "Ortega, Novak", year: "2026", collections: ["Security"], abstract: "We write checkpoints on idle disks.", opened: true };
const FINCH: LibraryPaper = { id: "FINCH002", zoteroKey: "FINCH002", title: "FINCH: Encrypted Allreduce over Lossy Links", authors: "Baptiste, Rao", year: "2023", collections: ["Security", "MPI"], abstract: "Allreduce on ciphertexts.", opened: true };
const UNREAD: LibraryPaper = { id: "ZZUNREAD", zoteroKey: "ZZUNREAD", title: "Encrypted MPI on a Budget", authors: "Imani", year: "2025", collections: ["MPI"], abstract: "A study of encrypted MPI on small clusters, never opened.", opened: false };
const LOCAL: LibraryPaper = { id: "sorting-notes-博客-pdf", title: "Sorting notes 小结", opened: true };

const THREAD: ThreadEntry[] = [
  { ts: DAY, role: "user", kind: "question", annotationId: "crc", text: '[turn 13] About this passage (page 7):\n\n"CRC validation is deferred to the restart"\n\nMy question: 校验值不是应该写入时就算好吗？\n\nAnswer in Chinese, matching my question — not the language of the passage.\n\nI am at page 7 of the paper. Stand on what comes before this point.' },
  { ts: DAY + 1000, role: "assistant", annotationId: "crc", turn: 13, text: `校验值仍然在写入时计算，推迟的是比对。${"细节。".repeat(40)}最后一句。` },
  { ts: DAY + 86_400_000, role: "user", kind: "followup", annotationId: "crc", text: "[turn 16] 那中途坏了一块怎么办，训练已经用坏掉的数据往下跑了\n\nI am at page 7 of the paper. Stand on what comes before this point." },
  { ts: DAY + 86_401_000, role: "assistant", annotationId: "crc", turn: 16, text: "是的：deferred CRC 保证 correctness，但不保证 progress。" },
  { ts: DAY + 2 * 86_400_000, role: "user", kind: "question", annotationId: "planner", text: "[turn 32] passes 到底是什么意思？" },
  { ts: DAY + 2 * 86_400_000 + 1000, role: "assistant", annotationId: "planner", turn: 32, text: "It counts full passes for Tree and partial passes for Ring." },
];

const PAPER_TEXT = ["# LARCH", "", "[page 1]", "Burst buffers absorb only a part of each checkpoint.", "", "[page 2]", "Checkpointing takes a third of training time.", "", "[page 7]", "CRC validation is deferred to the restart. The staging buffer is 1 GB.", "", "[page 8]", "The LARCH-planner extends the scheduler's cost model."].join("\n");
const FINCH_TEXT = ["# FINCH", "", "[page 1]", "Allreduce over ciphertexts. The restart is never mentioned here but CRC is, and validation too."].join("\n");

const CARD_BODY = [
  `# ${LARCH.title}`,
  "",
  "## The paper",
  "LARCH writes checkpoints on idle disks [p. 4].",
  "",
  "## What I dug into",
  "- **Deferred CRC validation**: why the comparison can wait [turn 13, 16].",
  "",
  "## What I came to understand",
  "- Deferred CRC keeps correctness but not progress [turn 16].",
  "",
  "## Where I was stuck",
  "- `passes`：Tree 为什么只算一次，还没弄明白 [turn 32].",
  "",
  "## My reactions",
  "(nothing in the record)",
  "",
  "## Open",
  "- 偶尔的坏块算不算故障。",
  "",
  "## Connections",
  "- 调度器和它的代价模型。",
].join("\n");

const RECORD: CardRecord = { title: LARCH.title, zoteroKey: LARCH.zoteroKey, session: "s", zotero: "z", digestedAt: DAY + 5 * 86_400_000, model: "claude:opus", asks: 3, firstAskedAt: DAY, lastAskedAt: DAY + 2 * 86_400_000, language: "Chinese", turns: { 13: { annotationId: "crc", page: 7 }, 16: { annotationId: "crc" }, 32: { annotationId: "planner" } } };

const place = { paperId: LARCH.id, title: LARCH.title, zoteroKey: LARCH.zoteroKey };
const DOCS: SearchDoc[] = [
  { id: `paper:${LARCH.id}`, kind: "paper", title: LARCH.title, where: LARCH.title, text: "Ortega, Novak · 2026\ncollections: Security\nWe write checkpoints on idle disks.", locator: { kind: "paper", ...place } },
  { id: `paper:${FINCH.id}`, kind: "paper", title: FINCH.title, where: FINCH.title, text: "Baptiste, Rao · 2023\nAllreduce on ciphertexts.", locator: { kind: "paper", paperId: FINCH.id, title: FINCH.title, zoteroKey: FINCH.zoteroKey } },
  {
    id: `conv:${LARCH.id}:crc`,
    kind: "conversation",
    title: "Deferred CRC validation",
    where: LARCH.title,
    text: "Q [turn 13]: 校验值不是应该写入时就算好吗？\nA: 校验值仍然在写入时计算，推迟的是比对。\nQ [turn 16]: 那中途坏了一块怎么办，训练已经用坏掉的数据往下跑了\nA: deferred CRC 保证 correctness，但不保证 progress。",
    turns: [{ turn: 13, question: "校验值不是应该写入时就算好吗？" }, { turn: 16, question: "那中途坏了一块怎么办" }],
    messages: [
      { index: 0, role: "user", turn: 13, text: "校验值不是应该写入时就算好吗？" },
      { index: 1, role: "assistant", turn: 13, text: "校验值仍然在写入时计算，推迟的是比对。" },
      { index: 2, role: "user", turn: 16, text: "那中途坏了一块怎么办，训练已经用坏掉的数据往下跑了" },
      { index: 3, role: "assistant", turn: 16, text: "是的：deferred CRC 保证 correctness，但不保证 progress。" },
    ],
    locator: { kind: "conversation", ...place, annotationId: "crc", page: 7 },
  },
  { id: `concept:${LARCH.id}:crc`, kind: "concept", title: "Deferred CRC validation", where: LARCH.title, text: "Validation waits for the restart; a corrupted block forces a second read.", locator: { kind: "concept", ...place, annotationId: "crc" } },
  { id: `note:${LARCH.id}:h1`, kind: "note", title: "should this be a setting", where: LARCH.title, text: "should this be a setting\nThe staging buffer is 1 GB", locator: { kind: "note", ...place, noteId: "h1", page: 7, text: "The staging buffer is 1 GB" } },
];

type Made = Partial<{ index: KnowledgeIndex; profile: string | null; zoteroAnswered: boolean; papers: LibraryPaper[]; texts: Record<string, PaperText>; outlines: Record<string, OutlineEntry[]>; places: Map<string, { page?: number; at: number }>; docs: SearchDoc[]; now: () => number }>;
function library(over: Made = {}) {
  // Which papers' text was asked for, and whether only what is kept
  const asked: [string, string][] = [];
  const index: KnowledgeIndex = over.index ?? { ...emptyIndex(), papers: { [LARCH.id]: RECORD }, profile: { fingerprint: "f", writtenAt: DAY + 6 * 86_400_000, model: "claude:opus" } };
  const profile = over.profile === undefined ? `---\nwritten: 2026-03-09\n---\n\n# Research profile\n\n## What I work on\n- 检查点：[LARCH](card:${LARCH.id})（3 问）` : over.profile;
  const deps: LibraryDeps = {
    papers: async () => ({ papers: over.papers ?? [LARCH, FINCH, UNREAD, LOCAL], zoteroAnswered: over.zoteroAnswered ?? true }),
    docs: async () => over.docs ?? DOCS,
    knowledge: {
      readIndex: async () => index,
      readCard: async (id) => (id === LARCH.id ? cardFile(LARCH.id, RECORD, CARD_BODY) : null),
      readProfile: async () => profile,
    },
    paperText: async (paper, only) => {
      asked.push([paper.id, only ?? "read"]);
      if (over.texts?.[paper.id]) return over.texts[paper.id];
      if (paper.id === LARCH.id) return { text: PAPER_TEXT };
      if (paper.id === FINCH.id) return { text: FINCH_TEXT };
      return { text: null, why: paper.zoteroKey ? "it has no PDF in Zotero" : "it is not in Zotero, and the text of such a paper is kept when it is opened in the Reader" };
    },
    outline: async (paper) => over.outlines?.[paper.id] ?? null,
    places: async () => over.places ?? new Map(),
    thread: async (id) => (id === LARCH.id ? THREAD : []),
    now: over.now ?? (() => DAY + 10 * 86_400_000),
  };
  const tools = libraryTools(deps);
  return Object.assign((name: string, args: Record<string, unknown> = {}) => tools.find((t) => t.name === name)!.run(args), { asked });
}

describe("naming a paper", () => {
  const papers = [LARCH, FINCH, UNREAD, LOCAL];
  test("by its id in any case, as a profile's link gives it, or by its item in Zotero", () => {
    assert.equal(findPaper(papers, "larch001"), LARCH);
    assert.equal(findPaper(papers, "card:FINCH002"), FINCH);
    assert.equal(findPaper([{ ...LOCAL, zoteroKey: "ABC12345" }], "abc12345").id, LOCAL.id);
    assert.equal(findPaper(papers, "sorting-notes-博客-pdf"), LOCAL);
  });

  test("by its title, or a part of it no other paper shares", () => {
    assert.equal(findPaper(papers, "FINCH: Encrypted Allreduce over Lossy Links"), FINCH);
    assert.equal(findPaper(papers, "“long-running distributed”"), LARCH);
    assert.equal(findPaper(papers, "sorting"), LOCAL);
  });

  test("by the name its title opens with, though other titles hold the word", () => {
    const others: LibraryPaper[] = [
      { id: "AAAA1111", title: "Forestry Notes on Larch", opened: true },
      { id: "BBBB2222", title: "Old-Larch Growth Rings", opened: true },
      { id: "CCCC3333", title: "Counting larch needles", opened: false },
    ];
    assert.equal(findPaper([...others, LARCH], "LARCH"), LARCH);
    assert.equal(findPaper([...others, LARCH], "larch"), LARCH);
    // No title opens with it: those that write it the same way
    assert.equal(findPaper(others, "larch").id, "CCCC3333");
    assert.throws(() => findPaper(others, "Larch"), /could be any of 2 papers/);
  });

  test("of copies of one paper in the library, the one that was opened", () => {
    const copies: LibraryPaper[] = [
      { id: "COPY0001", title: "Juniper: A Paper Kept Thrice", opened: false },
      { id: "COPY0002", title: "Juniper: A Paper Kept Thrice", opened: true },
      { id: "COPY0003", title: "Juniper: A Paper Kept Thrice", opened: false },
    ];
    assert.equal(findPaper(copies, "juniper").id, "COPY0002");
    assert.throws(() => findPaper(copies.map((p) => ({ ...p, opened: true })), "juniper"), /could be any of 3 papers/);
    assert.throws(() => findPaper(copies.map((p) => ({ ...p, opened: false })), "juniper"), /paper id COPY0001\) — never opened in the Reader/);
  });

  test("a part two papers share is not guessed at: both are named, by id", () => {
    assert.throws(() => findPaper(papers, "encrypted"), (error: Error) => /could be any of 2 papers/.test(error.message) && error.message.includes("paper id FINCH002") && error.message.includes("paper id ZZUNREAD"));
  });

  test("a paper that is not there is said not to be", () => {
    assert.throws(() => findPaper(papers, "Attention is all you need"), /There is no paper "Attention is all you need"/);
    assert.throws(() => findPaper(papers, "  "), /Say which paper/);
  });
});

describe("the tools an assistant is given", () => {
  test("are eight, each with a name the protocol takes and a schema of its own", () => {
    const tools = libraryTools({} as LibraryDeps);
    assert.deepEqual(tools.map((t) => t.name), ["get_profile", "list_papers", "get_paper", "search_library", "search_paper_text", "read_paper", "read_conversation", "activity"]);
    for (const tool of tools) {
      assert.match(tool.name, /^[a-z_]{1,64}$/);
      assert.equal(tool.inputSchema.type, "object");
      assert.ok(tool.description.length > 60, tool.name);
    }
  });
});

describe("get_profile", () => {
  test("is the profile as written, without the file's head, and says a model wrote it and when", async () => {
    const out = await library()("get_profile");
    assert.match(out, /^\(Written 2026-03-09 by a model from 1 card; a summary, not the record\.\)/);
    assert.match(out, /# Research profile/);
    assert.ok(out.includes(`[LARCH](card:${LARCH.id})`));
    assert.ok(!out.includes("---"));
  });

  test("left as it was by a later pass, it says when it was last looked at: its date is of the last change", async () => {
    const index: KnowledgeIndex = { ...emptyIndex(), papers: { [LARCH.id]: RECORD }, profile: { fingerprint: "f", writtenAt: DAY + 6 * 86_400_000, model: "claude:opus" } };
    const lookedAt = (run: Partial<NonNullable<KnowledgeIndex["lastRun"]>>) => library({ index: { ...index, lastRun: { startedAt: DAY + 10 * 86_400_000, written: 0, current: 1, failed: 0, profile: "current", by: "schedule", ...run } } })("get_profile");
    assert.match(await lookedAt({}), /^\(Written 2026-03-09 by a model from 1 card; looked at again 2026-03-13 and left to stand, nothing new having been left on the papers since; a summary, not the record\.\)/);
    // The pass that wrote it, or one the same day, adds nothing to say
    assert.match(await lookedAt({ profile: "written" }), /^\(Written 2026-03-09 by a model from 1 card; a summary/);
    assert.match(await lookedAt({ startedAt: DAY + 6 * 86_400_000 + 5000 }), /^\(Written 2026-03-09 by a model from 1 card; a summary/);
  });

  test("says so when none has been written, with or without cards", async () => {
    assert.match(await library({ profile: null })("get_profile"), /No profile has been written yet, though there is 1 card/);
    assert.match(await library({ profile: null, index: emptyIndex() })("get_profile"), /Nothing has been distilled yet/);
  });
});

describe("list_papers", () => {
  test("every paper with its id, who wrote it, and whether it has been worked on — those worked on first", async () => {
    const out = await library()("list_papers");
    const lines = out.split("\n");
    assert.equal(lines[0], "4 papers in the library: 1 with a card, 3 without.");
    assert.equal(lines[1], `- “${LARCH.title}” (paper id LARCH001) — Ortega, Novak · 2026 · in Security — card: 3 questions, last asked 2026-03-05`);
    assert.ok(lines.includes("- “Encrypted MPI on a Budget” (paper id ZZUNREAD) — Imani · 2025 · in MPI — no card"));
    assert.ok(lines.includes("- “Sorting notes 小结” (paper id sorting-notes-博客-pdf) — not in Zotero: opened in the Reader only — no card"));
    assert.ok(!out.includes("never opened"));
  });

  test("only those not worked on yet, with their abstracts: what to choose the next paper from", async () => {
    const out = await library()("list_papers", { status: "without_card", abstracts: true });
    assert.match(out, /^4 papers in the library: 1 with a card, 3 without\. 3 match\./);
    assert.ok(!out.includes("LARCH001"));
    assert.ok(out.includes("  A study of encrypted MPI on small clusters, never opened."));
    assert.equal((await library()("list_papers", { status: "with_card" })).split("\n").length, 2);
  });

  test("where a paper appeared stands with its authors; one the library has no abstract of is shown by how it begins", async () => {
    const BARE: LibraryPaper = { id: "BARE0003", zoteroKey: "BARE0003", title: "wren-camera-ready", opened: false };
    const VENUED: LibraryPaper = { ...UNREAD, venue: "Proceedings of the 2031 Symposium on Small Clusters" };
    const made = library({ papers: [VENUED, BARE], index: emptyIndex(), texts: { BARE0003: { text: "# wren-camera-ready\n\n[page 1]\nWREN: Private Inference for Small Transformers. Ada Quill. Abstract. We encode.\n\n[page 2]\nMore." } } });
    const out = await made("list_papers", { abstracts: true });
    assert.ok(out.includes("— Imani · 2025 · Proceedings of the 2031 Symposium on Small Clusters · in MPI — no card"));
    assert.ok(out.includes("  (No abstract in the library; the paper begins:) WREN: Private Inference for Small Transformers. Ada Quill. Abstract. We encode."));
    // Only a paper with no abstract has its text asked for
    assert.deepEqual(made.asked, [["BARE0003", "read"]]);
    assert.ok(!(await made("list_papers")).includes("the paper begins"));
  });

  test("narrowed by words in the title, authors or collections", async () => {
    const out = await library()("list_papers", { query: "mpi encrypted" });
    assert.ok(out.includes("ZZUNREAD") && out.includes("FINCH002") && !out.includes("LARCH001"));
    assert.match(await library()("list_papers", { query: "quantum" }), /No paper matches\./);
  });

  test("a few at a time, saying where the next begin", async () => {
    const first = await library()("list_papers", { limit: 2 });
    assert.match(first, /Showing 1–2; the next begin at offset 2\./);
    const rest = await library()("list_papers", { limit: 2, offset: 2 });
    assert.match(rest, /Showing 3–4\./);
    assert.equal(rest.split("\n").length, 3);
  });

  test("says what is missing when Zotero does not answer", async () => {
    assert.match(await library({ zoteroAnswered: false })("list_papers"), /Zotero is not answering on the host/);
  });
});

describe("get_paper", () => {
  test("a paper worked on: its card, whole, under what it was written from", async () => {
    const out = await library()("get_paper", { paper: "LARCH001" });
    assert.match(out, /^“LARCH: [^”]+” \(paper id LARCH001\)\nOrtega, Novak · 2026 · in Security\nIts text is here: 4 pages \(read_paper\)\.\nCard written 2026-03-08 by a model from 3 questions asked 2026-03-03 to 2026-03-05; a summary, not the record\./);
    assert.ok(out.includes("## Where I was stuck\n- `passes`"));
    assert.ok(out.includes("[turn 13, 16]"));
    assert.ok(!out.includes("questions: 3"), "the file's head is not part of the card");
  });

  test("a paper not worked on: what the library records of it, and that nothing of the user's is on it", async () => {
    const out = await library()("get_paper", { paper: "budget" });
    assert.match(out, /paper id ZZUNREAD/);
    assert.match(out, /Its text cannot be read here: it has no PDF in Zotero\./);
    assert.match(out, /No card: the user has left nothing on this paper yet/);
    assert.match(out, /Abstract \(the library's record\): A study of encrypted MPI on small clusters, never opened\./);
  });

  test("the sections the PDF lists for itself, each with its page, under the card or the abstract", async () => {
    const outline: OutlineEntry[] = [{ title: "1 Introduction", depth: 1, page: 1 }, { title: "2 Design", depth: 1, page: 3 }, { title: "2.1 Deferred validation", depth: 2, page: 4 }, { title: "References", depth: 1 }];
    const carded = await library({ outlines: { LARCH001: outline } })("get_paper", { paper: "LARCH001" });
    assert.ok(carded.endsWith("- 调度器和它的代价模型。\n\nSections, as the PDF lists them:\n- 1 Introduction — p. 1\n- 2 Design — p. 3\n  - 2.1 Deferred validation — p. 4\n- References"), carded.slice(-300));
    const plain = await library({ outlines: { FINCH002: outline } })("get_paper", { paper: "FINCH" });
    assert.match(plain, /Abstract \(the library's record\): Allreduce on ciphertexts\.\n\nSections, as the PDF lists them:\n- 1 Introduction — p\. 1/);
  });

  test("a long list of sections is given by its chapters; a PDF that lists none is said to; with no PDF nothing is said", async () => {
    const book: OutlineEntry[] = Array.from({ length: 12 }, (_, i) => [{ title: `Chapter ${i + 1}`, depth: 1, page: i * 30 + 1 }, ...Array.from({ length: 4 }, (_, j) => ({ title: `${i + 1}.${j + 1} A part`, depth: 2, page: i * 30 + j * 5 + 2 }))]).flat();
    const long = await library({ outlines: { FINCH002: book } })("get_paper", { paper: "FINCH" });
    assert.ok(long.includes("- Chapter 12 — p. 331") && !long.includes("A part"));
    assert.match(await library({ outlines: { FINCH002: [] } })("get_paper", { paper: "FINCH" }), /\n\nThe PDF lists no sections of its own\.$/);
    assert.ok(!(await library()("get_paper", { paper: "FINCH" })).includes("ections"));
  });

  test("a paper the library has no abstract of is shown by how it begins", async () => {
    const BARE: LibraryPaper = { id: "BARE0003", zoteroKey: "BARE0003", title: "wren-camera-ready", opened: false };
    const out = await library({ papers: [BARE], index: emptyIndex(), texts: { BARE0003: { text: "# wren-camera-ready\n\n[page 1]\nWREN: Private Inference for Small Transformers. Abstract. We encode.\n\n[page 2]\nMore." } } })("get_paper", { paper: "wren" });
    assert.match(out, /Its text is here: 2 pages \(read_paper\)\.\nNo card: [^\n]+\n\nThe library has no abstract of it\. It begins: WREN: Private Inference for Small Transformers\. Abstract\. We encode\.$/);
  });

  test("a paper that is not there is the tool's failure, to be read and tried again", async () => {
    await assert.rejects(library()("get_paper", { paper: "nothing like it" }), /There is no paper/);
    await assert.rejects(library()("get_paper", {}), /Say which paper/);
  });
});

describe("a card, found by its parts", () => {
  test("each part that says something, under its heading; the empty ones are not there to be found", () => {
    const parts = cardParts(cardFile(LARCH.id, RECORD, CARD_BODY));
    assert.deepEqual(parts.map((p) => p.section), CARD_SECTIONS.filter((s) => s !== "My reactions"));
    assert.equal(parts.find((p) => p.section === "Open")!.text, "- 偶尔的坏块算不算故障。");
  });
});

describe("search_library", () => {
  test("a conversation is found by what was asked in it, with the turn to read", async () => {
    const out = await library()("search_library", { query: "坏掉 训练", kind: "conversation" });
    assert.match(out, /^1 result for "坏掉 训练" among conversation results:/);
    assert.match(out, /1\. \[conversation\] “Deferred CRC validation” — “LARCH[^”]+” \(paper id LARCH001\) · turn 16, in my question · p\. 7 · the conversation is turns 13, 16/);
    assert.ok(out.includes("训练已经用坏掉的数据往下跑了"));
  });

  test("a long conversation's turns are given as runs", async () => {
    const long: SearchDoc = { ...DOCS[2], turns: [5, 6, 7, 8, 12, 14, 15].map((turn) => ({ turn, question: "q" })) };
    const tools = libraryTools({ docs: async () => [long], knowledge: { readIndex: async () => emptyIndex(), readCard: async () => null, readProfile: async () => null } } as unknown as LibraryDeps);
    const out = await tools.find((t) => t.name === "search_library")!.run({ query: "progress" });
    assert.match(out, /the conversation is turns 5–8, 12, 14, 15\n/);
  });

  test("an answer's sentence is said to be the answer's, not the user's", async () => {
    const out = await library()("search_library", { query: "progress", kind: "conversation" });
    assert.match(out, /turn 16, in the answer/);
  });

  test("the cards are searched too, each part on its own, and notes with their page", async () => {
    const stuck = await library()("search_library", { query: "passes Tree", kind: "card" });
    assert.match(stuck, /\[card · Where I was stuck\] “LARCH[^”]+” \(paper id LARCH001\)/);
    const note = await library()("search_library", { query: "be a setting" });
    assert.match(note, /\[my highlight or note\] “LARCH[^”]+” \(paper id LARCH001\) · p\. 7/);
  });

  test("within one paper only, and nothing when there is nothing", async () => {
    const inHear = await library()("search_library", { query: "allreduce ciphertexts", paper: "FINCH" });
    assert.match(inHear, /^1 result for "allreduce ciphertexts" in “FINCH[^”]+” \(paper id FINCH002\):/);
    assert.match(inHear, /1\. \[paper\]/);
    assert.match(await library()("search_library", { query: "CRC", paper: "FINCH" }), /^Nothing found for "CRC" in “FINCH/);
    await assert.rejects(library()("search_library", { query: "  " }), /Say what to search for/);
  });
});

describe("search_paper_text", () => {
  test("a phrase is found in the papers' own words, with its page, the paper with most first", async () => {
    const out = await library()("search_paper_text", { query: "CRC" });
    assert.match(out, /^"CRC" in the text of 2 papers: 2 matches in 2 papers\./);
    assert.ok(out.includes("“LARCH: Cheaper Checkpoints for Long-Running Distributed Training” (paper id LARCH001) — 1 match\n  [p. 7] CRC validation is deferred"));
    assert.ok(out.includes("(paper id FINCH002) — 1 match\n  [p. 1]"));
  });

  test("every paper is searched, opened in the Reader or not, each read in turn", async () => {
    const made = library({ texts: { ZZUNREAD: { text: "# E\n\n[page 1]\nAbstract.\n\n[page 3]\nEncryption costs each of the ranks a fifth of its time." } } });
    const out = await made("search_paper_text", { query: "ranks" });
    assert.match(out, /^"ranks" in the text of 3 papers: 1 match in 1 paper\./);
    assert.ok(out.includes("“Encrypted MPI on a Budget” (paper id ZZUNREAD) — 1 match\n  [p. 3] Encryption costs each of the ranks"));
    assert.match(out, /\(Not searched, having no text here: 1 paper — “Sorting notes 小结”\. get_paper says why for any one\.\)$/);
    assert.deepEqual(made.asked, [["LARCH001", "read"], ["FINCH002", "read"], ["ZZUNREAD", "read"], ["sorting-notes-博客-pdf", "read"]]);
  });

  test("past the time an answer may take, no more PDFs are read: what is kept already is searched", async () => {
    // Each look at the clock is six seconds on
    let clock = 0;
    const made = library({ now: () => (clock += 6000) });
    await made("search_paper_text", { query: "CRC" });
    assert.deepEqual(made.asked.map(([, how]) => how), ["read", "read", "read", "kept"]);
    // One paper named is read whatever the time
    made.asked.length = 0;
    clock = 10 ** 9;
    await made("search_paper_text", { query: "CRC", paper: "FINCH" });
    assert.deepEqual(made.asked, [["FINCH002", "read"]]);
  });

  test("when the phrase is nowhere, the pages holding all of its words", async () => {
    const out = await library()("search_paper_text", { query: "restart validation CRC", paper: "FINCH" });
    assert.match(out, /^The exact phrase "restart validation CRC" occurs nowhere in “FINCH/);
    assert.ok(out.includes("[p. 1]"));
  });

  test("a paper with no PDF has no text here, and a word in no paper is said to be in none", async () => {
    assert.match(await library()("search_paper_text", { query: "ranks", paper: "ZZUNREAD" }), /^The text of “Encrypted MPI on a Budget” \(paper id ZZUNREAD\) cannot be read here: it has no PDF in Zotero\.$/);
    const none = await library()("search_paper_text", { query: "量子纠缠" });
    assert.match(none, /^No "量子纠缠" in the text of 2 papers\./);
    assert.match(none, /\(Not searched, having no text here: 2 papers — “Encrypted MPI on a Budget”, “Sorting notes 小结”\. get_paper says why for any one\.\)$/);
  });
});

describe("read_paper", () => {
  test("the pages asked for, under their markers, with how many there are", async () => {
    const out = await library()("read_paper", { paper: "LARCH001", from_page: 2, to_page: 7 });
    assert.match(out, /^“LARCH[^”]+” \(paper id LARCH001\) — pages 2–7 of 8\n\n\[page 2\]\nCheckpointing takes a third of training time\.\n\n\[page 7\]/);
    assert.ok(!out.includes("[page 8]") && !out.includes("[page 1]"));
  });

  test("from the first page when none is named; a page past the end is said not to exist", async () => {
    assert.match(await library()("read_paper", { paper: "FINCH" }), /page 1 of 1\n\n\[page 1\]\nAllreduce over ciphertexts/);
    assert.match(await library()("read_paper", { paper: "FINCH", from_page: 5 }), /has 1 page; there is no page 5\./);
  });

  test("a long stretch is stopped at a page, to be read on from", async () => {
    const long = ["# L", ...Array.from({ length: 12 }, (_, i) => `\n[page ${i + 1}]\n${"word ".repeat(1000)}`)].join("\n");
    const tools = libraryTools({ papers: async () => ({ papers: [FINCH], zoteroAnswered: true }), paperText: async () => ({ text: long }) } as unknown as LibraryDeps);
    const out = await tools.find((t) => t.name === "read_paper")!.run({ paper: "FINCH", from_page: 1, to_page: 12 });
    assert.match(out, /pages 1–3 of 12/);
    assert.match(out, /\(Only pages 1–8: 8 at a time\.\)/);
    assert.match(out, /\(Stopped before page 4 to keep this short; read on from there\.\)/);
  });

  test("a paper with no PDF, or one that is not in Zotero, has no text to read, and why is said", async () => {
    assert.match(await library()("read_paper", { paper: "ZZUNREAD" }), /cannot be read here: it has no PDF in Zotero\.$/);
    assert.match(await library()("read_paper", { paper: "sorting" }), /cannot be read here: it is not in Zotero, and the text of such a paper is kept when it is opened in the Reader\.$/);
  });
});

describe("read_conversation", () => {
  test("with no turn named: the paper's conversations, a line a question", async () => {
    const out = await library()("read_conversation", { paper: "LARCH001" });
    const lines = out.split("\n");
    assert.match(lines[0], /\(paper id LARCH001\): 3 questions in 2 conversations, 2026-03-03 to 2026-03-05\./);
    assert.ok(lines.includes("Conversation 1 — “Deferred CRC validation”"));
    assert.ok(lines.includes('  [turn 13] 2026-03-03 · p. 7 — 校验值不是应该写入时就算好吗？ — on "CRC validation is deferred to the restart"'));
    assert.ok(lines.includes("  [turn 16] 2026-03-04 · p. 7 · a follow-up — 那中途坏了一块怎么办，训练已经用坏掉的数据往下跑了"));
    assert.ok(lines.includes("Conversation 2"));
  });

  test("the turns a card cites: the question as asked, without what the app added, and the whole answer", async () => {
    const out = await library()("read_conversation", { paper: "LARCH001", turns: [13] });
    assert.ok(out.includes('[turn 13] 2026-03-03 · p. 7\nI asked: About this passage (page 7):\n\n"CRC validation is deferred to the restart"\n\nMy question: 校验值不是应该写入时就算好吗？\n\nI was answered: 校验值仍然在写入时计算'));
    assert.ok(out.includes("最后一句。"), "the answer is whole, not its opening");
    assert.ok(!out.includes("Answer in Chinese") && !out.includes("Stand on what comes before"));
    assert.ok(!out.includes("[turn 16]"));
  });

  test("a whole conversation by its number; a turn that is not there is said not to be", async () => {
    const whole = await library()("read_conversation", { paper: "LARCH001", conversation: 1 });
    assert.ok(whole.includes("[turn 13]") && whole.includes("[turn 16]") && !whole.includes("[turn 32]"));
    const some = await library()("read_conversation", { paper: "LARCH001", turns: [32, 99] });
    assert.ok(some.includes("Conversation 2\n\n[turn 32] 2026-03-05\nI asked: passes 到底是什么意思？"));
    assert.match(some, /\(There is no turn 99 in this paper's record\.\)/);
    await assert.rejects(library()("read_conversation", { paper: "LARCH001", turns: [99] }), /has no turn 99/);
    await assert.rejects(library()("read_conversation", { paper: "LARCH001", conversation: 5 }), /has 2 conversations; there is no conversation 5/);
  });

  test("more than fits is not cut in half: what is left is named, to be asked for next", async () => {
    const big: ThreadEntry[] = [1, 2, 3].flatMap((n) => [
      { ts: DAY, role: "user" as const, annotationId: "a", text: `[turn ${n}] question ${n}` },
      { ts: DAY, role: "assistant" as const, annotationId: "a", turn: n, text: `answer ${n} ${"x".repeat(9000)}` },
    ]);
    const tools = libraryTools({ papers: async () => ({ papers: [FINCH], zoteroAnswered: true }), docs: async () => [], thread: async () => big } as unknown as LibraryDeps);
    const out = await tools.find((t) => t.name === "read_conversation")!.run({ paper: "FINCH", turns: [1, 2, 3] });
    assert.ok(out.includes("[turn 1]") && out.includes("[turn 2]") && !out.includes("[turn 3]"));
    assert.match(out, /\(Not shown, to keep this short: turn 3\. Ask for it next\.\)/);
  });

  test("a question asked about labelled passages is listed by the question, not by the passages", async () => {
    const thread: ThreadEntry[] = [
      { ts: DAY, role: "user", annotationId: "a", text: "[turn 17] A passage I selected from the paper, labelled so I can refer to it:\n\n[1] from the paper, page 6\n> If any tampering is detected, the corresponding\n> checkpoint is simply discarded\n\n这还是很糖啊，我会一直卡在第一个checkpoint\n\nI am at page 6 of the paper. Stand on what comes before this point." },
    ];
    const tools = libraryTools({ papers: async () => ({ papers: [FINCH], zoteroAnswered: true }), docs: async () => [], thread: async () => thread } as unknown as LibraryDeps);
    const out = await tools.find((t) => t.name === "read_conversation")!.run({ paper: "FINCH" });
    assert.ok(out.split("\n").includes("  [turn 17] 2026-03-03 · p. 6 — 这还是很糖啊，我会一直卡在第一个checkpoint — on a passage"), out);
  });

  test("a paper nothing was asked about", async () => {
    assert.match(await library()("read_conversation", { paper: "FINCH" }), /The user has asked nothing about “FINCH/);
  });
});

describe("activity", () => {
  const MARK: SearchDoc = { id: "note:LARCH001:h2", kind: "note", title: "why 1 GB", where: LARCH.title, text: "why 1 GB", locator: { kind: "note", ...place, noteId: "h2", page: 7 }, at: DAY + 86_400_000 + 60_000 };
  const OLD_MARK: SearchDoc = { ...MARK, id: "note:LARCH001:h0", at: DAY - 40 * 86_400_000 };
  const ZOTERO_MARK: SearchDoc = { ...MARK, id: "note:FINCH002:zotero-A", locator: { kind: "note", paperId: FINCH.id, title: FINCH.title, zoteroKey: FINCH.zoteroKey, noteId: "zotero-A" }, at: DAY + 3 * 86_400_000 };
  const ADDED: LibraryPaper = { ...UNREAD, addedAt: DAY + 4 * 86_400_000 };
  const made = (over: Made = {}) => library({ docs: [...DOCS, MARK, OLD_MARK, ZOTERO_MARK], papers: [LARCH, FINCH, ADDED, LOCAL], places: new Map([["LARCH001", { page: 8, at: DAY + 2 * 86_400_000 + 3_600_000 }], ["sorting-notes-博客-pdf", { page: 2, at: DAY + 86_400_000 }], ["FINCH002", { at: DAY - 30 * 86_400_000 }]]), ...over });

  test("what was asked, marked and read in the days named, the latest paper first, and what was added", async () => {
    const out = await made()("activity", { since: "2026-03-03", until: "2026-03-07" });
    assert.deepEqual(out.split("\n"), [
      "2026-03-03 to 2026-03-07: 3 papers worked on, 1 added.",
      "",
      "Worked on, the latest first:",
      `- “${FINCH.title}” (paper id FINCH002) — 1 highlight or note`,
      `- “${LARCH.title}” (paper id LARCH001) — 3 questions (turns 13, 16, 32) · 1 highlight or note · reading stopped at p. 8 on 2026-03-05`,
      "- “Sorting notes 小结” (paper id sorting-notes-博客-pdf) — reading stopped at p. 2 on 2026-03-04",
      "",
      "Added to the library:",
      "- “Encrypted MPI on a Budget” (paper id ZZUNREAD) — 2026-03-07 — Imani · 2025 · in MPI",
    ]);
  });

  test("a day is all of that day, and nothing outside the days is counted", async () => {
    const first = await made()("activity", { since: "2026-03-03", until: "2026-03-03" });
    assert.equal(first, `2026-03-03 to 2026-03-03: 1 paper worked on, 0 added.\n\nWorked on, the latest first:\n- “${LARCH.title}” (paper id LARCH001) — 1 question (turn 13)`);
    assert.equal(await made()("activity", { since: "2026-01-01", until: "2026-01-10" }), "Nothing from 2026-01-01 to 2026-01-10: no question, highlight or note, no paper read further, none added.");
    // Reading that stopped in those days is all there is of a paper only read
    assert.equal(await made()("activity", { since: "2026-02-01", until: "2026-02-01" }), `2026-02-01 to 2026-02-01: 1 paper worked on, 0 added.\n\nWorked on, the latest first:\n- “${FINCH.title}” (paper id FINCH002) — reading stopped on 2026-02-01`);
  });

  test("with no days named: the seven up to today", async () => {
    // Today is 2026-03-13: the week begins on the 7th, when the paper was added
    assert.match(await made()("activity"), /^2026-03-07 to 2026-03-13: 0 papers worked on, 1 added\./);
    assert.match(await made({ now: () => DAY + 3 * 86_400_000 - 1 })("activity"), /^2026-02-28 to 2026-03-06: 2 papers worked on, 0 added\./);
  });

  test("a date that is none, or days the wrong way round, is said", async () => {
    await assert.rejects(made()("activity", { since: "last week" }), /"last week" is not a date\. Give the first day as YYYY-MM-DD\./);
    await assert.rejects(made()("activity", { since: "2026-03-09", until: "2026-03-01" }), /2026-03-09 is after 2026-03-01/);
  });
});

describe("a turn's number", () => {
  test("is the one a card cites: the same as in what the card was written from, marker or none", () => {
    const old: ThreadEntry[] = [
      { ts: 1, role: "user", annotationId: "b", text: "a question from before turns were marked" },
      { ts: 2, role: "assistant", annotationId: "b", text: "an answer" },
      { ts: 3, role: "user", annotationId: "a", text: "[turn 7] a marked one" },
      { ts: 4, role: "user", annotationId: "b", text: "another unmarked, asked later in the first conversation" },
    ];
    for (const thread of [THREAD, old]) {
      const sources = paperSources({ id: "X", meta: { title: "X" }, thread, concepts: [], highlights: [], notes: [] });
      const turns = conversationsOf(thread).flatMap((c) => c.exchanges.map((e) => e.turn));
      assert.deepEqual([...turns].sort((a, b) => a - b), Object.keys(sources.turns).map(Number).sort((a, b) => a - b));
      for (const c of conversationsOf(thread)) for (const e of c.exchanges) assert.equal(sources.turns[e.turn].annotationId, c.key);
    }
    assert.deepEqual(conversationsOf(old).map((c) => [c.key, c.exchanges.map((e) => e.turn)]), [["b", [1, 2]], ["a", [7]]]);
  });
});
