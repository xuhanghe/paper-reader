import { gzipSync } from "node:zlib";
import { parseSyncRequest } from "@/lib/ui-state";
import { syncUiState } from "@/lib/ui-state-store";

export const runtime = "nodejs";

// A reader on another machine reaches this over a link that can be slow, and
// what a browser asks for on its first visit is every workspace's
// conversation at once. Text of that kind packs to a fraction of its size.
const WORTH_PACKING_BYTES = 1024;

function answer(body: unknown, acceptEncoding: string | null): Response {
  const text = JSON.stringify(body);
  const headers: Record<string, string> = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Vary: "Accept-Encoding" };
  if (text.length < WORTH_PACKING_BYTES || !/\bgzip\b/.test(acceptEncoding || "")) return new Response(text, { headers });
  return new Response(new Uint8Array(gzipSync(text)), { headers: { ...headers, "Content-Encoding": "gzip" } });
}

// One exchange between a page and the host's copy of how the reader was left:
// the page sends what it changed and is told what others did (lib/ui-state)
export async function POST(req: Request) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "The request is not JSON." }, { status: 400 });
  }
  const request = parseSyncRequest(body);
  if (!request) return Response.json({ error: "Not a state exchange this reader understands." }, { status: 400 });
  try {
    return answer(await syncUiState(request), req.headers.get("accept-encoding"));
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "The state could not be kept." }, { status: 500 });
  }
}
