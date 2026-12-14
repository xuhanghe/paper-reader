import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildIsStale, hostPath, ownerNamed, runningServer, zoteroCandidates, zoteroLaunch } from "../scripts/launcher.mjs";

// What the launcher behind ./start, start.cmd and the Windows shortcut
// decides before starting anything: is the reader already up, and where is
// Zotero and how is it started.

describe("the reader already running", () => {
  const withLock = (lock: unknown, check: (root: string) => void) => {
    const root = mkdtempSync(path.join(tmpdir(), "launcher-"));
    try {
      if (lock !== undefined) {
        mkdirSync(path.join(root, ".next", "dev"), { recursive: true });
        writeFileSync(path.join(root, ".next", "dev", "lock"), typeof lock === "string" ? lock : JSON.stringify(lock));
      }
      check(root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("its dev server's lock, with a live process, gives the URL to open", () => {
    withLock({ pid: 4242, port: 3001, appUrl: "http://localhost:3001" }, (root) => {
      assert.equal(runningServer(root, (pid: number) => pid === 4242), "http://localhost:3001");
    });
  });

  test("a lock left by a server that is gone, a broken lock, or none: start one", () => {
    withLock({ pid: 4242, appUrl: "http://localhost:3000" }, (root) => assert.equal(runningServer(root, () => false), null));
    withLock("{not json", (root) => assert.equal(runningServer(root, () => true), null));
    withLock(undefined, (root) => assert.equal(runningServer(root, () => true), null));
  });

  test("this very process counts as alive by default", () => {
    withLock({ pid: process.pid, appUrl: "http://localhost:3000" }, (root) => assert.equal(runningServer(root), "http://localhost:3000"));
  });
});

describe("Zotero", () => {
  test("on Windows, where its installer puts it", () => {
    const env = { ProgramFiles: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
    assert.deepEqual(zoteroCandidates("win32", env, "C:\\Users\\me"), [
      path.join("C:\\Program Files", "Zotero", "zotero.exe"),
      path.join("C:\\Program Files (x86)", "Zotero", "zotero.exe"),
      path.join("C:\\Users\\me\\AppData\\Local", "Zotero", "zotero.exe"),
    ]);
    assert.deepEqual(zoteroLaunch("C:\\Program Files\\Zotero\\zotero.exe", "win32"), ["C:\\Program Files\\Zotero\\zotero.exe", []]);
  });

  test("on macOS, the app, started behind the browser", () => {
    assert.deepEqual(zoteroCandidates("darwin", {}, "/Users/me"), ["/Applications/Zotero.app", "/Users/me/Applications/Zotero.app"]);
    assert.deepEqual(zoteroLaunch("/Applications/Zotero.app", "darwin"), ["open", ["-g", "-a", "/Applications/Zotero.app"]]);
  });

  test("elsewhere it is left to the setup assistant", () => {
    assert.deepEqual(zoteroCandidates("linux", {}, "/home/me"), []);
  });
});

// ./host: the reader served to its owner's other devices. It names the owner
// before it serves anything, and rebuilds when the sources have moved on.

describe("a hosted reader names its owner first", () => {
  test("from the environment, or from .env.local", () => {
    assert.equal(ownerNamed({ PAPER_READER_ALLOWED_LOGINS: "owner@example.com" }), true);
    assert.equal(ownerNamed({}, "ZOTERO_API_KEY=abc\nPAPER_READER_ALLOWED_LOGINS=owner@example.com\n"), true);
    assert.equal(ownerNamed({}, 'PAPER_READER_ALLOWED_LOGINS="owner@example.com"'), true);
  });

  test("an empty or commented-out setting names nobody", () => {
    assert.equal(ownerNamed({}), false);
    assert.equal(ownerNamed({ PAPER_READER_ALLOWED_LOGINS: "  " }, ""), false);
    assert.equal(ownerNamed({}, "PAPER_READER_ALLOWED_LOGINS=\nZOTERO_API_KEY=abc"), false);
    assert.equal(ownerNamed({}, "# PAPER_READER_ALLOWED_LOGINS=owner@example.com"), false);
    assert.equal(ownerNamed({}, 'PAPER_READER_ALLOWED_LOGINS=""'), false);
  });
});

describe("a service's bare PATH", () => {
  test("gains the places Node and the agents install to, once, when they exist", () => {
    const exists = (dir: string) => dir === "/home/me/.local/bin" || dir === "/opt/homebrew/bin";
    assert.equal(hostPath({ PATH: "/usr/bin:/bin" }, "/home/me", exists), "/usr/bin:/bin:/opt/homebrew/bin:/home/me/.local/bin");
    assert.equal(hostPath({ PATH: "/home/me/.local/bin:/usr/bin" }, "/home/me", exists), "/home/me/.local/bin:/usr/bin:/opt/homebrew/bin");
    assert.equal(hostPath({}, "/home/me", () => false), "");
  });
});

describe("a build behind its sources", () => {
  const project = (check: (root: string, touch: (file: string, at: number) => void) => void) => {
    const root = mkdtempSync(path.join(tmpdir(), "host-"));
    const touch = (file: string, at: number) => {
      const full = path.join(root, file);
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, "");
      utimesSync(full, at, at);
    };
    try {
      check(root, touch);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("no build at all", () => {
    project((root, touch) => {
      touch("app/page.tsx", 1000);
      assert.equal(buildIsStale(root), true);
    });
  });

  test("a build newer than everything it is made from is kept", () => {
    project((root, touch) => {
      touch("app/page.tsx", 1000);
      touch("lib/deep/inside/thing.ts", 1500);
      touch("proxy.ts", 1200);
      touch(".next/BUILD_ID", 2000);
      assert.equal(buildIsStale(root), false);
    });
  });

  test("a source changed since, however deep, or the gate in front of everything", () => {
    project((root, touch) => {
      touch("app/page.tsx", 1000);
      touch(".next/BUILD_ID", 2000);
      touch("lib/deep/inside/thing.ts", 3000);
      assert.equal(buildIsStale(root), true);
    });
    project((root, touch) => {
      touch(".next/BUILD_ID", 2000);
      touch("proxy.ts", 3000);
      assert.equal(buildIsStale(root), true);
    });
  });

  test("what the reader writes while it runs does not count", () => {
    project((root, touch) => {
      touch("app/page.tsx", 1000);
      touch(".next/BUILD_ID", 2000);
      touch(".paper-reader-sessions/ABCD1234/state.json", 3000);
      touch(".env.local", 3000);
      assert.equal(buildIsStale(root), false);
    });
  });
});
