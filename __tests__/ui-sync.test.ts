import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { applySync, parseSyncRequest, MAX_VALUE_CHARS, type SyncRequest, type SyncResponse, type UiStore } from "../lib/ui-state.js";
import { changedEntries, createUiSync, hashText, MARKER_KEY } from "../lib/ui-sync.js";

// Two devices reading from one host: what each finds when it opens, what it
// sends, and when a page left open reloads to show what the other did.

const TABS = "paper-reader:open-tabs";
const LAST = "paper-reader:last-session";
const LAYOUT = "paper-reader:layout";
const POSITIONS = "paper-reader:reading-positions:v1";
const CHAT = "paper-reader:workspace-chat:w1";
const json = (value: unknown) => JSON.stringify(value);

function host() {
  const copy: UiStore = { id: "copy-1", rev: 0, keys: {} };
  const requests: SyncRequest[] = [];
  let reachable = true;
  const send = async (request: SyncRequest): Promise<SyncResponse> => {
    if (!reachable) throw new Error("unreachable");
    // As it would cross the wire, and as the route would read it
    const parsed = parseSyncRequest(JSON.parse(JSON.stringify(request)));
    assert.ok(parsed, "the page sent something the route would refuse");
    requests.push(parsed);
    return JSON.parse(JSON.stringify(applySync(copy, parsed).response));
  };
  return {
    copy,
    requests,
    send,
    value: (key: string) => copy.keys[key]?.value ?? null,
    unplug: () => { reachable = false; },
    plug: () => { reachable = true; },
    replace: () => { copy.id = "copy-2"; copy.rev = 0; copy.keys = {}; },
  };
}

// A browser: its storage outlives the page; `open` is one load of the page
function browser(server: ReturnType<typeof host>) {
  const stored = new Map<string, string>();
  let clock = 1_000_000;
  function open(showing: string[] = []) {
    let timers: { run: () => void; at: number }[] = [];
    let reloads = 0;
    const sync = createUiSync({
      storage: {
        get: (key) => stored.get(key) ?? null,
        set: (key, value) => void stored.set(key, value),
        remove: (key) => void stored.delete(key),
        keys: () => [...stored.keys()],
      },
      send: server.send,
      reload: () => { reloads += 1; },
      concerns: (entry) => showing.includes(entry),
      now: () => clock,
      setTimer: (run, ms) => { const timer = { run, at: clock + ms }; timers.push(timer); return timer; },
      clearTimer: (timer) => { timers = timers.filter((t) => t !== timer); },
    });
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
    return {
      sync,
      reloads: () => reloads,
      // The app's own reads and writes, as the storage hook reports them
      read: (key: string) => { sync.noteRead(key); return stored.get(key) ?? null; },
      write: (key: string, value: string) => { stored.set(key, value); sync.noteWrite(key); },
      remove: (key: string) => { stored.delete(key); sync.noteWrite(key); },
      /** Time passes: every timer due by then runs, and what it started finishes */
      async wait(ms = 10_000) {
        const until = clock + ms;
        for (;;) {
          await settle();
          const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
          if (!due) break;
          timers = timers.filter((t) => t !== due);
          clock = Math.max(clock, due.at);
          due.run();
        }
        clock = until;
        await settle();
      },
      async start() {
        await sync.boot();
        sync.mount();
      },
    };
  }
  return { stored, open };
}

