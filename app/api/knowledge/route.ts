import { withoutHead } from "@/lib/knowledge";
import { knowledgeStore, overviewOf, startDigest, stopDigest } from "@/lib/knowledge-run";
import { readState } from "@/lib/session-store";

export const runtime = "nodejs";

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

// The notebook: the reader's profile and one card per paper, written from
// what was left on the papers (lib/knowledge).
//
// GET              how it stands — the pass running or last run, the cards there are — and the profile
// GET ?paper=<id>  one paper's card, with where each of its turns was asked
export async function GET(req: Request) {
  const store = knowledgeStore();
  const index = await store.readIndex();
  const paper = new URL(req.url).searchParams.get("paper");
  if (paper) {
    const record = index.papers[paper];
    const card = record ? await store.readCard(paper) : null;
    if (!record || !card) return json({ error: "No card for that paper." }, 404);
    // What opens the paper again: its item in Zotero, as the paper's own
    // folder has it now
    const state = record.zoteroKey ? null : await readState(paper).catch(() => null);
    const zoteroKey = record.zoteroKey ?? (typeof state?.zoteroKey === "string" && state.zoteroKey ? state.zoteroKey : undefined);
    return json({ id: paper, title: record.title, zoteroKey, writtenAt: record.digestedAt, asks: record.asks, turns: record.turns, card: withoutHead(card) });
  }
  const profile = await store.readProfile();
  return json({ ...overviewOf(index), profileText: profile ? withoutHead(profile) : null });
}

// POST {action: "run", force?, only?}  begins a pass, unless one is running
// POST {action: "stop"}                stops the one running
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { action?: unknown; force?: unknown; only?: unknown } | null;
  if (body?.action === "stop") return json({ stopped: stopDigest() });
  if (body?.action !== "run") return json({ error: "Say what to do: run or stop." }, 400);
  const only = Array.isArray(body.only) ? body.only.filter((id): id is string => typeof id === "string" && !!id).slice(0, 500) : undefined;
  const started = startDigest({ by: "hand", force: body.force === true, ...(only?.length ? { only } : {}) });
  return json({ started, ...overviewOf(await knowledgeStore().readIndex()) });
}
