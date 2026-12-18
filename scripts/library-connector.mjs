#!/usr/bin/env node
// The library's connector for an assistant that starts its connectors as
// programs on this machine instead of calling an address — the Claude desktop
// app's chat is one. It is started with the address of a Paper Reader's
// connector, and passes each message it is given on to it and the answer
// back, a line of JSON each way. One thing it does itself: a PDF on this
// machine that the assistant asks to have added is read and sent from here.
// It keeps nothing and needs nothing installed.
//
//   node scripts/library-connector.mjs https://<your reader>/api/mcp
//
// In the Claude desktop app: Settings → Developer → Edit Config, then
//   { "mcpServers": { "paper-reader": { "command": "node",
//       "args": ["/path/to/paper-reader/scripts/library-connector.mjs", "https://<your reader>/api/mcp"] } } }
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename } from "node:path";
import { createInterface } from "node:readline";

const url = process.argv[2] || process.env.PAPER_READER_CONNECTOR_URL;
if (!url) {
  console.error("Give the address of the reader's connector: node library-connector.mjs https://<your reader>/api/mcp");
  process.exit(2);
}

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
// The revision agreed when the assistant introduced itself, named on every request after
let version = "";

// add_paper with a file: the file is on this machine, which is where this
// runs. Asked directly, the reader can only answer with a command that sends
// it; here it is sent, and the reader's answer to that is the tool's.
async function sendFile(args) {
  const path = args.file.replace(/^~(?=\/)/, homedir());
  const where = new URLSearchParams({ name: basename(path), ...(args.collection ? { collection: String(args.collection) } : {}), ...(args.allow_duplicate === true ? { allow_duplicate: "1" } : {}) });
  let bytes;
  try {
    bytes = await readFile(path);
  } catch (error) {
    return { text: `${args.file} could not be read: ${error instanceof Error ? error.message : error}`, isError: true };
  }
  const res = await fetch(`${url.replace(/\/+$/, "")}/file?${where}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: bytes });
  return { text: (await res.text()).trim() || `HTTP ${res.status}`, isError: !res.ok };
}

async function pass(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return; // not a message
  }
  const asks = message && typeof message === "object" && !Array.isArray(message) && typeof message.method === "string" && message.id !== undefined;
  try {
    const args = message?.method === "tools/call" && message.params?.name === "add_paper" ? message.params.arguments : null;
    if (asks && args && typeof args.file === "string" && args.file.trim() && !args.url) {
      const { text, isError } = await sendFile(args);
      return send({ jsonrpc: "2.0", id: message.id, result: { content: [{ type: "text", text }], isError } });
    }
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(version ? { "MCP-Protocol-Version": version } : {}) },
      body: line,
    });
    if (res.status === 202) return;
    const text = await res.text();
    let answer;
    try {
      answer = JSON.parse(text);
    } catch {
      // The reader's own refusal — not its owner, or not reached through its address — is plain words
      throw new Error(text.trim().slice(0, 300) || `HTTP ${res.status}`);
    }
    if (message?.method === "initialize" && typeof answer?.result?.protocolVersion === "string") version = answer.result.protocolVersion;
    // A refusal that names no request is given the id of the one it refuses
    if (asks && answer && !Array.isArray(answer) && answer.id === undefined) answer.id = message.id;
    send(answer);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.error(`[paper-reader] ${why}`);
    if (asks) send({ jsonrpc: "2.0", id: message.id, error: { code: -32000, message: `The library could not be reached at ${url}: ${why}` } });
  }
}

// One at a time, in the order given
let last = Promise.resolve();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (line.trim()) last = last.then(() => pass(line));
});
lines.on("close", () => void last.then(() => process.exit(0)));