describe("a browser opening the reader", () => {
  test("the first one gives the host what it holds", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1", name: "One" }]));
    mac.stored.set(LAST, "p1");
    mac.stored.set("paper-reader:trace", "1");
    mac.stored.set("something-else", "x");
    await mac.open().start();
    assert.equal(server.value(TABS), json([{ id: "p1", name: "One" }]));
    assert.equal(server.value(LAST), "p1");
    assert.deepEqual(Object.keys(server.copy.keys).sort(), [LAST, TABS].sort());
  });

  test("a second, empty one finds the tabs, the open paper and the panels of the first", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]));
    mac.stored.set(LAST, "p2");
    mac.stored.set(LAYOUT, json({ explainOpen: true, explainWidth: 520 }));
    await mac.open().start();

    const ipad = browser(server);
    const page = ipad.open();
    await page.start();
    assert.equal(ipad.stored.get(TABS), mac.stored.get(TABS));
    assert.equal(ipad.stored.get(LAST), "p2");
    assert.equal(ipad.stored.get(LAYOUT), mac.stored.get(LAYOUT));
    assert.equal(page.reloads(), 0);
  });

  test("one that had things of its own does not replace what the host has: its tabs are added, its open paper gives way", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]));
    mac.stored.set(LAST, "p2");
    mac.stored.set(POSITIONS, json({ p2: { scrollTop: 4000, at: 50 } }));
    await mac.open().start();

    const ipad = browser(server);
    ipad.stored.set(TABS, json([{ id: "p9", name: "Tried on the iPad" }]));
    ipad.stored.set(LAST, "p9");
    ipad.stored.set(POSITIONS, json({ p9: { scrollTop: 10, at: 60 }, p2: { scrollTop: 1, at: 5 } }));
    await ipad.open().start();

    const tabs = [{ id: "p1", name: "One" }, { id: "p2", name: "Two" }, { id: "p9", name: "Tried on the iPad" }];
    assert.deepEqual(JSON.parse(server.value(TABS)!), tabs);
    assert.deepEqual(JSON.parse(ipad.stored.get(TABS)!), tabs);
    assert.equal(ipad.stored.get(LAST), "p2");
    assert.deepEqual(JSON.parse(ipad.stored.get(POSITIONS)!), { p2: { scrollTop: 4000, at: 50 }, p9: { scrollTop: 10, at: 60 } });
  });

  test("with the host out of reach it starts on what it holds, and catches up when the host is back", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(LAST, "p1");
    server.unplug();
    const page = mac.open();
    await page.start();
    assert.equal(server.value(LAST), null);
    server.plug();
    await page.wait(120_000);
    assert.equal(server.value(LAST), "p1");
  });

  test("a snapshot restored into the browser behind the app's back is found and sent", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(LAST, "p1");
    await mac.open().start();
    // restore-local-data.html writes storage directly
    mac.stored.set(LAST, "p7");
    mac.stored.set(CHAT, json({ messages: [{ id: "m1", role: "user", content: "restored" }], sessions: {} }));
    await mac.open().start();
    assert.equal(server.value(LAST), "p7");
    assert.equal(JSON.parse(server.value(CHAT)!).messages[0].content, "restored");
  });

  test("something too large for the host stays this browser's, and is not sent", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(CHAT, "x".repeat(MAX_VALUE_CHARS + 1));
    mac.stored.set(LAST, "p1");
    await mac.open().start();
    assert.equal(server.value(CHAT), null);
    assert.equal(server.value(LAST), "p1");
    assert.equal(mac.stored.get(CHAT)!.length, MAX_VALUE_CHARS + 1);
  });
});

