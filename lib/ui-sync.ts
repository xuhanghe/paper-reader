// The page's side of the host's copy of how the reader was left (lib/ui-state
// has what that is and the rules of it).
//
// The app goes on reading and writing localStorage exactly as it always has.
// This sits underneath. Before the app starts it brings the browser's copy
// level with the host's; from then on it sends each key the app writes.
//
// The app reads its state once, as it mounts. So a page learns what another
// device did at the one moment that is both safe and wanted: when the reader
// comes back to it — the tab shown again, the window focused, a first touch
// after a while away. It then takes the changes in and, if any of them is
// something it has on screen or in memory, reloads. A page in use is never
// reloaded under the reader's hands, and never while an answer is arriving.
// What it writes meanwhile is settled by the host against what it had not
// seen (resolveConflict).
//
// Beside the app's keys it keeps one of its own, the marker: for every shared
// key, the version of the host's it holds and a hash of the text at that
// version. A key whose text no longer matches its hash was changed here and
// not yet sent, however that came about — the app, another tab, a restored
// snapshot — so nothing has to remember to say so.
import { isSharedKey, kindOf, MAX_VALUE_CHARS, SESSION_SAVES_KEY, type Change, type SyncRequest, type SyncResponse } from "@/lib/ui-state";

export const MARKER_KEY = "paper-reader-sync:v1";

type Marker = { id: string; keys: Record<string, [rev: number, hash: string]> };

// A write is sent once the app has been quiet this long, so a drag or a
// scroll is one request, not one per frame
const PUSH_DELAY_MS = 1500;
// After sending something large — a long conversation, while its answer is
// still being written — the next send waits, rather than the same megabyte
// going up the line every second
const LARGE_PUSH_CHARS = 100_000;
const LARGE_PUSH_REST_MS = 5000;
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 60_000;

