import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applySync, isSharedKey, kindOf, parseSyncRequest, resolveConflict, MAX_VALUE_CHARS, type UiStore } from "../lib/ui-state.js";
import { createUiStateStore } from "../lib/ui-state-store.js";

// The host's copy of how the reader was left: which keys are in it, and what
// is kept when two pages changed one without having seen each other.

const TABS = "paper-reader:open-tabs";
const LAST = "paper-reader:last-session";
const POSITIONS = "paper-reader:reading-positions:v1";
const CHAT = "paper-reader:workspace-chat:w1";

const store = (): UiStore => ({ id: "copy-1", rev: 0, keys: {} });
const json = (value: unknown) => JSON.stringify(value);

describe("which keys the host keeps", () => {
  test("the app's own, but not a browser's private ones or anyone else's", () => {
    assert.equal(isSharedKey("paper-reader:open-tabs"), true);
    assert.equal(isSharedKey("paper-reader:workspace-chat:abc"), true);
    assert.equal(isSharedKey("paper-reader:layout"), true);
    assert.equal(isSharedKey("paper-reader:trace"), false);
    assert.equal(isSharedKey("paper-reader:custom-api"), false);
    assert.equal(isSharedKey("paper-reader-sync:v1"), false);
    assert.equal(isSharedKey("pr-debug-bands"), false);
    assert.equal(isSharedKey("paper-reader:" + "x".repeat(400)), false);
    assert.equal(isSharedKey(42), false);
  });

  test("what kind of thing each is", () => {
    assert.equal(kindOf(POSITIONS), "entries");
    assert.equal(kindOf("paper-reader:drafts:v1"), "entries");
    assert.equal(kindOf(TABS), "list");
    assert.equal(kindOf("paper-reader:workspace-docs:v1:w1"), "list");
    assert.equal(kindOf(CHAT), "chat");
    assert.equal(kindOf(LAST), "plain");
    assert.equal(kindOf("paper-reader:layout"), "plain");
  });
});

describe("two versions of a key neither page had seen the other's of", () => {
  const live = { seen: true, live: true };
  const found = { seen: true, live: false };
  const firstVisit = { seen: false, live: false };

  test("stamped entries: the newer of each is kept, and nothing either had is dropped", () => {
    const stored = json({ A: { scrollTop: 100, at: 10 }, B: { scrollTop: 5, at: 30 } });
    const incoming = json({ A: { scrollTop: 900, at: 20 }, B: { scrollTop: 1, at: 5 }, C: { scrollTop: 7, at: 1 } });
    for (const page of [live, found, firstVisit]) {
      assert.deepEqual(JSON.parse(resolveConflict(POSITIONS, stored, incoming, page)), {
        A: { scrollTop: 900, at: 20 },
        B: { scrollTop: 5, at: 30 },
        C: { scrollTop: 7, at: 1 },
      });
    }
  });

  test("a conversation: what each page said is kept, the other's first", () => {
    const stored = json({ messages: [{ id: "m1", role: "user", content: "q" }, { id: "b1", role: "user", content: "from the iPad" }], sessions: { claude: "s-1" } });
    const incoming = json({ messages: [{ id: "m1", role: "user", content: "q" }, { id: "a1", role: "user", content: "from the Mac" }, { id: "a2", role: "assistant", content: "arriving…" }], sessions: { codex: "s-2" } });
    const kept = JSON.parse(resolveConflict(CHAT, stored, incoming, live));
    assert.deepEqual(kept.messages.map((m: { id: string }) => m.id), ["m1", "b1", "a1", "a2"]);
    assert.deepEqual(kept.sessions, { claude: "s-1", codex: "s-2" });
  });

  test("a conversation: an answer that went on arriving replaces its earlier self, in place", () => {
    const stored = json({ messages: [{ id: "a1", role: "assistant", content: "half" }, { id: "b1", role: "user", content: "x" }], sessions: {} });
    const incoming = json({ messages: [{ id: "a1", role: "assistant", content: "half and the rest" }], sessions: {} });
    const kept = JSON.parse(resolveConflict(CHAT, stored, incoming, live));
    assert.deepEqual(kept.messages, [{ id: "a1", role: "assistant", content: "half and the rest" }, { id: "b1", role: "user", content: "x" }]);
  });

  test("a list: a live change is the reader's latest word, so a closed tab stays closed", () => {
    const stored = json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]);
    const incoming = json([{ id: "p1", name: "One" }]);
    assert.equal(resolveConflict(TABS, stored, incoming, live), incoming);
  });

  test("a list: anything older than that is united with what is kept, the kept order first", () => {
    const stored = json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]);
    const incoming = json([{ id: "p3", name: "Three" }, { id: "p1", name: "One, renamed here" }]);
    const united = [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }, { id: "p3", name: "Three" }];
    assert.deepEqual(JSON.parse(resolveConflict(TABS, stored, incoming, found)), united);
    assert.deepEqual(JSON.parse(resolveConflict(TABS, stored, incoming, firstVisit)), united);
  });

  test("a single value: only a live change replaces what the host has", () => {
    assert.equal(resolveConflict(LAST, "PAPER-A", "PAPER-B", live), "PAPER-B");
    assert.equal(resolveConflict(LAST, "PAPER-A", "PAPER-B", found), "PAPER-A");
    assert.equal(resolveConflict(LAST, "PAPER-A", "PAPER-B", firstVisit), "PAPER-A");
  });

  test("text that is not what its kind should be is treated as a single value", () => {
    assert.equal(resolveConflict(POSITIONS, "not json", json({ A: { at: 1 } }), live), json({ A: { at: 1 } }));
    assert.equal(resolveConflict(CHAT, json({ messages: [] }), "garbage", found), json({ messages: [] }));
    assert.equal(resolveConflict(TABS, json({ not: "a list" }), json([{ id: "p1" }]), firstVisit), json({ not: "a list" }));
  });
});