describe("what the app writes", () => {
  test("is sent once it has been quiet, the last value of each key, in one request", async () => {
    const server = host();
    const mac = browser(server);
    const page = mac.open();
    await page.start();
    const before = server.requests.length;
    page.write(LAYOUT, json({ explainWidth: 400 }));
    page.write(LAYOUT, json({ explainWidth: 430 }));
    page.write(LAYOUT, json({ explainWidth: 460 }));
    page.write(LAST, "p3");
    assert.equal(server.requests.length, before);
    await page.wait();
    assert.equal(server.requests.length, before + 1);
    assert.equal(server.value(LAYOUT), json({ explainWidth: 460 }));
    assert.equal(server.value(LAST), "p3");
  });

  test("the same value written again is not sent", async () => {
    const server = host();
    const mac = browser(server);
    const page = mac.open();
    await page.start();
    page.write(LAST, "p3");
    await page.wait();
    const before = server.requests.length;
    page.write(LAST, "p3");
    await page.wait();
    assert.equal(server.requests.length, before);
  });

  test("a removal reaches the host, and the next browser to open no longer has the key", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(LAST, "p1");
    const page = mac.open();
    await page.start();
    const ipad = browser(server);
    await ipad.open().start();
    assert.equal(ipad.stored.get(LAST), "p1");
    page.remove(LAST);
    await page.wait();
    assert.equal(server.value(LAST), null);
    await ipad.open().start();
    assert.equal(ipad.stored.has(LAST), false);
  });

  test("goes at once when the page is hidden", async () => {
    const server = host();
    const mac = browser(server);
    const page = mac.open();
    await page.start();
    page.write(LAST, "p4");
    page.sync.leave();
    await page.wait(0);
    assert.equal(server.value(LAST), "p4");
  });

  test("that could not be sent is sent later", async () => {
    const server = host();
    const mac = browser(server);
    const page = mac.open();
    await page.start();
    server.unplug();
    page.write(LAST, "p5");
    await page.wait(5000);
    assert.equal(server.value(LAST), null);
    server.plug();
    await page.wait(120_000);
    assert.equal(server.value(LAST), "p5");
  });

  test("a long conversation still being answered goes up every few seconds, not every second", async () => {
    const server = host();
    const mac = browser(server);
    const page = mac.open();
    await page.start();
    const long = "word ".repeat(40_000);
    const before = server.requests.length;
    for (let second = 0; second < 20; second++) {
      page.write(CHAT, json({ messages: [{ id: "a1", role: "assistant", content: long + second }], sessions: {} }));
      await page.wait(1000);
    }
    await page.wait();
    const sent = server.requests.length - before;
    assert.ok(sent >= 3 && sent <= 6, `${sent} requests in twenty seconds`);
    assert.equal(JSON.parse(server.value(CHAT)!).messages[0].content, long + 19);
  });
});

