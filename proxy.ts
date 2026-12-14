// Runs in front of every route, page and file the server answers with. The
// rules are in lib/access-gate: with PAPER_READER_ALLOWED_LOGINS set, only
// those Tailscale logins get anything at all, and the API never takes a
// request made by another website's page.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { checkAccess } from "@/lib/access-gate";

export function proxy(request: NextRequest) {
  const verdict = checkAccess({
    pathname: request.nextUrl.pathname,
    header: (name) => request.headers.get(name),
  });
  if (verdict.ok) return NextResponse.next();
  return new Response(verdict.message + "\n", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
