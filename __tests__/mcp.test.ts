import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { answerMcp, PROTOCOL_VERSIONS, type McpServer } from "../lib/mcp.js";

// The protocol an assistant connects with, for a server that has tools and
// nothing else: what each message is answered with, and which get no answer.

const server: McpServer = {
  name: "library",
  title: "A library",
  version: "1.0.0",
  instructions: "Read the profile first.",
  tools: [
    {
      name: "echo",
      title: "Echo",
      description: "Says it back.",
      inputSchema: { type: "object", properties: { words: { type: "string" } }, required: ["words"] },
      run: async (args) => `You said ${String(args.words)}`,
    },
    {
      name: "broken",
      title: "Broken",
      description: "Never works.",
      inputSchema: { type: "object", properties: {} },
      run: async () => {
        throw new Error("There is no such paper.");
      },
    },
  ],
};

const ask = (method: string, params?: unknown, id: string | number = 1) => answerMcp({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }, server);
type Body = { id?: unknown; result?: Record<string, unknown>; error?: { code: number; message: string } };
const bodyOf = (reply: { body?: unknown }) => reply.body as Body;

describe("an assistant introducing itself", () => {
  test("is answered in the revision it asked for, with what the server is and how to use it", async () => {
    const reply = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "2" } }, "init-1");
    assert.equal(reply.status, 200);
    const { id, result } = bodyOf(reply);
    assert.equal(id, "init-1");
    assert.equal(result!.protocolVersion, "2025-06-18");
    assert.deepEqual(result!.capabilities, { tools: { listChanged: false } });
    assert.deepEqual(result!.serverInfo, { name: "library", title: "A library", version: "1.0.0" });
    assert.equal(result!.instructions, "Read the profile first.");
  });

  test("is offered the newest revision when it asks for one the server does not speak", async () => {
    for (const asked of ["2099-01-01", undefined]) {
      const { result } = bodyOf(await ask("initialize", { protocolVersion: asked }));
      assert.equal(result!.protocolVersion, PROTOCOL_VERSIONS[0]);
    }
  });

  test("gets an empty answer to a ping", async () => {
    assert.deepEqual(bodyOf(await ask("ping", undefined, 7)), { jsonrpc: "2.0", id: 7, result: {} });
  });
});

describe("the tools", () => {
  test("are listed with what they take, each marked as only reading", async () => {
    const { result } = bodyOf(await ask("tools/list"));
    const tools = result!.tools as { name: string; title: string; description: string; inputSchema: unknown; annotations: Record<string, unknown> }[];
    assert.deepEqual(tools.map((t) => t.name), ["echo", "broken"]);
    assert.equal(tools[0].description, "Says it back.");
    assert.deepEqual(tools[0].inputSchema, server.tools[0].inputSchema);
    assert.equal(tools[0].annotations.readOnlyHint, true);
    assert.equal(tools[0].annotations.destructiveHint, false);
    assert.equal(tools[0].annotations.openWorldHint, false);
    // The function that runs a tool is not something to send
    assert.equal("run" in tools[0], false);
  });

  test("one that changes something is said to, so the assistant's app can ask first", async () => {
    const adds: McpServer = { ...server, tools: [...server.tools, { name: "add", title: "Add", description: "Adds.", inputSchema: { type: "object" }, writes: true, run: async () => "added" }] };
    const { result } = bodyOf(await answerMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, adds));
    const tools = result!.tools as { name: string; annotations: Record<string, unknown> }[];
    assert.deepEqual(tools.find((t) => t.name === "add")!.annotations, { title: "Add", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true });
    assert.equal(tools.find((t) => t.name === "echo")!.annotations.readOnlyHint, true);
    assert.equal("writes" in tools[2], false);
  });

  test("one that changes what is already there is said to do more than add", async () => {
    const moves: McpServer = { ...server, tools: [...server.tools, { name: "move", title: "Move", description: "Moves.", inputSchema: { type: "object" }, writes: true, changes: true, run: async () => "moved" }] };
    const { result } = bodyOf(await answerMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, moves));
    const tools = result!.tools as { name: string; annotations: Record<string, unknown> }[];
    assert.deepEqual(tools.find((t) => t.name === "move")!.annotations, { title: "Move", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true });
    assert.equal("changes" in tools.find((t) => t.name === "move")!, false);
  });

  test("a call is answered with what the tool found, as text", async () => {
    const { result } = bodyOf(await ask("tools/call", { name: "echo", arguments: { words: "你好" } }));
    assert.deepEqual(result, { content: [{ type: "text", text: "You said 你好" }], isError: false });
  });

  test("a tool that could not do it says so in its result, where the assistant reads it", async () => {
    const reply = await ask("tools/call", { name: "broken" });
    assert.equal(reply.status, 200);
    assert.deepEqual(bodyOf(reply).result, { content: [{ type: "text", text: "There is no such paper." }], isError: true });
  });

  test("a tool that does not exist, or arguments that are not an object, are the caller's mistake", async () => {
    const unknown = bodyOf(await ask("tools/call", { name: "delete_everything", arguments: {} }));
    assert.equal(unknown.error!.code, -32602);
    assert.match(unknown.error!.message, /Unknown tool: delete_everything/);
    assert.equal(unknown.result, undefined);
    assert.equal(bodyOf(await ask("tools/call", { name: "echo", arguments: "words" })).error!.code, -32602);
  });
});

describe("everything else", () => {
  test("a notification, and an answer of the assistant's own, are taken and get no reply", async () => {
    assert.deepEqual(await answerMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, server), { status: 202 });
    assert.deepEqual(await answerMcp({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 3 } }, server), { status: 202 });
    assert.deepEqual(await answerMcp({ jsonrpc: "2.0", id: 4, result: {} }, server), { status: 202 });
  });

  test("a method the server does not have is said not to exist", async () => {
    for (const method of ["resources/list", "prompts/list", "tools/delete"]) {
      const reply = await ask(method, {}, 9);
      assert.equal(reply.status, 200);
      assert.equal(bodyOf(reply).error!.code, -32601);
      assert.equal(bodyOf(reply).id, 9);
    }
  });

  test("what is not a message at all is refused", async () => {
    for (const bad of [null, "initialize", 3, { id: 1, method: "ping" }, { jsonrpc: "2.0", id: 1 }, { jsonrpc: "2.0", id: null, method: "ping" }, { jsonrpc: "2.0", id: {}, method: "ping" }]) {
      const reply = await answerMcp(bad, server);
      assert.equal(reply.status, 400, JSON.stringify(bad));
      assert.equal(bodyOf(reply).error!.code, -32600);
    }
    assert.equal(bodyOf(await ask("tools/call", ["echo"])).error!.code, -32602);
  });

  test("several messages in one request are each answered, in order", async () => {
    const reply = await answerMcp(
      [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "echo", arguments: { words: "a" } } },
      ],
      server
    );
    assert.equal(reply.status, 200);
    assert.deepEqual((reply.body as Body[]).map((b) => b.id), [1, 2]);
    assert.deepEqual(await answerMcp([{ jsonrpc: "2.0", method: "notifications/initialized" }], server), { status: 202 });
    assert.equal((await answerMcp([], server)).status, 400);
  });
});
