import { zoteroTargets } from "@/lib/zotero-save";

export const runtime = "nodejs";

// Collection tree for the "save to Zotero" picker, via the connector API
// (the same list the Zotero browser extension shows)
export async function GET() {
  const outcome = await zoteroTargets();
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: 502 });
  return Response.json({ targets: outcome.targets, current: outcome.current });
}
