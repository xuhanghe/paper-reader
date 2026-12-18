import { NextRequest } from "next/server";
import { findInZoteroByUrl } from "@/lib/zotero-save";

export const runtime = "nodejs";

// Is this URL already in the library? How it is looked for is in
// lib/zotero-save.ts; matches are reported by the entry the reader would see.
export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get("url")?.trim() || "";
  if (!url) return Response.json({ items: [] });
  return Response.json({ items: await findInZoteroByUrl(url) });
}
