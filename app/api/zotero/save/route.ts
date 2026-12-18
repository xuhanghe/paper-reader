import { savePdfToZotero } from "@/lib/zotero-save";

export const runtime = "nodejs";

// Save a PDF into Zotero via the connector API: a paper from disk as a
// document Zotero recognises for itself, a web page rendered to PDF as a
// webpage item with the PDF attached. How, and why the two differ, is in
// lib/zotero-save.ts.
export async function POST(req: Request) {
  const { name, data_base64, target, source_url, as } = await req.json();

  if (!name || typeof data_base64 !== "string" || !data_base64.trim()) {
    return Response.json({ error: "name and data_base64 are required" }, { status: 400 });
  }

  const bytes = Buffer.from(data_base64.replace(/^data:application\/pdf;base64,/, ""), "base64");
  const outcome = await savePdfToZotero({ name, bytes: new Uint8Array(bytes), target, sourceUrl: typeof source_url === "string" ? source_url : undefined, as });
  if (!outcome.ok) return Response.json({ error: outcome.error }, { status: outcome.status });
  return Response.json(outcome.warning ? { ok: true, warning: outcome.warning } : { ok: true });
}
