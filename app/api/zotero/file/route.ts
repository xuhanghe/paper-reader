import type { NextRequest } from "next/server";
import { readFile, stat } from "node:fs/promises";

import { etagMatches, fileETag } from "@/lib/file-etag";
import { attachmentFile, readableAttachment } from "@/lib/zotero-file";

export const runtime = "nodejs";

// Resolve an item key to its best readable attachment and stream the file
// back. Which attachment, and where its file is: lib/zotero-file.ts.
export async function GET(req: NextRequest) {
  const key = req.nextUrl.searchParams.get("key")?.trim();
  if (!key) return Response.json({ error: "key is required" }, { status: 400 });

  try {
    // The key may itself be an attachment, or a parent item with attachments
    const item = await readableAttachment(key);
    if (item.found === "no-item") {
      return Response.json({ error: `Zotero item not found (${item.status})` }, { status: 502 });
    }
    if (item.found === "nothing-readable") {
      const found = item.types.length ? ` Found: ${[...new Set(item.types)].join(", ")}.` : "";
      return Response.json(
        { error: `This item has no readable attachment (PDF or HTML snapshot) in Zotero.${found}` },
        { status: 415 }
      );
    }
    const { attachment } = item;

    const contentType = attachment.data.contentType!;
    const filename = attachment.data.filename || attachment.data.title || "document";

    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "X-Filename": encodeURIComponent(filename),
      // Needed to write annotations back onto this attachment
      "X-Attachment-Key": attachment.key,
      // Original page URL for snapshots — kept so re-saves don't lose it
      ...(attachment.data.url ? { "X-Source-Url": encodeURIComponent(attachment.data.url) } : {}),
      // The browser may keep the file, and asks each time whether it still
      // holds the current one; nothing between it and the server may keep it
      "Cache-Control": "private, no-cache",
    };

    let body: BodyInit;
    const file = await attachmentFile(attachment.key);
    if ("path" in file) {
      // Which attachment, and which state of its file. A paper opened again
      // is answered with "the one you have" rather than with its megabytes —
      // most of the wait when the reader is hosted on another machine.
      const { size, mtimeMs } = await stat(file.path);
      headers.ETag = fileETag(attachment.key, size, mtimeMs);
      if (etagMatches(req.headers.get("if-none-match"), headers.ETag)) {
        return new Response(null, { status: 304, headers });
      }
      body = new Uint8Array(await readFile(file.path));
    } else if ("body" in file) {
      body = file.body;
    } else if (file.error === "location") {
      return Response.json({ error: "Zotero returned an unexpected file location." }, { status: 502 });
    } else {
      return Response.json({ error: `Could not fetch the file (${file.status})` }, { status: 502 });
    }

    return new Response(body, { headers });
  } catch {
    return Response.json(
      { error: "Could not reach Zotero. Make sure Zotero is running with the local API enabled." },
      { status: 502 }
    );
  }
}
