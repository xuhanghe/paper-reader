import { addLibraryFile, MAX_PAPER_BYTES } from "@/lib/library-source";

export const runtime = "nodejs";

// A PDF sent by an assistant from its own machine, to be added to the
// library: the other half of the connector's add_paper, which cannot open a
// file that is not on this host and answers with the command that sends it
// here. The body is the PDF itself; where it is filed is in the address:
//
//   POST /api/mcp/file?name=<file name>&collection=<name or path>&allow_duplicate=1
//
// The answer is add_paper's own, as plain text. Who may send is decided
// before a request gets here (proxy.ts), as for the connector itself.

const says = (status: number, words: string) => new Response(`${words}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const asked = new URL(req.url).searchParams;
  if (Number(req.headers.get("content-length") || 0) > MAX_PAPER_BYTES) return says(413, `That file is larger than ${Math.round(MAX_PAPER_BYTES / 1e6)} MB, the most taken. Nothing was added.`);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > MAX_PAPER_BYTES) return says(413, `That file is larger than ${Math.round(MAX_PAPER_BYTES / 1e6)} MB, the most taken. Nothing was added.`);
  try {
    const answer = addLibraryFile({ bytes, name: asked.get("name") ?? undefined, collection: asked.get("collection") ?? undefined, allowDuplicate: asked.get("allow_duplicate") === "1" });
    if (!answer) return says(403, "Adding papers through the connector is off on this reader.");
    return says(200, await answer);
  } catch (error) {
    // Why it was not added, in the words add_paper would have used
    return says(422, error instanceof Error ? error.message : "The file could not be added.");
  }
}
