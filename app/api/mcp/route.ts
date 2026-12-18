import { libraryServer } from "@/lib/library-source";
import { answerMcp, PROTOCOL_VERSIONS } from "@/lib/mcp";

export const runtime = "nodejs";

// The library as a connector: an assistant the reader talks to somewhere else
// (Claude Code, the Claude app) connects here, reads the library through a
// few tools (lib/library-tools) and adds a paper to it through one
// (lib/library-actions). It speaks the Model Context Protocol over HTTP: one
// JSON-RPC message per POST, each answered at once with one JSON object.
// Nothing is kept between requests.
//
// Who may connect is decided before a request gets here (proxy.ts): the same
// logins as the Reader itself, and never a page of another website.

const HEADERS = { "Cache-Control": "no-store" };

// The address the assistant reached the reader at. Behind Tailscale Serve the
// request arrives on loopback, and the address it was sent to is in the
// forwarded headers.
function originOf(req: Request): string {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0].trim();
  if (!host) return new URL(req.url).origin;
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i.test(host);
  const scheme = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0].trim() || (local ? new URL(req.url).protocol.replace(":", "") : "https");
  return `${scheme}://${host}`;
}
const refused = (status: number, message: string) => Response.json({ jsonrpc: "2.0", error: { code: -32600, message } }, { status, headers: HEADERS });

export async function POST(req: Request) {
  // Sent on every request after the first; one this server does not speak is turned away
  const version = req.headers.get("mcp-protocol-version");
  if (version && !PROTOCOL_VERSIONS.includes(version.trim())) return refused(400, `This server speaks MCP ${PROTOCOL_VERSIONS.join(", ")}; not ${version}.`);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", error: { code: -32700, message: "The request is not JSON." } }, { status: 400, headers: HEADERS });
  }
  const reply = await answerMcp(body, libraryServer(originOf(req)));
  if (reply.body === undefined) return new Response(null, { status: reply.status, headers: HEADERS });
  return Response.json(reply.body, { status: reply.status, headers: HEADERS });
}

// There is no stream to listen on and no session to end: everything is asked
// and answered by POST
const notOffered = () => new Response(null, { status: 405, headers: { ...HEADERS, Allow: "POST" } });
export const GET = notOffered;
export const DELETE = notOffered;