describe("an exchange with the host's copy", () => {
  test("a change made on what the page had seen is kept as sent", () => {
    const copy = store();
    const first = applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    assert.deepEqual(first.response.results[LAST], { rev: 1 });
    assert.equal(first.changed, true);
    const second = applySync(copy, { changes: [{ key: LAST, value: "B", base: 1, live: true }] });
    assert.deepEqual(second.response.results[LAST], { rev: 2 });
    assert.deepEqual(copy.keys[LAST], { rev: 2, value: "B" });
  });

  test("the same text again changes nothing and writes nothing", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    const again = applySync(copy, { changes: [{ key: LAST, value: "A", base: 1 }] });
    assert.equal(again.changed, false);
    assert.deepEqual(again.response.results[LAST], { rev: 1 });
    assert.equal(copy.rev, 1);
  });

  test("a change made without seeing the kept version is settled, and the page is told what was kept", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    const stale = applySync(copy, { changes: [{ key: LAST, value: "B", base: 0 }] });
    assert.deepEqual(stale.response.results[LAST], { rev: 1, value: "A" });
    assert.equal(stale.changed, false);
  });

  test("a removal is kept, whoever else had changed the key", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    applySync(copy, { changes: [{ key: LAST, value: "B", base: 1, live: true }] });
    const gone = applySync(copy, { changes: [{ key: LAST, value: null, base: 1, live: true }] });
    assert.deepEqual(gone.response.results[LAST], { rev: 0 });
    assert.equal(LAST in copy.keys, false);
  });

  test("asking what differs: what the page lacks, holds an old version of, or holds that is gone", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }, { key: TABS, value: "[]", base: 0 }, { key: "paper-reader:layout", value: "{}", base: 0 }] });
    const { response } = applySync(copy, { have: { [LAST]: 1, [TABS]: 0, "paper-reader:setup-seen": 9 } });
    assert.deepEqual(Object.keys(response.values!).sort(), ["paper-reader:layout", TABS].sort());
    assert.deepEqual(response.values![TABS], { rev: 2, value: "[]" });
    assert.deepEqual(response.gone, ["paper-reader:setup-seen"]);
  });

  test("a key the page changed in the same breath is answered once, in its result", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    const { response } = applySync(copy, { have: { [LAST]: 1 }, changes: [{ key: LAST, value: "B", base: 1, live: true }] });
    assert.deepEqual(response.values, {});
    assert.deepEqual(response.gone, []);
  });

  test("a page that last spoke to another copy is told so, and nothing it sent is applied", () => {
    const copy = store();
    applySync(copy, { changes: [{ key: LAST, value: "A", base: 0 }] });
    const { response, changed } = applySync(copy, { id: "an-older-copy", have: { [TABS]: 4 }, changes: [{ key: LAST, value: null, base: 7 }] });
    assert.equal(response.reset, true);
    assert.equal(response.id, "copy-1");
    assert.equal(changed, false);
    assert.deepEqual(copy.keys[LAST], { rev: 1, value: "A" });
  });
});

