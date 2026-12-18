// The host's copy of how the reader was left (see lib/ui-state for what is in
// it and why): one file beside the sessions, read once and kept in memory —
// this process is its only writer — and written out whole after each change.
//
// It lives under the sessions folder so that whatever already keeps that
// folder (a backup, a deploy that leaves it alone) keeps this with it.
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { SESSIONS_ROOT } from "@/lib/session-store";
import { applySync, type SyncRequest, type SyncResponse, type UiStore } from "@/lib/ui-state";

// Not a paper: lib/search-index leaves this folder alone by name
export const UI_STATE_DIR = "_ui-state";
const FILE = "ui-state.json";
// One copy a day of the file as it was before that day's first change: the
// conversations of every workspace are in it, and nothing else holds them
const DAILY_COPIES = 7;

const emptyStore = (): UiStore => ({ id: randomUUID(), rev: 0, keys: {} });

function readStore(text: string): UiStore | null {
  try {
    const value = JSON.parse(text) as UiStore;
    if (!value || typeof value.id !== "string" || !Number.isInteger(value.rev) || !value.keys || typeof value.keys !== "object") return null;
    for (const kept of Object.values(value.keys)) {
      if (!kept || !Number.isInteger(kept.rev) || typeof kept.value !== "string") return null;
    }
    return value;
  } catch {
    return null;
  }
}

const dayOf = (now: Date) => now.toISOString().slice(0, 10);

/** The copy kept in `dir`. Each call is applied after the one before it. */
export function createUiStateStore(dir: string, now: () => Date = () => new Date()) {
  const file = path.join(dir, FILE);
  let store: UiStore | null = null;
  let copiedOn = "";
  let queue: Promise<unknown> = Promise.resolve();

  async function load(): Promise<UiStore> {
    if (store) return store;
    let text: string | null = null;
    try {
      text = await readFile(file, "utf8");
    } catch {
      // never written: the first page to arrive starts it
    }
    const read = text === null ? null : readStore(text);
    if (text !== null && !read) {
      // Unreadable, so kept aside rather than written over: a new copy gets
      // a new id, and every browser sends what it holds again
      await rename(file, path.join(dir, `ui-state.unreadable-${now().getTime()}.json`)).catch(() => {});
    }
    store = read ?? emptyStore();
    return store;
  }

  async function keepDailyCopy() {
    const day = dayOf(now());
    if (copiedOn === day) return;
    copiedOn = day;
    try {
      await copyFile(file, path.join(dir, `ui-state.before-${day}.json`));
      const copies = (await readdir(dir)).filter((name) => /^ui-state\.before-\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
      for (const old of copies.slice(0, Math.max(0, copies.length - DAILY_COPIES))) await unlink(path.join(dir, old)).catch(() => {});
    } catch {
      // nothing written yet, so nothing to keep
    }
  }

  async function save(value: UiStore) {
    await mkdir(dir, { recursive: true });
    await keepDailyCopy();
    const pending = `${file}.${process.pid}.tmp`;
    await writeFile(pending, JSON.stringify(value));
    await rename(pending, file);
  }

  function sync(request: SyncRequest): Promise<SyncResponse> {
    const run = queue.then(async () => {
      const current = await load();
      // Applied to a copy first: a write that fails leaves memory as the file is
      const next: UiStore = { id: current.id, rev: current.rev, keys: { ...current.keys } };
      const { response, changed } = applySync(next, request);
      if (changed) {
        await save(next);
        store = next;
      }
      return response;
    });
    queue = run.catch(() => {});
    return run;
  }

  return { sync };
}

/**
 * What the browsers keep on the host, as it stands in the file, for the parts
 * of the server that only read it (the notebook, the library's tools): the
 * answer gives one key's value, parsed, and null for what is not there.
 */
export async function readKeptUiState(root: string = SESSIONS_ROOT): Promise<(key: string) => unknown> {
  let keys: Record<string, { value?: string }> = {};
  try {
    keys = (JSON.parse(await readFile(path.join(root, UI_STATE_DIR, FILE), "utf8")) as { keys?: typeof keys }).keys ?? {};
  } catch {
    // nothing kept yet
  }
  return (key) => {
    try {
      return JSON.parse(keys[key]?.value ?? "null");
    } catch {
      return null;
    }
  };
}

let shared: ReturnType<typeof createUiStateStore> | null = null;

export function syncUiState(request: SyncRequest): Promise<SyncResponse> {
  shared ??= createUiStateStore(path.join(SESSIONS_ROOT, UI_STATE_DIR));
  return shared.sync(request);
}
