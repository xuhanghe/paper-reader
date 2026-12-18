// What the launchers (scripts/start.mjs, scripts/host.mjs) decide before they
// start anything: whether the reader is already running, where Zotero is and
// how to start it, and — for a hosted reader — whether its owner is named and
// whether the build is behind the sources. Kept apart from the launchers so
// it can be tested without starting anything.
import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/**
 * The reader already serving from this folder: `next dev` keeps a lock with
 * its process and URL while it runs. A shortcut clicked a second time opens
 * that rather than starting another server, which `next dev` would refuse.
 */
export function runningServer(root, alive = processAlive) {
  try {
    const lock = JSON.parse(readFileSync(join(root, ".next", "dev", "lock"), "utf8"));
    if (typeof lock.appUrl !== "string" || !Number.isInteger(lock.pid)) return null;
    return alive(lock.pid) ? lock.appUrl : null;
  } catch {
    return null;
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Alive, and someone else's to signal
    return error?.code === "EPERM";
  }
}

// Where Zotero installs itself — the places the setup assistant looks too
// (lib/onboarding.ts, detectZoteroApp)
/** @param {string} [platform] @param {Record<string, string | undefined>} [env] @param {string} [home] */
export function zoteroCandidates(platform = process.platform, env = process.env, home = homedir()) {
  if (platform === "darwin") return ["/Applications/Zotero.app", join(home, "Applications", "Zotero.app")];
  if (platform === "win32") {
    return [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean).map((base) => join(base, "Zotero", "zotero.exe"));
  }
  return [];
}

/** How to start Zotero found at `app`: on macOS behind the browser, not in front of it. */
export function zoteroLaunch(app, platform = process.platform) {
  return platform === "darwin" ? ["open", ["-g", "-a", app]] : [app, []];
}

export async function zoteroRunning(platform = process.platform) {
  try {
    if (platform === "win32") {
      const { stdout } = await run("tasklist", ["/FI", "IMAGENAME eq zotero.exe", "/NH"], { timeout: 5000, windowsHide: true });
      return /zotero\.exe/i.test(stdout);
    }
    await run("pgrep", ["-x", "zotero"], { timeout: 5000 });
    return true; // pgrep exits 1 when nothing matches, which rejects
  } catch {
    return false;
  }
}

/**
 * Starts Zotero when it is installed and not already running. Says what it
 * did, in a line for the launcher's console.
 */
export async function startZotero(platform = process.platform) {
  const app = zoteroCandidates(platform).find((candidate) => existsSync(candidate));
  if (!app) return platform === "darwin" || platform === "win32" ? "Zotero isn't installed — the setup assistant in the reader will help." : null;
  if (await zoteroRunning(platform)) return null;
  const [cmd, args] = zoteroLaunch(app, platform);
  const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
  child.on("error", () => {});
  child.unref();
  return "Starting Zotero…";
}

// ── Hosting (scripts/host.mjs) ─────────────────────────────────────────────

/**
 * launchd and ssh start a program with a bare PATH. The places Node, npm and
 * the agent CLIs install to, appended when they exist and are not there yet.
 * @param {Record<string, string | undefined>} [env] @param {string} [home] @param {(dir: string) => boolean} [exists]
 */
export function hostPath(env = process.env, home = homedir(), exists = existsSync) {
  const have = (env.PATH ?? "").split(delimiter).filter(Boolean);
  const extra = ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin"), join(home, ".volta", "bin"), join(home, ".bun", "bin"), join(home, ".npm-global", "bin")];
  for (const dir of extra) if (!have.includes(dir) && exists(dir)) have.push(dir);
  return have.join(delimiter);
}

/**
 * A hosted reader answers only the Tailscale logins it is given (lib/access-gate).
 * They come from the environment, or from .env.local, which Next reads.
 * @param {Record<string, string | undefined>} env @param {string} [envFile] the text of .env.local
 */
export function ownerNamed(env, envFile = "") {
  if (env.PAPER_READER_ALLOWED_LOGINS?.trim()) return true;
  return /^[ \t]*PAPER_READER_ALLOWED_LOGINS=[ \t]*["']?[^\s"'#]/m.test(envFile);
}

// What a production build is made from
const BUILD_SOURCES = ["app", "components", "hooks", "lib", "types", "public", "proxy.ts", "instrumentation.ts", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json", "postcss.config.mjs"];

/** No build yet, or something it is made from has changed since. */
export function buildIsStale(root) {
  let built;
  try {
    built = statSync(join(root, ".next", "BUILD_ID")).mtimeMs;
  } catch {
    return true;
  }
  const newer = (file) => {
    let stat;
    try {
      stat = statSync(file);
    } catch {
      return false;
    }
    if (!stat.isDirectory()) return stat.mtimeMs > built;
    return readdirSync(file).some((name) => name !== ".DS_Store" && newer(join(file, name)));
  };
  return BUILD_SOURCES.some((name) => newer(join(root, name)));
}