describe("what a page may send", () => {
  test("a well-formed exchange", () => {
    assert.deepEqual(parseSyncRequest({ id: "copy-1", have: { [LAST]: 3 }, changes: [{ key: TABS, value: "[]", base: 2, live: true }, { key: LAST, value: null, base: 3 }] }), {
      id: "copy-1",
      have: { [LAST]: 3 },
      changes: [{ key: TABS, value: "[]", base: 2, live: true }, { key: LAST, value: null, base: 3, live: false }],
    });
    assert.deepEqual(parseSyncRequest({}), {});
  });

  test("nothing else", () => {
    assert.equal(parseSyncRequest(null), null);
    assert.equal(parseSyncRequest([]), null);
    assert.equal(parseSyncRequest({ id: 7 }), null);
    assert.equal(parseSyncRequest({ have: { "not-ours": 1 } }), null);
    assert.equal(parseSyncRequest({ have: { [LAST]: -1 } }), null);
    assert.equal(parseSyncRequest({ changes: "all of it" }), null);
    assert.equal(parseSyncRequest({ changes: [{ key: "paper-reader:trace", value: "1", base: 0 }] }), null);
    assert.equal(parseSyncRequest({ changes: [{ key: LAST, value: 5, base: 0 }] }), null);
    assert.equal(parseSyncRequest({ changes: [{ key: LAST, value: "A", base: 1.5 }] }), null);
    assert.equal(parseSyncRequest({ changes: [{ key: LAST, value: "A", base: 0 }, { key: LAST, value: "B", base: 0 }] }), null);
    assert.equal(parseSyncRequest({ changes: [{ key: LAST, value: "x".repeat(MAX_VALUE_CHARS + 1), base: 0 }] }), null);
  });
});

describe("the file the copy is kept in", () => {
  const dir = () => mkdtempSync(path.join(tmpdir(), "ui-state-"));

  test("what one run of the server kept, the next one has", async () => {
    const folder = dir();
    const first = createUiStateStore(folder);
    const kept = await first.sync({ changes: [{ key: LAST, value: "A", base: 0 }] });
    const second = createUiStateStore(folder);
    const read = await second.sync({ have: {} });
    assert.equal(read.id, kept.id);
    assert.deepEqual(read.values, { [LAST]: { rev: 1, value: "A" } });
  });

  test("exchanges arriving together are applied one after another", async () => {
    const copy = createUiStateStore(dir());
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => copy.sync({ changes: [{ key: `paper-reader:k${i}`, value: String(i), base: 0 }] })));
    assert.deepEqual(answers.map((a) => a.rev).sort((a, b) => a - b), Array.from({ length: 20 }, (_, i) => i + 1));
    const all = await copy.sync({ have: {} });
    assert.equal(Object.keys(all.values!).length, 20);
  });

  test("nothing is written when nothing changed", async () => {
    const folder = dir();
    const copy = createUiStateStore(folder);
    await copy.sync({ have: {} });
    assert.deepEqual(readdirSync(folder), []);
  });

  test("a file that cannot be read is set aside, not written over, and the copy starts again under a new name", async () => {
    const folder = dir();
    writeFileSync(path.join(folder, "ui-state.json"), "{ half a file");
    const copy = createUiStateStore(folder, () => new Date("2026-12-13T12:00:00Z"));
    const answer = await copy.sync({ id: "the-old-copy", changes: [{ key: LAST, value: "A", base: 3 }] });
    assert.equal(answer.reset, true);
    const aside = readdirSync(folder).filter((name) => name.startsWith("ui-state.unreadable-"));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(path.join(folder, aside[0]), "utf8"), "{ half a file");
  });

  test("the file as it stood before each day's first change is kept, a week of them", async () => {
    const folder = dir();
    let today = new Date("2026-12-01T09:00:00Z");
    const copy = createUiStateStore(folder, () => today);
    await copy.sync({ changes: [{ key: LAST, value: "day 1", base: 0 }] });
    for (let day = 2; day <= 10; day++) {
      today = new Date(`2026-12-${String(day).padStart(2, "0")}T09:00:00Z`);
      await copy.sync({ changes: [{ key: LAST, value: `day ${day}`, base: day - 1, live: true }] });
      await copy.sync({ changes: [{ key: TABS, value: `[${day}]`, base: 0 }] });
    }
    const copies = readdirSync(folder).filter((name) => name.startsWith("ui-state.before-")).sort();
    assert.equal(copies.length, 7);
    assert.equal(copies[copies.length - 1], "ui-state.before-2026-12-10.json");
    // Before the 10th's first change the paper was the 9th's
    assert.equal(JSON.parse(readFileSync(path.join(folder, copies[copies.length - 1]), "utf8")).keys[LAST].value, "day 9");
  });
});
