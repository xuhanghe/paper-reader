import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  cardFile,
  cardPrompt,
  hasTraces,
  isBehind,
  isDue,
  lastDue,
  nextDue,
  paperSources,
  parseCard,
  parseIndex,
  parseProfile,
  parseTimeOfDay,
  profileSources,
  readerLanguage,
  scheduledTime,
  withoutHead,
  CARD_SECTIONS,
  PROFILE_SECTIONS,
  type CardRecord,
  type PaperMaterial,
} from "../lib/knowledge.js";

// The notebook: what a paper's card is written from, when a card is behind
// it, what is accepted back from the model, and when the nightly pass is due.

const DAY = Date.UTC(2026, 10, 3, 12);

const paper = (over: Partial<PaperMaterial> = {}): PaperMaterial => ({
  id: "ABCD1234",
  meta: { title: "A Paper on Sums", authors: "Baptiste, Rao", year: "2023", abstract: "We encrypt.", collections: ["Security"] },
  mindmap: { title: "A Paper on Sums", children: [{ label: "Threat model", note: "IND-CPA", page: 3, children: [{ label: "Keys" }] }] },
  thread: [
    { ts: DAY, role: "user", kind: "question", annotationId: "a1", text: '[turn 1] About this passage (page 2):\n\n"the IND-CPA model"\n\nMy question: 这个模型是什么意思？\n\nAnswer in Chinese, matching my question — not the language of the passage.\n\nI am at page 2 of the paper. Stand on what comes before this point.' },
    { ts: DAY + 1000, role: "assistant", annotationId: "a1", turn: 1, text: `IND-CPA 是一种攻击者模型。${"细节。".repeat(600)}` },
    { ts: DAY + 86_400_000, role: "user", kind: "followup", annotationId: "a1", text: "[turn 2] 所以攻击者知道原文，对吗？\n\nI am at page 2 of the paper. Stand on what comes before this point." },
    { ts: DAY + 86_401_000, role: "assistant", annotationId: "a1", turn: 2, text: "对。" },
  ],
  concepts: [{ annotationId: "a1", label: "the IND-CPA model", type: "text", takeaways: ["攻击者有加密预言机", "猜中率不能明显高于一半"] }],
  highlights: [{ id: "h1", text: "a ring of values", pageNumber: 5, note: "为什么是环？", createdAt: DAY }],
  notes: [{ text: "telescoping sum", comment: "和我们的求和一样", page: 4 }],
  ...over,
});

