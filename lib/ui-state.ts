// How the reader was left — the open tabs and the paper being read, the
// panels, where each paper was scrolled to, the workspaces and what was said
// in them — is written by the app into the browser's localStorage. A browser
// keeps that to itself, so a second device would open on nothing. The host
// keeps one copy for every browser that reads from it, and this file is the
// rules of that copy: which keys are in it, and what happens when two pages
// changed the same key without having seen each other.
//
// Used on both sides: the route applies a page's changes with it
// (lib/ui-state-store), and the page reads the same key rules (lib/ui-sync).

const PREFIX = "paper-reader:";

// A browser's own business: the trace switch, and a setting from an old
// version that is moved to the host once and then removed
const LOCAL_ONLY = new Set(["paper-reader:trace", "paper-reader:custom-api"]);

// What one value may weigh. A workspace's conversation is the largest thing
// kept here; a page of text is a few kilobytes
export const MAX_VALUE_CHARS = 8_000_000;
const MAX_KEY_CHARS = 300;
const MAX_CHANGES = 1000;

export const isSharedKey = (key: unknown): key is string =>
  typeof key === "string" && key.startsWith(PREFIX) && key.length <= MAX_KEY_CHARS && !LOCAL_ONLY.has(key);

// Written by a page each time it saves a paper's conversation, so every other
// page learns its copy of that paper is behind (see noteSessionSaved)
export const SESSION_SAVES_KEY = "paper-reader:session-saves:v1";

// What two versions of a key have in common, which is what lets them be put
// together rather than one thrown away:
//   entries — an object of things each stamped `at`: the newer of each wins
//   list    — an array of things with an id
//   chat    — a workspace's conversation: messages with ids, sessions by provider
//   plain   — one value, nothing to merge
export type Kind = "entries" | "list" | "chat" | "plain";

const ENTRIES = new Set([
  "paper-reader:reading-positions:v1",
  "paper-reader:ask-scroll:v1",
  "paper-reader:drafts:v1",
  SESSION_SAVES_KEY,
]);
const LISTS = new Set(["paper-reader:open-tabs", "paper-reader:research-workspaces:v1"]);