describe("a page left open while the reader was on another device", () => {
  async function pair() {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1", name: "One" }]));
    mac.stored.set(LAST, "p1");
    mac.stored.set(POSITIONS, json({ p1: { scrollTop: 100, at: 1 } }));
    const macPage = mac.open(["p1", "reader:p1"]);
    await macPage.start();
    // What the Reader reads as it mounts
    macPage.read(TABS); macPage.read(LAST); macPage.read(POSITIONS);
    const ipad = browser(server);
    const ipadPage = ipad.open(["p1", "reader:p1"]);
    await ipadPage.start();
    ipadPage.read(TABS); ipadPage.read(LAST); ipadPage.read(POSITIONS);
    return { server, mac, macPage, ipad, ipadPage };
  }

  test("is not reloaded while it is not looked at, whatever the other device does", async () => {
    const { macPage, ipadPage } = await pair();
    ipadPage.write(TABS, json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]));
    ipadPage.write(LAST, "p2");
    await ipadPage.wait();
    await macPage.wait(600_000);
    assert.equal(macPage.reloads(), 0);
  });

  test("reloads when the reader comes back to it, on the tabs and the paper the other device left", async () => {
    const { mac, macPage, ipadPage } = await pair();
    ipadPage.write(TABS, json([{ id: "p1", name: "One" }, { id: "p2", name: "Two" }]));
    ipadPage.write(LAST, "p2");
    await ipadPage.wait();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 1);
    assert.equal(mac.stored.get(LAST), "p2");
    assert.deepEqual(JSON.parse(mac.stored.get(TABS)!).map((t: { id: string }) => t.id), ["p1", "p2"]);
  });

  test("does not reload when nothing changed elsewhere", async () => {
    const { macPage } = await pair();
    macPage.write(LAYOUT, json({ explainWidth: 500 }));
    await macPage.wait();
    await macPage.sync.comeBack();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 0);
  });

  test("takes in, without reloading, a change to something it never read", async () => {
    const { mac, macPage, ipadPage } = await pair();
    ipadPage.write(CHAT, json({ messages: [{ id: "m1", role: "user", content: "asked in the workspace" }], sessions: {} }));
    await ipadPage.wait();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 0);
    assert.equal(JSON.parse(mac.stored.get(CHAT)!).messages.length, 1);
  });

  test("reloads for where the paper it shows was scrolled to, not for another paper's place", async () => {
    const { mac, macPage, ipadPage } = await pair();
    ipadPage.write(POSITIONS, json({ p1: { scrollTop: 100, at: 1 }, p8: { scrollTop: 900, at: 70 } }));
    await ipadPage.wait();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 0);
    assert.equal(JSON.parse(mac.stored.get(POSITIONS)!).p8.scrollTop, 900);

    ipadPage.write(POSITIONS, json({ p1: { scrollTop: 7000, at: 80 }, p8: { scrollTop: 900, at: 70 } }));
    await ipadPage.wait();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 1);
    assert.equal(JSON.parse(mac.stored.get(POSITIONS)!).p1.scrollTop, 7000);
  });

  test("waits for an answer that is arriving in it, then reloads", async () => {
    const { mac, macPage, ipadPage } = await pair();
    const answered = macPage.sync.hold();
    ipadPage.write(LAST, "p2");
    await ipadPage.wait();
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 0);
    assert.equal(mac.stored.get(LAST), "p1"); // nothing taken in under the answer
    answered();
    await macPage.wait(0);
    assert.equal(macPage.reloads(), 1);
    assert.equal(mac.stored.get(LAST), "p2");
  });

  test("does not wait for what the reader starts on it after coming back", async () => {
    const { macPage, ipadPage } = await pair();
    ipadPage.write(LAST, "p2");
    await ipadPage.wait();
    const back = macPage.sync.comeBack();
    // The first click lands before the host has answered, and queues a save
    macPage.sync.hold();
    await back;
    assert.equal(macPage.reloads(), 1);
  });

  test("a save that followed the answer is waited for as well", async () => {
    const { macPage, ipadPage } = await pair();
    const answered = macPage.sync.hold();
    ipadPage.write(LAST, "p2");
    await ipadPage.wait();
    await macPage.sync.comeBack();
    // The answer ends and its save begins in the same breath
    answered();
    const saved = macPage.sync.hold();
    await macPage.wait(0);
    assert.equal(macPage.reloads(), 0);
    saved();
    await macPage.wait(0);
    assert.equal(macPage.reloads(), 1);
  });
});

