import type { NextRequest } from "next/server";
import { allCollections, membershipsOf, moveToCollection, trail } from "@/lib/zotero-collections";

export const runtime = "nodejs";

// Which collections the open paper sits in. How that is read, and how a
// paper is moved, is in lib/zotero-collections.ts.
export async function GET(req: NextRequest) {
  const key = req.nextUrl.searchParams.get("key")?.trim();
  if (!key) return Response.json({ error: "key is required" }, { status: 400 });

  const memberships = await membershipsOf(key);
  if (!memberships.ok) {
    return memberships.reason === "missing"
      ? Response.json({ collections: [] }) // not in Zotero — simply nothing to show
      : Response.json({ error: "Could not reach Zotero." }, { status: 502 });
  }
  if (!memberships.keys.length) return Response.json({ collections: [] });

  // One paginated pass over the library's collections beats a request per
  // membership, and the tree is needed anyway to build the trail
  const byKey = new Map((await allCollections()).collections.map((collection) => [collection.key, collection]));

  const collections = memberships.keys
    .map((collectionKey) => ({ key: collectionKey, names: trail(collectionKey, byKey) }))
    .filter((entry) => entry.names.length)
    .map((entry) => ({
      key: entry.key,
      name: entry.names[entry.names.length - 1],
      path: entry.names.join(" › "),
    }));

  return Response.json({ collections });
}

// Move a paper from one collection into another.
//
// `from` is optional: dragging out of a collection moves the paper (it leaves
// the source), while dragging from a flat list — search results, All papers —
// has no source to leave, so it is filed into the target as an addition.
// Other collections the paper belongs to are left alone either way.
export async function POST(req: NextRequest) {
  const { key, from, to } = await req.json().catch(() => ({}));
  if (typeof key !== "string" || !key || typeof to !== "string" || !to) {
    return Response.json({ error: "key and to are required" }, { status: 400 });
  }
  const outcome = await moveToCollection({ key, from: typeof from === "string" && from ? from : undefined, to });
  return outcome.ok ? Response.json(outcome) : Response.json({ error: outcome.error }, { status: outcome.status });
}
