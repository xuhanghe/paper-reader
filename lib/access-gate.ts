// Who may talk to this server, decided from a request's headers alone.
//
// The server has no accounts of its own: on the reader's own machine it
// listens on loopback and whoever can reach it is the reader. Two things
// change that picture, and this file answers both.
//
// 1. Hosted on another machine and reached through Tailscale Serve. Serve
//    terminates the connection and tells the app who is on the other end in
//    `Tailscale-User-Login`, after removing any such header the client sent
//    itself. With PAPER_READER_ALLOWED_LOGINS set (the owner's Tailscale
//    login; several are separated by commas), every request must carry one of
//    those logins. One without it is refused, so a device that is shared into
//    the tailnet later, or a tagged machine, sees nothing. The header only
//    means something when Serve is the only way in: the server must listen on
//    127.0.0.1, or anyone on the network could write the header themselves.
//
// 2. Another website open in the reader's browser. A page anywhere can fire
//    a request at this server's address, and it arrives from the reader's own
//    machine. The routes under /api write files and start agents, so they
//    take requests only from this app's own pages. This holds everywhere, on
//    localhost as well.

export interface GateRequest {
  pathname: string;
  /** A request header by its lower-case name; null when absent */
  header(name: string): string | null;
}

export type GateVerdict = { ok: true } | { ok: false; reason: "login" | "cross-site"; message: string };

const OK: GateVerdict = { ok: true };

export function allowedLogins(env: Record<string, string | undefined> = process.env): string[] {
  return (env.PAPER_READER_ALLOWED_LOGINS ?? "")
    .split(/[\s,]+/)
    .map((login) => login.trim().toLowerCase())
    .filter(Boolean);
}

const hostOf = (value: string): string | null => {
  try {
    return new URL(value).host.toLowerCase();
  } catch {
    return null;
  }
};

/** A request a browser made on behalf of a page that is not this app's own */
function fromAnotherSite(req: GateRequest): boolean {
  // What the browser itself says about the page behind the request; a page
  // cannot set or remove it. "none" is the reader typing or pasting the URL.
  const site = req.header("sec-fetch-site")?.trim().toLowerCase();
  if (site) return site !== "same-origin" && site !== "none";
  // Browsers without it still name the page's origin on anything but a plain
  // GET. No Origin at all is not a browser page: a script, a test, curl.
  const origin = req.header("origin")?.trim();
  if (!origin) return false;
  const own = (req.header("x-forwarded-host") ?? req.header("host") ?? "").split(",")[0].trim().toLowerCase();
  return hostOf(origin) !== own;
}

export function checkAccess(req: GateRequest, logins: string[] = allowedLogins()): GateVerdict {
  if (logins.length) {
    const login = req.header("tailscale-user-login")?.trim().toLowerCase() ?? "";
    if (!logins.includes(login)) {
      return {
        ok: false,
        reason: "login",
        message: login
          ? `This Paper Reader is private. You are signed in to Tailscale as ${login}, which is not its owner.`
          : "This Paper Reader is private. Open it through its Tailscale address, signed in as its owner.",
      };
    }
  }
  if (req.pathname.startsWith("/api/") && fromAnotherSite(req)) {
    return { ok: false, reason: "cross-site", message: "Paper Reader takes requests from its own pages only." };
  }
  return OK;
}
