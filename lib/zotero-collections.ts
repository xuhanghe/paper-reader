// A paper's place among Zotero's collections: which it sits in, and moving
// it from one into another. One definition for the Reader's own drag and
// drop (app/api/zotero/item-collections) and for an assistant filing a paper
// the user has agreed to have filed (lib/library-actions.ts). Server-only.
import { ZOTERO_BASE, ZOTERO_WEB_API, getWebUserId, webApiKey } from "@/lib/zotero-server";

export type ZoteroCollection = { key: string; data?: { name?: string; parentCollection?: string | false } };
type ZoteroItem = { data?: { parentItem?: string; collections?: string[] } };

// "missing" and "unreachable" get different answers: telling someone Zotero
// is down when it simply doesn't have that item sends them to fix the wrong
// thing.
type Fetched<T> = { ok: true; data: T } | { ok: false; reason: "missing" | "unreachable" };

async function zotero<T>(path: string): Promise<Fetched<T>> {
  try {
    const res = await fetch(`${ZOTERO_BASE}${path}`, { signal: AbortSignal.timeout(4000), cache: "no-store" });
    if (res.ok) return { ok: true, data: (await res.json()) as T };
    return { ok: false, reason: res.status === 404 ? "missing" : "unreachable" };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}

// Full "Parent › Child" trail, so a bare "Papers" nested under two different
// projects isn't ambiguous. Depth-capped in case a library ever has a cycle.
export function trail(key: string, byKey: Map<string, ZoteroCollection>): string[] {
  const names: string[] = [];
  let current: string | undefined = key;
  for (let depth = 0; current && depth < 12; depth++) {
    const collection: ZoteroCollection | undefined = byKey.get(current);
    if (!collection?.data?.name) break;
    names.unshift(collection.data.name);
    const parent = collection.data.parentCollection;
    current = parent ? parent : undefined;
  }
  return names;
}

/**
 * The library's collections, in one paginated pass, with whether Zotero
 * answered at all — an empty list from a Zotero that is not there is not a
 * library without collections.
 */
export async function allCollections(): Promise<{ collections: ZoteroCollection[]; answered: boolean }> {
  const all: ZoteroCollection[] = [];
  let answered = false;
  for (let start = 0; start < 1000; start += 100) {
    const page = await zotero<ZoteroCollection[]>(`/collections?limit=100&start=${start}`);
    if (!page.ok) break;
    answered = true;
    all.push(...page.data);
    if (page.data.length < 100) break;
  }
  return { collections: all, answered };
}

/** Every collection by its key and its full path, in the order of the paths. */
export function collectionTrails(collections: ZoteroCollection[]): { id: string; path: string[] }[] {
  const byKey = new Map(collections.map((collection) => [collection.key, collection]));
  return collections
    .map((collection) => ({ id: collection.key, path: trail(collection.key, byKey) }))
    .filter((entry) => entry.path.length)
    .sort((a, b) => a.path.join("\u0000").localeCompare(b.path.join("\u0000")));
}

/**
 * The collections a paper sits in, by key. Attachments don't carry
 * membership — it lives on the parent item — so a standalone-attachment key
 * and a regular item key both resolve here.
 */
export async function membershipsOf(key: string): Promise<{ ok: true; keys: string[] } | { ok: false; reason: "missing" | "unreachable" }> {
  const item = await zotero<ZoteroItem>(`/items/${encodeURIComponent(key)}`);
  if (!item.ok) return item;
  const parentKey = item.data.data?.parentItem;
  const owner = parentKey ? await zotero<ZoteroItem>(`/items/${encodeURIComponent(parentKey)}`) : item;
  return { ok: true, keys: (owner.ok ? owner.data.data?.collections : undefined) ?? [] };
}

export type MoveOutcome =
  | { ok: true; unchanged: true }
  | { ok: true; key: string; collections: string[]; moved: boolean }
  | { ok: false; status: number; error: string };

/**
 * Put a paper into a collection; with `from`, take it out of that one — a
 * move. Other collections the paper belongs to are left alone either way.
 *
 * Zotero's local API is read-only, so this goes through zotero.org and syncs
 * back down, the same route the trash and annotation writes take.
 */
export async function moveToCollection({ key, from, to }: { key: string; from?: string; to: string }): Promise<MoveOutcome> {
  if (from === to) return { ok: true, unchanged: true };

  const apiKey = webApiKey();
  if (!apiKey) return { ok: false, status: 400, error: "Moving papers between collections needs ZOTERO_API_KEY in .env.local — the local Zotero API is read-only." };
  const userId = await getWebUserId();
  if (!userId) return { ok: false, status: 502, error: "Could not determine your Zotero user ID." };

  // Membership lives on the top-level item; a standalone attachment is its own
  const local = await zotero<ZoteroItem>(`/items/${encodeURIComponent(key)}`);
  const targetKey = local.ok && local.data.data?.parentItem ? local.data.data.parentItem : key;

  try {
    const itemUrl = `${ZOTERO_WEB_API}/users/${userId}/items/${encodeURIComponent(targetKey)}`;
    const itemRes = await fetch(itemUrl, { headers: { "Zotero-API-Key": apiKey }, signal: AbortSignal.timeout(10000) });
    if (!itemRes.ok) return { ok: false, status: 404, error: `That item isn't on zotero.org yet (${itemRes.status}) — it may still be syncing.` };
    const item = await itemRes.json();
    const current: string[] = Array.isArray(item.data?.collections) ? item.data.collections : [];
    const next = [...new Set([...current.filter((c) => c !== from), to])];

    const patchRes = await fetch(itemUrl, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "Zotero-API-Key": apiKey, "If-Unmodified-Since-Version": String(item.version) },
      body: JSON.stringify({ collections: next }),
      signal: AbortSignal.timeout(10000),
    });
    if (!patchRes.ok && patchRes.status !== 204) {
      return { ok: false, status: 502, error: patchRes.status === 412 ? "That paper changed in Zotero while this was in flight — try again." : `Zotero refused the change (${patchRes.status}).` };
    }
    return { ok: true, key: targetKey, collections: next, moved: !!from };
  } catch {
    return { ok: false, status: 502, error: "Could not reach the Zotero web API." };
  }
}
