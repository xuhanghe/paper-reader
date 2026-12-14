import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { allowedLogins, checkAccess } from "../lib/access-gate.js";

// The server has no accounts. Hosted behind Tailscale Serve it answers only
// its owner's Tailscale login; anywhere, its API answers only its own pages.

const request = (pathname: string, headers: Record<string, string> = {}) => ({
  pathname,
  header: (name: string) => headers[name] ?? null,
});
const OWNER = ["owner@example.com"];

describe("allowed logins", () => {
  test("none configured means the gate is open, as on the reader's own machine", () => {
    assert.deepEqual(allowedLogins({}), []);
    assert.deepEqual(allowedLogins({ PAPER_READER_ALLOWED_LOGINS: "  " }), []);
    assert.equal(checkAccess(request("/"), []).ok, true);
    assert.equal(checkAccess(request("/api/sessions"), []).ok, true);
  });

  test("several logins, in any case, separated by commas or spaces", () => {
    assert.deepEqual(allowedLogins({ PAPER_READER_ALLOWED_LOGINS: "Owner@Example.com, second@example.com" }), ["owner@example.com", "second@example.com"]);
  });
});

describe("only the owner's Tailscale login", () => {
  test("the owner gets pages, files and the API", () => {
    const headers = { "tailscale-user-login": "Owner@example.com" };
    for (const path of ["/", "/workspace", "/_next/static/chunks/main.js", "/api/sessions"]) {
      assert.equal(checkAccess(request(path, headers), OWNER).ok, true, path);
    }
  });

  test("another tailnet user is refused everywhere and told who they are", () => {
    const headers = { "tailscale-user-login": "guest@example.com" };
    for (const path of ["/", "/_next/static/chunks/main.js", "/api/zotero/items"]) {
      const verdict = checkAccess(request(path, headers), OWNER);
      assert.equal(verdict.ok, false, path);
      assert.equal(!verdict.ok && verdict.reason, "login");
      assert.match(!verdict.ok ? verdict.message : "", /guest@example\.com/);
    }
  });

  test("no login at all — a tagged device, or something that reached the port directly — is refused", () => {
    const verdict = checkAccess(request("/api/sessions"), OWNER);
    assert.equal(verdict.ok, false);
    assert.equal(!verdict.ok && verdict.reason, "login");
    assert.equal(checkAccess(request("/", { "tailscale-user-login": "" }), OWNER).ok, false);
  });
});

describe("the API takes requests from its own pages only", () => {
  const owner = { "tailscale-user-login": "owner@example.com" };

  test("the app's own pages, and a URL the reader typed", () => {
    assert.equal(checkAccess(request("/api/ask", { ...owner, "sec-fetch-site": "same-origin" }), OWNER).ok, true);
    assert.equal(checkAccess(request("/api/zotero/file", { ...owner, "sec-fetch-site": "none" }), OWNER).ok, true);
  });

  test("a page on another site is refused, the owner's login notwithstanding", () => {
    for (const site of ["cross-site", "same-site"]) {
      const verdict = checkAccess(request("/api/workspaces/files", { ...owner, "sec-fetch-site": site }), OWNER);
      assert.equal(verdict.ok, false, site);
      assert.equal(!verdict.ok && verdict.reason, "cross-site");
    }
    // The same on the reader's own machine, with no logins configured
    assert.equal(checkAccess(request("/api/ask", { "sec-fetch-site": "cross-site" }), []).ok, false);
  });

  test("a browser that names only the Origin: it has to be this server's own", () => {
    const at = (origin: string, more: Record<string, string> = {}) =>
      checkAccess(request("/api/ask", { host: "localhost:3000", origin, ...more }), []).ok;
    assert.equal(at("http://localhost:3000"), true);
    assert.equal(at("http://localhost:3001"), false);
    assert.equal(at("https://elsewhere.example"), false);
    assert.equal(at("null"), false);
    // Behind Serve the address the browser used is the forwarded one
    assert.equal(at("https://mini.tailnet.ts.net", { "x-forwarded-host": "mini.tailnet.ts.net" }), true);
    assert.equal(at("https://elsewhere.example", { "x-forwarded-host": "mini.tailnet.ts.net" }), false);
  });

  test("scripts and tests, which send neither header, are not browsers' pages", () => {
    assert.equal(checkAccess(request("/api/sessions", { host: "localhost:3000" }), []).ok, true);
  });

  test("pages and static files can be linked to from anywhere", () => {
    assert.equal(checkAccess(request("/", { "sec-fetch-site": "cross-site" }), []).ok, true);
    assert.equal(checkAccess(request("/workspace", { "sec-fetch-site": "cross-site" }), []).ok, true);
  });
});
