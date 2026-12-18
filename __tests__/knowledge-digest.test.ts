import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CARD_SECTIONS, PROFILE_SECTIONS, type PaperMaterial, type WorkspaceTalk } from "../lib/knowledge.js";
import { runDigest, type DigestDeps, type Progress } from "../lib/knowledge-digest.js";
import { createKnowledgeStore } from "../lib/knowledge-store.js";

// A pass over the notebook, against made-up papers and a model that answers
// what it is told to: which cards are written, which are left, and what
// happens when the model does not come back with one.

const paper = (id: string, questions: string[], extra: Partial<PaperMaterial> = {}): PaperMaterial => ({
  id,
  meta: { title: `Paper ${id}` },
  thread: questions.flatMap((q, i) => [
    { ts: Date.UTC(2026, 10, 1 + i), role: "user" as const, annotationId: "a", text: `[turn ${i + 1}] ${q}` },
    { ts: Date.UTC(2026, 10, 1 + i), role: "assistant" as const, annotationId: "a", text: `An answer to ${q}` },
  ]),
  concepts: [],
  highlights: [],
  notes: [],
  ...extra,
});

const cardFor = (title: string, body = "It says things.") => `# ${title}\n\n${CARD_SECTIONS.map((s) => `## ${s}\n${body}`).join("\n\n")}`;
const PROFILE = `# Research profile\n\n${PROFILE_SECTIONS.map((s) => `## ${s}\n…`).join("\n\n")}`;

