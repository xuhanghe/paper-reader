#!/usr/bin/env node
// The launcher behind ./host: the reader served from a machine that stays on
// to its owner's other devices, through Tailscale Serve. It starts Zotero
// when it is installed and not running, and again whenever it stops; installs
// the dependencies and builds whenever the sources have moved on since the
// last build; and serves the production build on 127.0.0.1 only — nothing on
// the local network reaches it. The way in is `tailscale serve --bg <port>`,
// which names the Tailscale login behind each request, and the app answers
// only the logins in PAPER_READER_ALLOWED_LOGINS. Without one this refuses to
// start.
//
// A service manager can run this file with node directly (a launchd agent:
// node, then this file's path); ./host is the same thing for a shell.
// PORT picks the port (3000); PAPER_READER_NO_ZOTERO leaves Zotero alone.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIsStale, hostPath, ownerNamed, startZotero } from "./launcher.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(root);
process.env.PATH = hostPath();
const next = join(root, "node_modules", "next", "dist", "bin", "next");
const port = process.env.PORT?.trim() || "3000";

let envFile = "";
try {
  envFile = readFileSync(join(root, ".env.local"), "utf8");
} catch {
  // no .env.local: the environment alone decides
}
if (!ownerNamed(process.env, envFile)) {
  console.error(
    "Set PAPER_READER_ALLOWED_LOGINS to your Tailscale login (the address `tailscale status` shows next to\n" +
    "your devices) before hosting. Without it, whoever reaches this server reads the library and the\n" +
    "conversations, and can run its agents."
  );
  process.exit(1);
}

// Zotero is the library: without it the reader has nothing to show. It is
// started here and looked in on every minute after, so a quit, a crash or an
// update that did not reopen it is put right without anyone at the machine.
if (!process.env.PAPER_READER_NO_ZOTERO) {
  const said = await startZotero().catch(() => null);
  if (said) console.log(said);
  setInterval(async () => {
    const again = await startZotero().catch(() => null);
    if (again?.startsWith("Starting")) console.log(`${new Date().toISOString()} Zotero was not running. ${again}`);
  }, 60_000).unref();
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${[cmd, ...args].join(" ")} exited with ${code}`))));
  });
}

try {
  const lock = join(root, "package-lock.json");
  const installed = join(root, "node_modules", ".package-lock.json");
  if (!existsSync(installed) || (existsSync(lock) && statSync(lock).mtimeMs > statSync(installed).mtimeMs)) {
    console.log("Installing dependencies…");
    await run("npm", ["install", "--no-fund", "--no-audit"]);
  }
  if (buildIsStale(root)) {
    console.log("Building…");
    await run(process.execPath, [next, "build"]);
  }
} catch (error) {
  console.error(`\nCould not get the reader ready (${error.message}). Fix what is printed above, then start it again.`);
  process.exit(1);
}

console.log(`Paper Reader on http://127.0.0.1:${port} — loopback only; reach it through \`tailscale serve --bg ${port}\`.`);
const server = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", port], { stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => { server.kill(signal); });
}
server.on("error", (error) => {
  console.error(`Couldn't start the server: ${error.message}`);
  process.exit(1);
});
server.on("exit", (code) => process.exit(code ?? 0));