describe("what a card is written from", () => {
  test("my questions whole and as I asked them, each answer's opening only", () => {
    const { text, asks } = paperSources(paper());
    assert.equal(asks, 2);
    assert.match(text, /\[turn 1\] 2026-11-03 · page 2\nI asked: About this passage \(page 2\):\n\n"the IND-CPA model"\n\nMy question: 这个模型是什么意思？\n/);
    // What the app added to direct the answer is not what I asked
    assert.doesNotMatch(text, /Answer in Chinese|Stand on what comes before/);
    assert.match(text, /\[turn 2\] 2026-11-04 · page 2 · a follow-up\nI asked: 所以攻击者知道原文，对吗？/);
    assert.match(text, /I was answered \(the first \d+ of \d+ characters\): IND-CPA 是一种攻击者模型。/);
    assert.match(text, /I was answered: 对。/);
    assert.ok(text.length < 4000, "a long answer is not carried whole");
  });

  test("the record of the paper, its structure, what was established, and what I marked", () => {
    const { text } = paperSources(paper());
    assert.match(text, /^# What I left on “A Paper on Sums”\n\npaper id: ABCD1234\nBaptiste, Rao · 2023\nin my collections: Security\n/);
    assert.match(text, /- Threat model: IND-CPA \[p\. 3\]\n {2}- Keys/);
    assert.match(text, /### Conversation 1 — “the IND-CPA model”/);
    assert.match(text, /- “the IND-CPA model”: 攻击者有加密预言机; 猜中率不能明显高于一半/);
    assert.match(text, /- \[p\. 5\] “a ring of values” — my note: 为什么是环？/);
    assert.match(text, /- \[p\. 4\] “telescoping sum” — my note: 和我们的求和一样/);
  });

  test("a takeaway I wrote myself is marked as mine", () => {
    const mine = paper({ concepts: [{ annotationId: "a1", label: "IND-CPA", type: "text", takeaways: ["我的理解"], edited: true }] });
    assert.match(paperSources(mine).text, /- ✎ “IND-CPA”: 我的理解/);
  });

  test("where each turn was asked, for opening it later", () => {
    const { turns, firstAskedAt, lastAskedAt, language } = paperSources(paper());
    assert.deepEqual(turns, { 1: { annotationId: "a1", page: 2 }, 2: { annotationId: "a1", page: 2 } });
    assert.equal(firstAskedAt, DAY);
    assert.equal(lastAskedAt, DAY + 86_400_000);
    assert.equal(language, "Chinese");
  });

  test("questions from before turns were numbered are counted in order", () => {
    const old = paper({ thread: [{ ts: DAY, role: "user", text: "What is a ring?" }, { ts: DAY, role: "assistant", text: "A set." }, { ts: DAY, role: "user", text: "And a field?" }] });
    const { turns, text, language } = paperSources(old);
    assert.deepEqual(Object.keys(turns), ["1", "2"]);
    assert.match(text, /\[turn 2\] 2026-11-03\nI asked: And a field\?/);
    assert.equal(language, "English");
  });

  test("a paper nobody left anything on gets no card", () => {
    assert.equal(hasTraces(paper()), true);
    assert.equal(hasTraces(paper({ thread: [], highlights: [], notes: [] })), false);
    assert.equal(hasTraces(paper({ thread: [], highlights: [], notes: [{ text: "x" }] })), true);
    assert.equal(hasTraces(paper({ thread: [{ ts: 1, role: "assistant", text: "an answer to nothing" }], highlights: [{ id: "h", text: " ", createdAt: 1 }], notes: [] })), false);
  });
});

describe("the language I ask in", () => {
  test("by most of the questions", () => {
    assert.equal(readerLanguage(["这是啥意思", "why mod?", "为什么"]), "Chinese");
    assert.equal(readerLanguage(["why", "what is this", "这个"]), "English");
    assert.equal(readerLanguage(["これは何ですか", "なぜ"]), "Japanese");
    assert.equal(readerLanguage(["이게 뭐예요"]), "Korean");
    assert.equal(readerLanguage([]), "English");
  });
});

describe("a card behind what it was written from", () => {
  const record = (m: PaperMaterial): Pick<CardRecord, "session" | "zotero"> => {
    const { session, zotero } = paperSources(m);
    return { session, zotero };
  };

  test("never written, or a question asked since", () => {
    const now = paperSources(paper());
    assert.equal(isBehind(undefined, now, true), true);
    assert.equal(isBehind(record(paper()), now, true), false);
    const asked = paper();
    asked.thread = [...asked.thread, { ts: DAY, role: "user", text: "[turn 3] 还有一个问题" }];
    assert.equal(isBehind(record(paper()), paperSources(asked), true), true);
  });

  test("a takeaway rewritten or a passage highlighted counts; the library's record and the map do not", () => {
    const was = record(paper());
    assert.equal(isBehind(was, paperSources(paper({ concepts: [{ annotationId: "a1", label: "the IND-CPA model", type: "text", takeaways: ["改过"], edited: true }] })), true), true);
    assert.equal(isBehind(was, paperSources(paper({ highlights: [] })), true), true);
    assert.equal(isBehind(was, paperSources(paper({ meta: { title: "Renamed" }, mindmap: null })), true), false);
  });

  test("the order Zotero hands its notes over in does not count", () => {
    const a = { text: "one", page: 2 };
    const b = { text: "two", comment: "mine", page: 1 };
    assert.equal(isBehind(record(paper({ notes: [a, b] })), paperSources(paper({ notes: [b, a] })), true), false);
  });

  test("Zotero's notes count when Zotero answers, and are not taken for gone when it does not", () => {
    const was = record(paper());
    const without = paperSources(paper({ notes: [] }));
    assert.equal(isBehind(was, without, true), true);
    assert.equal(isBehind(was, without, false), false);
  });
});

const CARD = `# A Paper on Sums

## The paper
It encrypts. [p. 2]

## What I dug into
- IND-CPA [turn 1, 2]

## What I came to understand
- 攻击者有预言机 [turn 2]

## Where I was stuck
(nothing in the record)

## My reactions
(nothing in the record)

## Open
(nothing in the record)

## Connections
- sRDMA`;

describe("what is accepted back as a card", () => {
  test("the card, with anything said before it and a wrapping fence dropped", () => {
    assert.equal(parseCard(CARD), CARD);
    assert.equal(parseCard(`Here is the card.\n\n${CARD}\n`), CARD);
    assert.equal(parseCard("```markdown\n" + CARD + "\n```"), CARD);
  });

  test("not an apology, and not a page missing most of its sections", () => {
    assert.equal(parseCard("I could not read the file."), null);
    assert.equal(parseCard("# A title\n\n## The paper\nOnly this."), null);
    assert.equal(parseCard(""), null);
  });

  test("the prompt names every section, the language, and where to read", () => {
    const prompt = cardPrompt({ id: "ABCD1234", title: "A Paper on Sums", language: "Chinese", sourcesPath: "/k/run/ABCD1234.sources.md", paperPath: "/s/ABCD1234/paper.md" });
    for (const name of CARD_SECTIONS) assert.ok(prompt.includes(`## ${name}\n`), name);
    assert.match(prompt, /Write in Chinese/);
    assert.match(prompt, /\/k\/run\/ABCD1234\.sources\.md/);
    assert.match(prompt, /\/s\/ABCD1234\/paper\.md/);
    // A record that is not there is not offered
    assert.doesNotMatch(prompt, /thread\.jsonl/);
  });

  test("kept with what it is of and when, and read back without that", () => {
    const record: CardRecord = { title: 'A "quoted" title', session: "s", zotero: "z", digestedAt: Date.UTC(2026, 11, 13, 3, 30), model: "claude:opus", asks: 2, lastAskedAt: DAY, language: "Chinese", turns: {} };
    const file = cardFile("ABCD1234", record, CARD);
    assert.match(file, /^---\npaper: ABCD1234\ntitle: "A \\"quoted\\" title"\nwritten: 2026-12-13T03:30:00\.000Z\nquestions: 2\nlast_asked: 2026-11-03\n---\n\n# A Paper on Sums/);
    assert.equal(withoutHead(file), CARD + "\n");
    assert.equal(withoutHead(CARD), CARD);
  });
});

describe("what the profile is written from", () => {
  const cards = [
    { id: "OLD", title: "An older paper", card: "---\npaper: OLD\n---\n\n# An older paper\n\n## The paper\nOld.", asks: 1, firstAskedAt: DAY, lastAskedAt: DAY },
    { id: "NEW", title: "A newer paper", card: "# A newer paper\n\n## The paper\nNew.", asks: 12, firstAskedAt: DAY, lastAskedAt: DAY + 5 * 86_400_000 },
  ];
  const talks = [{ name: "thesis", messages: [{ text: "我想把缓存放到边缘节点" }, { text: "  " }] }, { name: "empty", messages: [] }];

  test("the cards, the most recently read first, then my own words in the workspaces", () => {
    const { text } = profileSources(cards, talks, DAY + 9 * 86_400_000);
    assert.ok(text.indexOf("paper id NEW") < text.indexOf("paper id OLD"));
    assert.match(text, /- “A newer paper” \(paper id NEW\) — 12 questions, 2026-11-03 to 2026-11-08/);
    assert.match(text, /- “An older paper” \(paper id OLD\) — 1 question, 2026-11-03/);
    assert.match(text, /<card paper="OLD">\n# An older paper\n/);
    assert.match(text, /### Workspace “thesis”\n- 我想把缓存放到边缘节点/);
    assert.doesNotMatch(text, /Workspace “empty”/);
  });

  test("behind when a card or a message changed, not because a day passed", () => {
    const mark = (c = cards, t = talks, today = DAY) => profileSources(c, t, today).fingerprint;
    assert.equal(mark(), mark(cards, talks, DAY + 86_400_000));
    assert.notEqual(mark(), mark([{ ...cards[0], card: "# An older paper\n\n## The paper\nRewritten." }, cards[1]]));
    assert.notEqual(mark(), mark(cards, [{ name: "thesis", messages: [{ text: "换个方向" }] }]));
    // A card's heading block carries the time it was written: not a change
    assert.equal(mark(), mark([{ ...cards[0], card: "---\npaper: OLD\nwritten: later\n---\n\n# An older paper\n\n## The paper\nOld." }, cards[1]]));
  });

  test("what is accepted back as a profile", () => {
    const profile = `# Research profile\n\n${PROFILE_SECTIONS.map((s) => `## ${s}\n…`).join("\n\n")}`;
    assert.equal(parseProfile(`Sure.\n\n${profile}`), profile);
    assert.equal(parseProfile("# Research profile\n\n## What I work on\nOnly this."), null);
  });
});

describe("the index beside the cards", () => {
  test("unreadable, or from some other version: begun again", () => {
    assert.deepEqual(parseIndex("{nonsense"), { version: 1, papers: {} });
    assert.deepEqual(parseIndex('{"version":7,"papers":{}}'), { version: 1, papers: {} });
    assert.equal(parseIndex('{"version":1,"papers":{"A":{"title":"t"}}}').papers.A.title, "t");
  });
});

describe("when the nightly pass runs", () => {
  test("a time of day, or none", () => {
    assert.equal(parseTimeOfDay("03:30"), 210);
    assert.equal(parseTimeOfDay(" 23:05 "), 23 * 60 + 5);
    assert.equal(parseTimeOfDay("off"), null);
    assert.equal(parseTimeOfDay("24:00"), null);
    assert.equal(parseTimeOfDay(undefined), null);
  });

  test("a hosted reader has one unless told otherwise; one on my own machine only when set", () => {
    assert.equal(scheduledTime({}), null);
    assert.equal(scheduledTime({ PAPER_READER_ALLOWED_LOGINS: "me@example.com" }), 210);
    assert.equal(scheduledTime({ PAPER_READER_ALLOWED_LOGINS: "me@example.com", PAPER_READER_KNOWLEDGE_AT: "off" }), null);
    assert.equal(scheduledTime({ PAPER_READER_ALLOWED_LOGINS: "me@example.com", PAPER_READER_KNOWLEDGE_AT: "01:15" }), 75);
    assert.equal(scheduledTime({ PAPER_READER_KNOWLEDGE_AT: "04:00" }), 240);
  });

  test("due once the time has come round and no pass has begun since", () => {
    const at = (h: number, m = 0, d = 13) => new Date(2026, 11, d, h, m);
    assert.equal(lastDue(at(4), 210).getTime(), at(3, 30).getTime());
    assert.equal(lastDue(at(2), 210).getTime(), at(3, 30, 12).getTime());
    assert.equal(nextDue(at(4), 210).getTime(), at(3, 30, 14).getTime());
    assert.equal(nextDue(at(2), 210).getTime(), at(3, 30).getTime());

    // Never run: owed at once
    assert.equal(isDue(at(10), 210, undefined), true);
    // Ran last night at the time: not again today
    assert.equal(isDue(at(10), 210, at(3, 31).getTime()), false);
    // Run by hand yesterday evening: tonight's is still owed once its time comes
    assert.equal(isDue(at(2), 210, at(22, 0, 12).getTime()), false);
    assert.equal(isDue(at(3, 40), 210, at(22, 0, 12).getTime()), true);
    // The machine was off at the time: owed at the next look
    assert.equal(isDue(at(9), 210, at(3, 30, 12).getTime()), true);
  });
});