describe("a page used without having seen what the other device did", () => {
  test("a conversation both wrote in keeps what each said", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(CHAT, json({ messages: [{ id: "m1", role: "user", content: "first" }], sessions: {} }));
    const macPage = mac.open();
    await macPage.start();
    const ipad = browser(server);
    const ipadPage = ipad.open();
    await ipadPage.start();

    ipadPage.write(CHAT, json({ messages: [{ id: "m1", role: "user", content: "first" }, { id: "b1", role: "user", content: "from the iPad" }], sessions: {} }));
    await ipadPage.wait();
    // The Mac's page, never told, writes on from what it has in memory
    macPage.read(CHAT);
    for (const content of ["from", "from the", "from the Mac"]) {
      macPage.write(CHAT, json({ messages: [{ id: "m1", role: "user", content: "first" }, { id: "a1", role: "user", content }], sessions: {} }));
      await macPage.wait();
    }
    assert.equal(macPage.reloads(), 0);
    assert.deepEqual(JSON.parse(server.value(CHAT)!).messages.map((m: { id: string; content: string }) => [m.id, m.content]), [["m1", "first"], ["b1", "from the iPad"], ["a1", "from the Mac"]]);

    // Back at the Mac: it reloads, and both browsers now hold all of it
    await macPage.sync.comeBack();
    assert.equal(macPage.reloads(), 1);
    await mac.open().start();
    await ipad.open().start();
    assert.equal(mac.stored.get(CHAT), server.value(CHAT));
    assert.equal(ipad.stored.get(CHAT), server.value(CHAT));
  });

  test("where papers were scrolled to is merged entry by entry, and the page's own copy follows", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(POSITIONS, json({ p1: { scrollTop: 100, at: 1 } }));
    const macPage = mac.open(["p1"]);
    await macPage.start();
    const ipad = browser(server);
    const ipadPage = ipad.open(["p2"]);
    await ipadPage.start();
    ipadPage.write(POSITIONS, json({ p1: { scrollTop: 100, at: 1 }, p2: { scrollTop: 800, at: 20 } }));
    await ipadPage.wait();
    macPage.write(POSITIONS, json({ p1: { scrollTop: 450, at: 30 } }));
    await macPage.wait();
    const merged = { p1: { scrollTop: 450, at: 30 }, p2: { scrollTop: 800, at: 20 } };
    assert.deepEqual(JSON.parse(server.value(POSITIONS)!), merged);
    assert.deepEqual(JSON.parse(mac.stored.get(POSITIONS)!), merged);
    assert.equal(macPage.reloads(), 0);
  });

  test("a tab closed there stays closed: the page's change is the reader's latest word", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1" }, { id: "p2" }]));
    const macPage = mac.open();
    await macPage.start();
    const ipad = browser(server);
    const ipadPage = ipad.open();
    await ipadPage.start();
    ipadPage.write(TABS, json([{ id: "p1" }, { id: "p2" }, { id: "p3" }]));
    await ipadPage.wait();
    macPage.write(TABS, json([{ id: "p1" }]));
    await macPage.wait();
    assert.equal(server.value(TABS), json([{ id: "p1" }]));
  });
});

describe("the host's copy lost and begun again", () => {
  test("a browser offers everything it holds, and removes nothing of its own", async () => {
    const server = host();
    const mac = browser(server);
    mac.stored.set(TABS, json([{ id: "p1" }]));
    mac.stored.set(LAST, "p1");
    mac.stored.set(CHAT, json({ messages: [{ id: "m1", role: "user", content: "kept" }], sessions: {} }));
    const page = mac.open();
    await page.start();
    server.replace();
    page.write(LAST, "p2");
    await page.wait();
    assert.equal(server.copy.id, "copy-2");
    assert.equal(server.value(LAST), "p2");
    assert.equal(server.value(TABS), json([{ id: "p1" }]));
    assert.equal(JSON.parse(server.value(CHAT)!).messages[0].content, "kept");
    assert.equal(mac.stored.get(TABS), json([{ id: "p1" }]));
    assert.equal(JSON.parse(mac.stored.get(MARKER_KEY)!).id, "copy-2");
  });
});

describe("telling one text from another", () => {
  test("a hash that differs when the text does, and is the same for the same text", () => {
    assert.equal(hashText("abc"), hashText("abc"));
    assert.notEqual(hashText("abc"), hashText("abd"));
    assert.notEqual(hashText(""), hashText(" "));
    assert.notEqual(hashText("x".repeat(1000)), hashText("x".repeat(1001)));
  });

  test("the entries that differ between two stamped objects", () => {
    const before = json({ a: { at: 1 }, b: { at: 2 }, c: { at: 3 } });
    const after = json({ a: { at: 1 }, b: { at: 9 }, d: { at: 4 } });
    assert.deepEqual(changedEntries(before, after).sort(), ["b", "c", "d"]);
    assert.deepEqual(changedEntries(null, json({ a: 1 })), ["a"]);
    assert.deepEqual(changedEntries("not json", null), []);
  });
});
