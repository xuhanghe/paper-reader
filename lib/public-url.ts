// Fetching an address somebody else chose. An assistant connected to the
// library can ask for a paper to be added by its URL, and what an assistant
// asks for may have been put in its head by a page it read. So the server
// fetches for it only what anyone on the internet could fetch: never this
// machine, the network it sits on, or the tailnet — whose pages would
// otherwise end up in the library, readable through the same connector.
// (The name is looked up here and again by the fetch; a name that answers
// differently the second time is not caught. What it could reach is thrown
// away unless it is a PDF, and nothing of it goes back to whoever asked.)
// Server-only.
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** A reason the address is refused, in words for whoever asked. */
export class NotPublic extends Error {}

function privateV4(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // shared address space: Tailscale, and some home networks
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

/** Whether an IP address is this machine's, a private network's, or otherwise not the public internet's. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip);
  if (kind === 4) return privateV4(ip);
  if (kind !== 6) return true; // not an address at all
  const v6 = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v6);
  if (mapped) return privateV4(mapped[1]);
  if (v6 === "::" || v6 === "::1") return true;
  const first = parseInt(v6.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // unique local, Tailscale's among them
    (first & 0xffc0) === 0xfe80 || // link-local
    (first & 0xff00) === 0xff00 || // multicast
    v6.startsWith("64:ff9b:") || v6.startsWith("2001:db8:")
  );
}

const PRIVATE_NAMES = /(^|\.)(localhost|local|internal|lan|home|ts\.net|test|invalid|example)$/i;

type Lookup = (host: string) => Promise<{ address: string }[]>;
const systemLookup: Lookup = (host) => lookup(host, { all: true });

/** Throws unless the URL is http(s) to a host whose every address is public. */
export async function assertPublicUrl(url: URL, resolve: Lookup = systemLookup): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new NotPublic("Only http and https addresses can be fetched.");
  if (url.username || url.password) throw new NotPublic("An address with a login in it is not fetched.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || PRIVATE_NAMES.test(host)) throw new NotPublic(`${url.hostname} is not a public address.`);
  if (isIP(host)) {
    if (isPrivateAddress(host)) throw new NotPublic(`${host} is not a public address.`);
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new NotPublic(`${host} could not be found.`);
  }
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new NotPublic(`${host} is not a public address.`);
}

/**
 * A GET that follows redirects itself, so that every hop is checked: a public
 * address may not hand the request on to a private one — nor, when only some
 * hosts are fetched from (`within`), to a host that is not one of them.
 */
export async function fetchPublic(
  address: string | URL,
  init: { headers?: Record<string, string>; timeoutMs?: number; maxRedirects?: number; within?: (url: URL) => boolean } = {},
  io: { fetch?: typeof fetch; resolve?: Lookup } = {}
): Promise<Response> {
  const get = io.fetch ?? fetch;
  let url = new URL(String(address));
  const signal = AbortSignal.timeout(init.timeoutMs ?? 60000);
  for (let hop = 0; hop <= (init.maxRedirects ?? 6); hop++) {
    if (init.within && !init.within(url)) throw new NotPublic(`${hop ? "That address leads on to" : "That address is at"} ${url.hostname}, which is not fetched from.`);
    await assertPublicUrl(url, io.resolve);
    const res = await get(url, { headers: init.headers, redirect: "manual", signal });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => {});
    url = new URL(location, url);
  }
  throw new NotPublic("That address redirects too many times.");
}

/** A response's body, refused once it is larger than `maxBytes`. */
export async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new NotPublic(`That file is ${Math.round(declared / 1e6)} MB; the most taken is ${Math.round(maxBytes / 1e6)} MB.`);
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(await res.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new NotPublic(`That file is larger than ${Math.round(maxBytes / 1e6)} MB, the most taken.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