function library(initial: PaperMaterial[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "knowledge-"));
  const store = createKnowledgeStore(dir);
  const world = {
    papers: initial,
    zoteroAnswered: true,
    talks: [] as WorkspaceTalk[],
    asked: [] as string[],
    // What the model says to a prompt; the default writes what is asked for
    answer: (prompt: string): string | Promise<string> => (prompt.includes("write my profile") ? PROFILE : cardFor(/The paper: “(.*?)” \(paper id/.exec(prompt)![1])),
    clock: Date.UTC(2026, 11, 13, 3, 30),
  };
  const deps: DigestDeps = {
    store,
    sessionsRoot: "/sessions",
    gather: async () => ({ materials: world.papers, zoteroAnswered: world.zoteroAnswered }),
    talks: async () => world.talks,
    ask: async (prompt) => {
      world.asked.push(prompt.includes("write my profile") ? "profile" : /paper id (\w+)\)/.exec(prompt)![1]);
      return world.answer(prompt);
    },
    exists: async () => true,
    now: () => (world.clock += 1000),
    model: "test:model",
    atOnce: 2,
  };
  const pass = (opts: Partial<Parameters<typeof runDigest>[1]> = {}, report?: (p: Progress) => void) => {
    world.asked = [];
    return runDigest(deps, { by: "hand", ...opts }, report);
  };
  return { dir, store, world, pass, done: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("a pass over the notebook", () => {
  test("the first one writes a card for every paper with something left on it, then the profile", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?", "and then?"]), paper("UNREAD", [])]);
    try {
      const steps: string[] = [];
      const summary = await lib.pass({}, (p) => steps.push(p.phase));
      assert.deepEqual([summary.written, summary.current, summary.failed, summary.profile], [2, 0, 0, "written"]);
      assert.deepEqual(lib.world.asked.sort(), ["AAA", "BBB", "profile"]);
      assert.match((await lib.store.readCard("BBB"))!, /^---\npaper: BBB\ntitle: "Paper BBB"\nwritten: .*\nquestions: 2\nlast_asked: 2026-11-02\n---\n\n# Paper BBB\n/);
      assert.equal(await lib.store.readCard("UNREAD"), null);
      assert.match((await lib.store.readProfile())!, /^---\nwritten: .*\npapers: 2\n---\n\n# Research profile\n/);
      const index = await lib.store.readIndex();
      assert.deepEqual(Object.keys(index.papers).sort(), ["AAA", "BBB"]);
      assert.deepEqual(index.papers.BBB.turns, { 1: { annotationId: "a" }, 2: { annotationId: "a" } });
      assert.ok(index.lastRun?.finishedAt);
      assert.deepEqual([...new Set(steps)], ["gathering", "cards", "profile"]);
      // What the model was handed to read is gone once the pass is over
      assert.equal(existsSync(path.join(lib.dir, "run")), false);
    } finally {
      lib.done();
    }
  });

  test("with nothing read since, the model is not asked anything", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"])]);
    try {
      await lib.pass();
      const summary = await lib.pass({ by: "schedule" });
      assert.deepEqual(lib.world.asked, []);
      assert.deepEqual([summary.written, summary.current, summary.profile, summary.by], [0, 2, "current", "schedule"]);
    } finally {
      lib.done();
    }
  });

  test("a question asked since: that paper's card again, and the profile it changes", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"])]);
    try {
      await lib.pass();
      lib.world.papers = [paper("AAA", ["why?"]), paper("BBB", ["how?", "what about keys?"])];
      lib.world.answer = (prompt) => (prompt.includes("write my profile") ? PROFILE : cardFor("Paper BBB", "Now about keys."));
      const summary = await lib.pass();
      assert.deepEqual(lib.world.asked, ["BBB", "profile"]);
      assert.deepEqual([summary.written, summary.current, summary.profile], [1, 1, "written"]);
      assert.match((await lib.store.readCard("BBB"))!, /Now about keys\./);
    } finally {
      lib.done();
    }
  });

  test("a card rewritten in the same words leaves the profile as it is", async () => {
    const lib = library([paper("AAA", ["why?"])]);
    try {
      await lib.pass();
      lib.world.papers = [paper("AAA", ["why?", "again?"])];
      const summary = await lib.pass();
      assert.deepEqual(lib.world.asked, ["AAA"]);
      assert.equal(summary.profile, "current");
    } finally {
      lib.done();
    }
  });

  test("something said in a workspace: the profile again, no card", async () => {
    const lib = library([paper("AAA", ["why?"])]);
    try {
      await lib.pass();
      lib.world.talks = [{ name: "thesis", messages: [{ text: "a new direction" }] }];
      await lib.pass();
      assert.deepEqual(lib.world.asked, ["profile"]);
    } finally {
      lib.done();
    }
  });

  test("what comes back is not a card: the one from before is kept, and it is tried again next time", async () => {
    const lib = library([paper("AAA", ["why?"])]);
    try {
      await lib.pass();
      const before = await lib.store.readCard("AAA");
      lib.world.papers = [paper("AAA", ["why?", "again?"])];
      lib.world.answer = () => "I could not open the file.";
      const failed = await lib.pass();
      assert.deepEqual([failed.written, failed.failed], [0, 1]);
      assert.equal(await lib.store.readCard("AAA"), before);
      assert.match((await lib.store.readIndex()).failed!.AAA.error, /not a card/);

      lib.world.answer = (prompt) => (prompt.includes("write my profile") ? PROFILE : cardFor("Paper AAA", "Second try."));
      const again = await lib.pass();
      assert.deepEqual([again.written, again.failed], [1, 0]);
      assert.deepEqual((await lib.store.readIndex()).failed, {});
      assert.match((await lib.store.readCard("AAA"))!, /Second try\./);
    } finally {
      lib.done();
    }
  });

  test("the model failing on one paper does not stop the others", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"]), paper("CCC", ["what?"])]);
    try {
      lib.world.answer = (prompt) => {
        if (prompt.includes("paper id BBB")) throw new Error("claude exited with 1");
        return prompt.includes("write my profile") ? PROFILE : cardFor(/The paper: “(.*?)”/.exec(prompt)![1]);
      };
      const summary = await lib.pass();
      assert.deepEqual([summary.written, summary.failed, summary.profile], [2, 1, "written"]);
      const index = await lib.store.readIndex();
      assert.deepEqual(Object.keys(index.papers).sort(), ["AAA", "CCC"]);
      assert.equal(index.failed!.BBB.error, "claude exited with 1");
    } finally {
      lib.done();
    }
  });

  test("a paper deleted, or with nothing left on it any more, loses its card", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"])]);
    try {
      await lib.pass();
      lib.world.papers = [paper("AAA", ["why?"]), paper("BBB", [])];
      await lib.pass();
      assert.equal(await lib.store.readCard("BBB"), null);
      assert.deepEqual(Object.keys((await lib.store.readIndex()).papers), ["AAA"]);
      assert.deepEqual(lib.world.asked, ["profile"]);
    } finally {
      lib.done();
    }
  });

  test("a library that could not be read at all takes no card away", async () => {
    const lib = library([paper("AAA", ["why?"])]);
    try {
      await lib.pass();
      lib.world.papers = [];
      await lib.pass();
      assert.ok(await lib.store.readCard("AAA"));
    } finally {
      lib.done();
    }
  });

  test("Zotero not answering: its notes are unknown, not gone, and no card is rewritten for it", async () => {
    const noted = (notes: PaperMaterial["notes"]) => paper("AAA", ["why?"], { notes });
    const lib = library([noted([{ text: "a passage", comment: "my note" }])]);
    try {
      await lib.pass();
      lib.world.papers = [noted([])];
      lib.world.zoteroAnswered = false;
      await lib.pass();
      assert.deepEqual(lib.world.asked, []);
      lib.world.zoteroAnswered = true;
      await lib.pass();
      assert.deepEqual(lib.world.asked[0], "AAA");
    } finally {
      lib.done();
    }
  });

  test("only the papers named, with every other card left alone", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"])]);
    try {
      await lib.pass();
      lib.world.papers = [paper("AAA", ["why?", "more?"]), paper("BBB", ["how?", "more?"])];
      lib.world.answer = (prompt) => (prompt.includes("write my profile") ? PROFILE : cardFor(/The paper: “(.*?)”/.exec(prompt)![1], "Again."));
      await lib.pass({ only: ["BBB"] });
      assert.deepEqual(lib.world.asked, ["BBB", "profile"]);
      assert.doesNotMatch((await lib.store.readCard("AAA"))!, /Again\./);
    } finally {
      lib.done();
    }
  });

  test("forced, every card and the profile are written again", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"])]);
    try {
      await lib.pass();
      await lib.pass({ force: true });
      assert.deepEqual(lib.world.asked.sort(), ["AAA", "BBB", "profile"]);
    } finally {
      lib.done();
    }
  });

  test("stopped half way: what was written stays, nothing is marked failed, and the profile waits", async () => {
    const lib = library([paper("AAA", ["why?"]), paper("BBB", ["how?"]), paper("CCC", ["what?"])]);
    try {
      const controller = new AbortController();
      let seen = 0;
      lib.world.answer = (prompt) => {
        seen += 1;
        // The second card is the one in flight when Stop is pressed
        if (seen === 2) {
          controller.abort();
          throw new Error("Stopped.");
        }
        return cardFor(/The paper: “(.*?)”/.exec(prompt)![1]);
      };
      const summary = await runDigest(depsOf(lib), { by: "hand", signal: controller.signal });
      assert.equal(summary.stopped, true);
      assert.equal(summary.failed, 0);
      assert.equal(summary.profile, "none");
      assert.equal(await lib.store.readProfile(), null);
      assert.equal(Object.keys((await lib.store.readIndex()).papers).length, summary.written);
      assert.ok(summary.written >= 1 && summary.written < 3);
    } finally {
      lib.done();
    }
  });

  test("a pass has begun as soon as it starts, whatever becomes of it", async () => {
    const lib = library([paper("AAA", ["why?"])]);
    try {
      let begun: number | undefined;
      const deps = depsOf(lib);
      await runDigest({ ...deps, gather: async () => {
        begun = JSON.parse(readFileSync(path.join(lib.dir, "index.json"), "utf8")).lastRun?.startedAt;
        throw new Error("the disk went away");
      } }, { by: "schedule" }).catch(() => {});
      assert.ok(begun, "written down before the library is read");
      assert.ok((await lib.store.readIndex()).lastRun?.finishedAt, "and closed when it ended badly");
    } finally {
      lib.done();
    }
  });
});

// The same hands the library's own pass uses, for a test that calls runDigest itself
function depsOf(lib: ReturnType<typeof library>): DigestDeps {
  return {
    store: lib.store,
    sessionsRoot: "/sessions",
    gather: async () => ({ materials: lib.world.papers, zoteroAnswered: lib.world.zoteroAnswered }),
    talks: async () => lib.world.talks,
    ask: async (prompt) => lib.world.answer(prompt),
    exists: async () => true,
    now: () => (lib.world.clock += 1000),
    model: "test:model",
    atOnce: 1,
  };
}
