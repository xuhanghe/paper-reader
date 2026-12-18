import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { assertPublicUrl, fetchPublic, isPrivateAddress, NotPublic, readCapped } from "../lib/public-url.js";

// Fetching an address an assistant chose: only what anyone on the internet
// could fetch — never this machine, its network, or the tailnet.

const resolvesTo = (...addresses: string[]) => async () => addresses.map((address) => ({ address }));

describe("an address that is not the public internet's", () => {
  test("this machine, private networks, the tailnet's range, link-local", () => {
    for (const ip of ["127.0.0.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.10", "169.254.169.254", "100.64.0.1", "100.99.3.4", "100.127.255.255", "198.18.0.1", "224.0.0.1", "255.255.255.255"]) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
    for (const ip of ["::1", "::", "fd7a:115c:a1e0::1", "fc00::1", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-ip"]) {
      assert.equal(isPrivateAddress(ip), true, ip);
    }
  });

  test("and those that are", () => {
    for (const ip of ["8.8.8.8", "151.101.1.140", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) {
      assert.equal(isPrivateAddress(ip), false, ip);
    }
  });
});

describe("a URL the server will fetch", () => {
  test("http or https, to a name every address of which is public", async () => {
    await assertPublicUrl(new URL("https://arxiv.org/pdf/2401.12345"), resolvesTo("151.101.3.42", "2a04:4e42::42"));
    await assertPublicUrl(new URL("http://8.8.8.8/x.pdf"));
  });

  test("not a name that leads home, whatever it is called", async () => {
    await assert.rejects(assertPublicUrl(new URL("https://papers.example.org/x.pdf"), resolvesTo("151.101.3.42", "127.0.0.1")), NotPublic);
    await assert.rejects(assertPublicUrl(new URL("https://rebind.example.org/"), resolvesTo("100.101.102.103")), /is not a public address/);
    await assert.rejects(assertPublicUrl(new URL("https://nowhere.example.org/"), async () => { throw new Error("ENOTFOUND"); }), /could not be found/);
    await assert.rejects(assertPublicUrl(new URL("https://nowhere.example.org/"), resolvesTo()), NotPublic);
  });

  test("not this machine, the tailnet, or a local name, without looking anything up", async () => {
    const never = async () => { throw new Error("looked up"); };
    for (const url of ["http://localhost:3000/api/sessions", "http://127.0.0.1:23119/api/users/0/items", "https://my-mini.tail1234.ts.net/api/mcp", "http://printer.local/", "http://[::1]:3000/", "http://192.168.1.1/", "http://nas.lan/x.pdf"]) {
      await assert.rejects(assertPublicUrl(new URL(url), never), /is not a public address/, url);
    }
  });

  test("not another scheme, and not an address with a login in it", async () => {
    await assert.rejects(assertPublicUrl(new URL("file:///etc/passwd")), /Only http and https/);
    await assert.rejects(assertPublicUrl(new URL("ftp://example.org/x.pdf")), /Only http and https/);
    await assert.rejects(assertPublicUrl(new URL("https://user:pass@arxiv.org/x.pdf"), resolvesTo("151.101.3.42")), /login/);
  });
});

describe("following where an address leads", () => {
  const web = (pages: Record<string, { status: number; location?: string; body?: string }>) => {
    const asked: string[] = [];
    const fake = (async (url: URL | string) => {
      asked.push(String(url));
      const page = pages[String(url)] ?? { status: 404 };
      return new Response(page.status >= 300 && page.status < 400 ? null : page.body ?? "", { status: page.status, headers: page.location ? { location: page.location } : {} });
    }) as typeof fetch;
    return { asked, fake };
  };
  const everywherePublic = resolvesTo("151.101.3.42");

  test("a redirect to another public address is followed, relative ones too", async () => {
    const { asked, fake } = web({
      "https://doi.example.org/10.1/x": { status: 302, location: "https://pub.example.org/paper" },
      "https://pub.example.org/paper": { status: 301, location: "/files/paper.pdf" },
      "https://pub.example.org/files/paper.pdf": { status: 200, body: "%PDF-" },
    });
    const res = await fetchPublic("https://doi.example.org/10.1/x", {}, { fetch: fake, resolve: everywherePublic });
    assert.equal(await res.text(), "%PDF-");
    assert.equal(asked.length, 3);
  });

  test("a redirect that leads home is not followed", async () => {
    const { asked, fake } = web({ "https://short.example.org/a": { status: 302, location: "http://127.0.0.1:3000/api/sessions?id=x" } });
    await assert.rejects(fetchPublic("https://short.example.org/a", {}, { fetch: fake, resolve: everywherePublic }), /127\.0\.0\.1 is not a public address/);
    assert.deepEqual(asked, ["https://short.example.org/a"]);
  });

  test("where only some hosts are fetched from, no redirect leads away from them", async () => {
    const { asked, fake } = web({
      "https://doi.example.org/10.1/x": { status: 302, location: "https://pub.example.org/paper.pdf" },
      "https://pub.example.org/paper.pdf": { status: 302, location: "https://elsewhere.example.net/take?what=was+read" },
    });
    const within = (url: URL) => url.hostname.endsWith("example.org");
    await assert.rejects(fetchPublic("https://doi.example.org/10.1/x", { within }, { fetch: fake, resolve: everywherePublic }), /leads on to elsewhere\.example\.net, which is not fetched from/);
    assert.deepEqual(asked, ["https://doi.example.org/10.1/x", "https://pub.example.org/paper.pdf"]);
    await assert.rejects(fetchPublic("https://elsewhere.example.net/x.pdf", { within }, { fetch: fake, resolve: everywherePublic }), /is at elsewhere\.example\.net, which is not fetched from/);
    assert.equal(asked.length, 2, "an address outside them is never asked");
  });

  test("nor one that goes round for ever", async () => {
    const { fake } = web({ "https://loop.example.org/": { status: 302, location: "https://loop.example.org/" } });
    await assert.rejects(fetchPublic("https://loop.example.org/", { maxRedirects: 3 }, { fetch: fake, resolve: everywherePublic }), /redirects too many times/);
  });
});

describe("a file too large to take", () => {
  test("is refused by what it says its size is, or once it has gone past it", async () => {
    await assert.rejects(readCapped(new Response("x", { headers: { "content-length": String(200e6) } }), 100e6), /That file is 200 MB; the most taken is 100 MB/);
    await assert.rejects(readCapped(new Response("a".repeat(5000)), 1000), /larger than/);
    assert.equal((await readCapped(new Response("a".repeat(5000)), 10000)).length, 5000);
  });
});