/** cyrb53 over the text, with its length: cheap enough for megabytes, and a clash would need both to agree. */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}.${text.length.toString(36)}`;
}

// The names of the entries that differ between two versions of a stamped
// object — a paper's reading position, a box's draft
export function changedEntries(before: string | null, after: string | null): string[] {
  const read = (text: string | null): Record<string, unknown> => {
    try {
      const value = JSON.parse(text || "null");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  };
  const a = read(before);
  const b = read(after);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => JSON.stringify(a[name]) !== JSON.stringify(b[name]));
}

// The browser's storage, underneath the hook that watches the app's use of it
export type SyncStorage = {
  get: (key: string) => string | null;
  /** May throw: the browser's quota */
  set: (key: string, value: string) => void;
  remove: (key: string) => void;
  keys: () => string[];
};

export type SyncDeps = {
  storage: SyncStorage;
  /** `leaving`: the page is being hidden or closed, and the request should outlive it if it can */
  send: (request: SyncRequest, opts: { leaving: boolean }) => Promise<SyncResponse>;
  reload: () => void;
  /** Whether an entry of that name — a paper's id, "reader:<paper>", "workspace:<id>" — is of what this page is showing */
  concerns: (entry: string) => boolean;
  now: () => number;
  setTimer: (run: () => void, ms: number) => unknown;
  clearTimer: (timer: unknown) => void;
};

export type UiSync = ReturnType<typeof createUiSync>;

export function createUiSync(deps: SyncDeps) {
  const { storage } = deps;
  // Keys written since they were last sent → whether the app wrote them on
  // this page (a live change), or they were found unsent
  const unsent = new Map<string, boolean>();
  // Keys the app has read or written since it mounted: what it may be
  // holding in memory, and so what a change from elsewhere makes stale
  const held = new Set<string>();
  let mounted = false;
  // What is under way that a reload would cut short, each numbered in the
  // order it began (see hold)
  const holds = new Set<number>();
  let holdCount = 0;
  let reloadWanted = false;
  let reloading = false;
  let running: Promise<void> | null = null;
  let again: { pull: boolean } | null = null;
  let timer: unknown = null;
  let restUntil = 0;
  let failures = 0;

  function readMarker(): Marker {
    try {
      const value = JSON.parse(storage.get(MARKER_KEY) || "null") as Marker | null;
      if (value && typeof value.id === "string" && value.keys && typeof value.keys === "object") return value;
    } catch {
      // unreadable: as if this browser had never spoken to the host
    }
    return { id: "", keys: {} };
  }

  function writeMarker(marker: Marker) {
    try {
      storage.set(MARKER_KEY, JSON.stringify(marker));
    } catch {
      // without it the next start sends everything again, which is only slow
    }
  }

  // The host's version of a key, into the browser's copy; false when the
  // browser would not take it
  function put(key: string, value: string | null): boolean {
    try {
      if (value === null) storage.remove(key);
      else storage.set(key, value);
      return true;
    } catch {
      return false;
    }
  }

  // Whether a key's change elsewhere is something this page shows or holds
  function shows(key: string, before: string | null, after: string | null): boolean {
    if (kindOf(key) === "entries") return changedEntries(before, after).some(deps.concerns);
    return held.has(key);
  }

  function schedule() {
    if (timer !== null || running || reloading) return;
    const wait = Math.max(PUSH_DELAY_MS, restUntil - deps.now());
    timer = deps.setTimer(() => {
      timer = null;
      void run({ pull: false });
    }, wait);
  }

  function retryLater(pull: boolean) {
    if (timer !== null) deps.clearTimer(timer);
    const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(failures, 10));
    timer = deps.setTimer(() => {
      timer = null;
      void run({ pull });
    }, wait);
  }

  // One exchange with the host. `scan`: look at every key rather than only
  // the ones the app was seen writing — at startup, when nothing was seen.
  // `pull`: also ask what others changed, and take it in.
  // `upTo`: only what was under way by then holds a reload back (see comeBack).
  async function exchange(opts: { pull: boolean; scan: boolean; leaving: boolean; upTo: number }, afterReset = false): Promise<void> {
    const heldBack = () => [...holds].some((n) => n <= opts.upTo);
    const marker = readMarker();
    const candidates = opts.scan
      ? new Map([...storage.keys().filter(isSharedKey), ...Object.keys(marker.keys)].map((key) => [key, unsent.get(key) ?? false]))
      : new Map(unsent);
    for (const key of candidates.keys()) unsent.delete(key);

    const changes: Change[] = [];
    const hashes = new Map<string, string>();
    for (const [key, live] of candidates) {
      const value = storage.get(key);
      const known = marker.keys[key];
      if (value === null) {
        if (known) changes.push({ key, value: null, base: known[0], live });
        continue;
      }
      if (value.length > MAX_VALUE_CHARS) continue; // more than the host keeps; it stays this browser's
      const hash = hashText(value);
      if (known && known[1] === hash) continue;
      hashes.set(key, hash);
      changes.push({ key, value, base: known ? known[0] : 0, live });
    }
    if (!changes.length && !opts.pull) return;

    const request: SyncRequest = { changes };
    if (marker.id) request.id = marker.id;
    if (opts.pull) request.have = Object.fromEntries(Object.entries(marker.keys).map(([key, [rev]]) => [key, rev]));

    const putBack = () => { for (const change of changes) if (!unsent.has(change.key)) unsent.set(change.key, change.live === true); };
    let response: SyncResponse;
    try {
      response = await deps.send(request, { leaving: opts.leaving });
    } catch {
      putBack();
      failures += 1;
      if (!opts.leaving) retryLater(opts.pull);
      return;
    }
    failures = 0;
    const sentChars = changes.reduce((sum, change) => sum + (change.value?.length ?? 0), 0);
    if (sentChars > LARGE_PUSH_CHARS) restUntil = deps.now() + LARGE_PUSH_REST_MS;

    if (response.reset) {
      // Another copy than the one this browser knew: nothing it holds has
      // been seen by this one, so all of it is offered, as on a first visit
      if (afterReset) return;
      writeMarker({ id: response.id, keys: {} });
      return exchange({ pull: true, scan: true, leaving: false, upTo: opts.upTo }, true);
    }

    // Read again: another tab of this browser may have settled keys meanwhile
    const next = readMarker();
    next.id = response.id;
    let stale = false;

    for (const change of changes) {
      const result = response.results[change.key];
      if (!result) continue;
      if (!("value" in result)) {
        // Kept as sent
        if (change.value === null) delete next.keys[change.key];
        else next.keys[change.key] = [result.rev, hashes.get(change.key)!];
        continue;
      }
      // The host kept something else: another page had changed the key, and
      // what this page holds in memory was made without that. Stamped entries
      // are re-read from storage on every write, so the browser's copy can
      // simply be replaced. Anything else, once the app is running, stays as
      // it is — still marked as unseen, so the host goes on settling what
      // this page sends — until the page is next reloaded.
      const kept = result.value ?? null;
      if (mounted && kindOf(change.key) !== "entries") {
        stale = true;
        continue;
      }
      if (storage.get(change.key) !== change.value) {
        if (!unsent.has(change.key)) unsent.set(change.key, change.live === true); // written again meanwhile
        continue;
      }
      if (!put(change.key, kept)) continue;
      if (kept === null) delete next.keys[change.key];
      else next.keys[change.key] = [result.rev, hashText(kept)];
    }

    let shown = stale && opts.pull;
    if (response.values && response.gone) {
      const others: [string, string | null, number][] = [
        ...Object.entries(response.values).map(([key, kept]): [string, string, number] => [key, kept.value, kept.rev]),
        ...response.gone.map((key): [string, null, number] => [key, null, 0]),
      ];
      if (others.length && mounted && heldBack()) {
        // An answer is arriving here: what others changed waits for it
        reloadWanted = true;
      } else {
        for (const [key, value, rev] of others) {
          if (unsent.has(key) || !isSharedKey(key)) continue; // written here meanwhile: sent next, settled then
          const before = storage.get(key);
          if (before === value) {
            if (value === null) delete next.keys[key];
            else next.keys[key] = [rev, hashText(value)];
            continue;
          }
          if (mounted && shows(key, before, value)) shown = true;
          if (!put(key, value)) continue;
          if (value === null) delete next.keys[key];
          else next.keys[key] = [rev, hashText(value)];
        }
      }
    }
    writeMarker(next);
    if (!mounted || !shown || reloading) return;
    if (heldBack()) {
      reloadWanted = true;
      return;
    }
    reloading = true;
    deps.reload();
  }

  function run(opts: { pull: boolean; scan?: boolean; leaving?: boolean; upTo?: number }): Promise<void> {
    if (reloading) return Promise.resolve();
    if (running) {
      again = { pull: (again?.pull ?? false) || opts.pull };
      return running;
    }
    if (timer !== null) {
      deps.clearTimer(timer);
      timer = null;
    }
    running = exchange({ pull: opts.pull, scan: opts.scan ?? false, leaving: opts.leaving ?? false, upTo: opts.upTo ?? Infinity })
      .catch(() => {})
      .then(() => {
        running = null;
        const more = again;
        again = null;
        if (reloading || timer !== null) return;
        if (more?.pull) void run({ pull: true });
        else if (more || unsent.size) schedule();
      });
    return running;
  }

  return {
    /** Before the app starts: this browser's copy and the host's are made level. Nothing reloads. */
    boot: () => run({ pull: true, scan: true }),
    /** The app is on screen from here on, holding what it read. */
    mount() {
      mounted = true;
    },
    /** The app read `key`: it may be holding it. */
    noteRead(key: string) {
      if (mounted) held.add(key);
    },
    /** The app wrote or removed `key`. */
    noteWrite(key: string) {
      held.add(key);
      unsent.set(key, true);
      schedule();
    },
    /**
     * The reader is back at this page: what others changed is taken in, and
     * shown by a reload if it shows. An answer already arriving is waited
     * for. Whatever the reader starts on the stale page after this moment is
     * not — it was made without what the other device did, and saving it
     * would put the older state back over the newer.
     */
    comeBack: () => run({ pull: true, upTo: holdCount }),
    /** The page is being hidden or closed: what is unsent goes now. */
    leave() {
      if (unsent.size) void run({ pull: false, leaving: true });
    },
    /** Something is under way that a reload would cut short. Returns the release. */
    hold(): () => void {
      const n = ++holdCount;
      holds.add(n);
      return () => {
        if (!holds.delete(n)) return;
        if (holds.size === 0 && reloadWanted) {
          reloadWanted = false;
          void run({ pull: true });
        }
      };
    },
  };
}

// ── In the browser ───────────────────────────────────────────────────

// How long the app waits for the host before starting on what this browser
// already holds; the exchange carries on behind it
const BOOT_WAIT_MS = 5000;
// No touch or key for this long, and the next one counts as coming back
const AWAY_MS = 60_000;
// Coming back twice in quick succession — shown, then focused — asks once
const COME_BACK_GAP_MS = 3000;
const RELOADED_AT_KEY = "paper-reader-sync:reloaded-at";
const RELOAD_GAP_MS = 4000;
const KEEPALIVE_MAX_CHARS = 60_000;

let engine: UiSync | null = null;
let started: Promise<void> | null = null;

async function send(request: SyncRequest, opts: { leaving: boolean }): Promise<SyncResponse> {
  const body = JSON.stringify(request);
  const response = await fetch("/api/ui-state", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    cache: "no-store",
    // A request a closing page may leave behind it; browsers allow only small ones
    keepalive: opts.leaving && body.length < KEEPALIVE_MAX_CHARS,
  });
  if (!response.ok) throw new Error(`The host answered ${response.status}`);
  return (await response.json()) as SyncResponse;
}

// A reload that at once found more to reload for would be a loop; two in a
// few seconds is never the reader moving between devices. The second waits.
function reloadOnce() {
  try {
    const since = Date.now() - Number(sessionStorage.getItem(RELOADED_AT_KEY) || 0);
    if (since < RELOAD_GAP_MS) {
      window.setTimeout(reloadOnce, RELOAD_GAP_MS - since);
      return;
    }
    sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  } catch {
    // no sessionStorage: reload anyway
  }
  window.location.reload();
}

async function begin(): Promise<void> {
  let local: Storage;
  try {
    local = window.localStorage;
    local.getItem(MARKER_KEY);
  } catch {
    return; // storage is blocked: the app keeps nothing either
  }
  // Every read and write the app makes goes through these three. Watching
  // them here is what lets twenty call sites stay as they are, and covers
  // the next one written.
  const proto = Object.getPrototypeOf(local) as Storage;
  const rawGet = proto.getItem;
  const rawSet = proto.setItem;
  const rawRemove = proto.removeItem;
  const get = (key: string) => rawGet.call(local, key);

  const sync = createUiSync({
    storage: {
      get,
      set: (key, value) => rawSet.call(local, key, value),
      remove: (key) => rawRemove.call(local, key),
      keys: () => Array.from({ length: local.length }, (_, i) => local.key(i)).filter((key): key is string => key !== null),
    },
    send,
    reload: reloadOnce,
    // The Reader is on one paper; the Workspace keys what it keeps per
    // paper and per workspace as "workspace:<id>"
    concerns: (entry) => {
      if (window.location.pathname.startsWith("/workspace")) return entry.startsWith("workspace:");
      const paper = get("paper-reader:last-session");
      return !!paper && (entry === paper || entry === `reader:${paper}`);
    },
    now: () => Date.now(),
    setTimer: (run, ms) => window.setTimeout(run, ms),
    clearTimer: (timer) => window.clearTimeout(timer as number),
  });
  engine = sync;
  proto.getItem = function (this: Storage, key: string) {
    if (this === local && isSharedKey(key)) sync.noteRead(key);
    return rawGet.call(this, key);
  };
  proto.setItem = function (this: Storage, key: string, value: string) {
    rawSet.call(this, key, value);
    if (this === local && isSharedKey(key)) sync.noteWrite(key);
  };
  proto.removeItem = function (this: Storage, key: string) {
    rawRemove.call(this, key);
    if (this === local && isSharedKey(key)) sync.noteWrite(key);
  };

  let askedAt = 0;
  let touchedAt = Date.now();
  const comeBack = () => {
    const now = Date.now();
    touchedAt = now;
    if (now - askedAt < COME_BACK_GAP_MS) return;
    askedAt = now;
    void sync.comeBack();
  };
  const touched = () => {
    const now = Date.now();
    if (now - touchedAt >= AWAY_MS) comeBack();
    else touchedAt = now;
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") sync.leave();
    else comeBack();
  });
  window.addEventListener("pagehide", () => sync.leave());
  window.addEventListener("pageshow", (event) => { if (event.persisted) comeBack(); });
  window.addEventListener("online", comeBack);
  window.addEventListener("focus", comeBack);
  window.addEventListener("pointerdown", touched, { capture: true, passive: true });
  window.addEventListener("keydown", touched, { capture: true, passive: true });
  window.addEventListener("wheel", touched, { capture: true, passive: true });

  await Promise.race([sync.boot(), new Promise<void>((resolve) => window.setTimeout(resolve, BOOT_WAIT_MS))]);
  askedAt = Date.now();
  sync.mount();
}

/** Resolves once this browser holds what the host holds, or the host took too long to say. */
export function startUiSync(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  started ??= begin().catch(() => {});
  return started;
}

/** While an answer is arriving, or anything else a reload would cut short: returns the release. */
export function holdReload(): () => void {
  return engine ? engine.hold() : () => {};
}

const SAVES_KEPT = 40;

/**
 * A paper's conversation was just saved from this page. Every other open
 * page showing that paper holds an older copy, and the next thing it saved
 * would put the older copy back; told through the shared state, it reloads
 * when the reader comes back to it.
 */
export function noteSessionSaved(paperId: string, now = Date.now()): void {
  if (typeof window === "undefined") return;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SESSION_SAVES_KEY) || "null") as Record<string, { at: number }> | null;
    const saves = parsed && typeof parsed === "object" ? parsed : {};
    saves[paperId] = { at: now };
    const newest = Object.entries(saves).sort(([, a], [, b]) => (b?.at ?? 0) - (a?.at ?? 0)).slice(0, SAVES_KEPT);
    window.localStorage.setItem(SESSION_SAVES_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // the other pages find out a little later, from something else that changed
  }
}