export function kindOf(key: string): Kind {
  if (ENTRIES.has(key)) return "entries";
  if (LISTS.has(key) || key.startsWith("paper-reader:workspace-docs:v1:")) return "list";
  if (key.startsWith("paper-reader:workspace-chat:")) return "chat";
  return "plain";
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const stampOf = (entry: unknown) => (isObject(entry) && typeof entry.at === "number" ? entry.at : 0);
const idOf = (item: unknown) => (isObject(item) && typeof item.id === "string" ? item.id : null);

function mergeEntries(stored: unknown, incoming: unknown): unknown {
  if (!isObject(stored) || !isObject(incoming)) return undefined;
  const merged: Record<string, unknown> = { ...stored };
  for (const [name, entry] of Object.entries(incoming)) {
    if (!(name in merged) || stampOf(entry) >= stampOf(merged[name])) merged[name] = entry;
  }
  return merged;
}

// The kept list, in its order, then whatever only the other one has
function uniteById(stored: unknown, incoming: unknown): unknown {
  if (!Array.isArray(stored) || !Array.isArray(incoming)) return undefined;
  const known = new Set(stored.map(idOf).filter((id) => id !== null));
  return [...stored, ...incoming.filter((item) => { const id = idOf(item); return id !== null && !known.has(id); })];
}

// What the other page said stays where it was said; what this page said, or
// went on saying (an answer still arriving keeps its id), follows it
function mergeChat(stored: unknown, incoming: unknown): unknown {
  if (!isObject(stored) || !isObject(incoming)) return undefined;
  if (!Array.isArray(stored.messages) || !Array.isArray(incoming.messages)) return undefined;
  const mine = new Map<string, unknown>();
  for (const message of incoming.messages) { const id = idOf(message); if (id !== null) mine.set(id, message); }
  const messages = stored.messages.map((message) => {
    const id = idOf(message);
    if (id === null || !mine.has(id)) return message;
    const latest = mine.get(id);
    mine.delete(id);
    return latest;
  });
  for (const message of incoming.messages) { const id = idOf(message); if (id !== null && mine.has(id)) messages.push(message); }
  const sessions = { ...(isObject(stored.sessions) ? stored.sessions : {}), ...(isObject(incoming.sessions) ? incoming.sessions : {}) };
  return { ...stored, ...incoming, messages, sessions };
}

/**
 * What is kept of a key that a page wrote without having seen what is stored.
 * `seen`: the page had an earlier version of the key (not one from before it
 * ever spoke to the host). `live`: the reader made the change just now, on an
 * open page — rather than the page finding, as it starts, something that was
 * never sent.
 *
 * What can be put together is: stamped entries, and conversations. A list is
 * replaced by a live change, the reader's latest word (so a closed tab stays
 * closed), and is otherwise united with what is stored. A single value is
 * replaced only by a live change; anything older than that gives way to what
 * the host already has.
 */
export function resolveConflict(key: string, stored: string, incoming: string, page: { seen: boolean; live: boolean }): string {
  const kind = kindOf(key);
  const latestWord = page.seen && page.live;
  let merged: unknown;
  if (kind === "entries") merged = mergeEntries(parsed(stored), parsed(incoming));
  else if (kind === "chat") merged = mergeChat(parsed(stored), parsed(incoming));
  else if (kind === "list" && !latestWord) merged = uniteById(parsed(stored), parsed(incoming));
  if (merged !== undefined) return JSON.stringify(merged);
  return latestWord ? incoming : stored;
}

// ── One exchange between a page and the host's copy ──

export type StoredKey = { rev: number; value: string };
// `id` names this copy. A page that last spoke to another copy — the file was
// lost, or restored from elsewhere — has seen nothing of this one
export type UiStore = { id: string; rev: number; keys: Record<string, StoredKey> };

// `base`: the version of the key the page last held, 0 when it never held
// one. `live`: see resolveConflict
export type Change = { key: string; value: string | null; base: number; live?: boolean };
export type SyncRequest = {
  // The copy the page last spoke to; none on a browser's first visit
  id?: string;
  // Every key the page holds and the version it holds; asks for what differs
  have?: Record<string, number>;
  changes?: Change[];
};
// `value` is there only when what was kept is not what the page sent
export type ChangeResult = { rev: number; value?: string | null };
export type SyncResponse = {
  id: string;
  rev: number;
  // The page spoke to another copy: nothing was applied, it starts over
  reset?: boolean;
  results: Record<string, ChangeResult>;
  // Answering `have`: what the page lacks or holds an old version of, and
  // what it holds that is no longer kept
  values?: Record<string, StoredKey>;
  gone?: string[];
};

const isRev = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0;

/** A request as a page may send it, or null: nothing unexpected reaches the copy. */
export function parseSyncRequest(body: unknown): SyncRequest | null {
  if (!isObject(body)) return null;
  const request: SyncRequest = {};
  if (body.id !== undefined) {
    if (typeof body.id !== "string" || body.id.length > 100) return null;
    request.id = body.id;
  }
  if (body.have !== undefined) {
    if (!isObject(body.have)) return null;
    const have: Record<string, number> = {};
    for (const [key, rev] of Object.entries(body.have)) {
      if (!isSharedKey(key) || !isRev(rev)) return null;
      have[key] = rev;
    }
    request.have = have;
  }
  if (body.changes !== undefined) {
    if (!Array.isArray(body.changes) || body.changes.length > MAX_CHANGES) return null;
    const changes: Change[] = [];
    const named = new Set<string>();
    for (const change of body.changes) {
      if (!isObject(change) || !isSharedKey(change.key) || !isRev(change.base) || named.has(change.key)) return null;
      if (change.value !== null && (typeof change.value !== "string" || change.value.length > MAX_VALUE_CHARS)) return null;
      named.add(change.key);
      changes.push({ key: change.key, value: change.value as string | null, base: change.base, live: change.live === true });
    }
    request.changes = changes;
  }
  return request;
}

/**
 * Applies a page's changes to the copy and answers what the page asked.
 * `changed` says whether the copy now has to be written out.
 */
export function applySync(store: UiStore, request: SyncRequest): { response: SyncResponse; changed: boolean } {
  if (request.id && request.id !== store.id) {
    return { response: { id: store.id, rev: store.rev, reset: true, results: {} }, changed: false };
  }
  const before = store.rev;
  const results: Record<string, ChangeResult> = {};

  for (const change of request.changes ?? []) {
    const current = store.keys[change.key];
    let next = change.value;
    if (current && current.rev !== change.base && next !== null) {
      next = resolveConflict(change.key, current.value, next, { seen: change.base !== 0, live: change.live === true });
      if (next.length > MAX_VALUE_CHARS) next = current.value;
    }
    if (next === (current ? current.value : null)) {
      results[change.key] = { rev: current ? current.rev : 0 };
    } else {
      store.rev += 1;
      if (next === null) delete store.keys[change.key];
      else store.keys[change.key] = { rev: store.rev, value: next };
      results[change.key] = { rev: next === null ? 0 : store.rev };
    }
    if (next !== change.value) results[change.key].value = next;
  }

  const response: SyncResponse = { id: store.id, rev: store.rev, results };
  if (request.have) {
    const values: Record<string, StoredKey> = {};
    for (const [key, kept] of Object.entries(store.keys)) {
      if (key in results) continue; // answered above
      if (request.have[key] !== kept.rev) values[key] = kept;
    }
    response.values = values;
    response.gone = Object.keys(request.have).filter((key) => !(key in store.keys) && !(key in results));
  }
  return { response, changed: store.rev !== before };
}
