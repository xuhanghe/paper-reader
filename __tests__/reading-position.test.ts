import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { loadReadingPosition, readingPlaces, resumeOffset, saveReadingPosition, trim } from "../lib/reading-position.js";

function installStorage() {
  const store = new Map<string, string>();
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = {};
  globals.localStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  };
  return store;
}

describe("reading position", () => {
  let store: ReturnType<typeof installStorage>;
  beforeEach(() => { store = installStorage(); });
  afterEach(() => {
    const globals = globalThis as unknown as Record<string, unknown>;
    delete globals.window; delete globals.localStorage;
  });

  test("a paper resumes where it was left, at the zoom it was left at", () => {
    saveReadingPosition("paper-a", { scrollTop: 4894, scrollLeft: 0, scale: 1.34, page: 4 });
    assert.deepEqual(loadReadingPosition("paper-a"), { scrollTop: 4894, scrollLeft: 0, scale: 1.34, page: 4 });
  });

  test("positions are per paper — one does not leak into another", () => {
    saveReadingPosition("a", { scrollTop: 100, scrollLeft: 0, scale: 1 });
    saveReadingPosition("b", { scrollTop: 900, scrollLeft: 0, scale: 2 });
    assert.equal(loadReadingPosition("a")?.scrollTop, 100);
    assert.equal(loadReadingPosition("b")?.scrollTop, 900);
  });

  test("fit-to-width is stored as a rule, not the number it resolved to", () => {
    // storing the resolved number would freeze the paper at one window size
    saveReadingPosition("a", { scrollTop: 10, scrollLeft: 0, scale: "page-width" });
    assert.equal(loadReadingPosition("a")?.scale, "page-width");
  });

  test("a paper never opened has no position, and no key means no lookup", () => {
    assert.equal(loadReadingPosition("never-seen"), null);
    assert.equal(loadReadingPosition(undefined), null);
  });

  test("reopening the same paper replaces its position rather than stacking", () => {
    saveReadingPosition("a", { scrollTop: 100, scrollLeft: 0, scale: 1 });
    saveReadingPosition("a", { scrollTop: 250, scrollLeft: 0, scale: 1.5 });
    assert.equal(loadReadingPosition("a")?.scrollTop, 250);
    assert.equal(Object.keys(JSON.parse(store.get("paper-reader:reading-positions:v1")!)).length, 1);
  });

  // Zoomed in on the right column of two papers to compare them, switching
  // between them used to come back at the same height but on the left column
  test("which column you were on comes back with how far down", () => {
    saveReadingPosition("a", { scrollTop: 3200, scrollLeft: 540, scale: 1.8, page: 3 });
    assert.equal(loadReadingPosition("a")?.scrollLeft, 540);
  });

  test("a position saved before columns were remembered reads as the left edge", () => {
    store.set("paper-reader:reading-positions:v1", JSON.stringify({ old: { scrollTop: 700, scale: 1.2, at: 1 } }));
    assert.deepEqual(loadReadingPosition("old"), { scrollTop: 700, scrollLeft: 0, scale: 1.2, page: undefined });
  });

  test("corrupt storage reads as no position rather than throwing", () => {
    store.set("paper-reader:reading-positions:v1", "{not json");
    assert.equal(loadReadingPosition("a"), null);
  });

  test("an entry without a usable offset is ignored", () => {
    store.set("paper-reader:reading-positions:v1", JSON.stringify({ a: { scale: 1 } }));
    assert.equal(loadReadingPosition("a"), null);
  });
});

describe("trim", () => {
  test("keeps the most recently read papers when the list grows", () => {
    const all = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`p${i}`, { scrollTop: i, scrollLeft: 0, scale: 1 as const, at: i }])
    );
    const kept = trim(all, 3);
    assert.deepEqual(Object.keys(kept).sort(), ["p2", "p3", "p4"]);
  });

  test("leaves a short list untouched", () => {
    const all = { a: { scrollTop: 1, scrollLeft: 0, scale: 1 as const, at: 1 } };
    assert.deepEqual(trim(all, 3), all);
  });
});

// A paper fitted to the window's width stands taller in a wide window than
// in a narrow one, so an offset taken on one device is a different paragraph
// on another unless it is read against the height it was taken in.
describe("the same place in a paper on another device", () => {
  test("the same window gives the offset back to the pixel", () => {
    assert.equal(resumeOffset({ scrollTop: 12_345, height: 40_000 }, 40_000), 12_345);
    assert.equal(resumeOffset({ scrollTop: 12_345, height: 40_000 }, 40_100), 12_345);
  });

  test("a narrower window, where the paper is shorter, gives the same way down it", () => {
    assert.equal(resumeOffset({ scrollTop: 10_000, height: 40_000 }, 30_000), 7_500);
    assert.equal(resumeOffset({ scrollTop: 10_000, height: 40_000 }, 50_000), 12_500);
  });

  test("a position saved before heights were kept is used as it is", () => {
    assert.equal(resumeOffset({ scrollTop: 10_000 }, 30_000), 10_000);
    assert.equal(resumeOffset({ scrollTop: 10_000, height: 40_000 }, 0), 10_000);
  });
});

describe("where reading stopped, as the host reads it off what the browsers keep", () => {
  test("each paper's page and when; read in the Workspace it is the same paper, and the later place stands", () => {
    const places = readingPlaces({
      LARCH001: { scrollTop: 900, scrollLeft: 0, scale: "page-width", page: 7, at: 2000 },
      "workspace:LARCH001": { scrollTop: 100, scrollLeft: 0, scale: 1, page: 2, at: 1000 },
      "workspace:FINCH002": { scrollTop: 100, scrollLeft: 0, scale: 1, page: 3, at: 3000 },
      FINCH002: { scrollTop: 0, scrollLeft: 0, scale: 1, at: 500 },
    });
    assert.deepEqual([...places], [["LARCH001", { at: 2000, page: 7 }], ["FINCH002", { at: 3000, page: 3 }]]);
  });

  test("an entry with no time, and anything that is not the stored value, gives nothing", () => {
    assert.equal(readingPlaces({ A: { scrollTop: 5 }, B: null, C: { at: "yesterday" } }).size, 0);
    assert.equal(readingPlaces(null).size, 0);
    assert.equal(readingPlaces("[]").size, 0);
    assert.deepEqual([...readingPlaces({ A: { at: 10, page: 0 } })], [["A", { at: 10 }]]);
  });
});
