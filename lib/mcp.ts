// The Model Context Protocol, as much of it as a server that offers tools and
// nothing else has to speak: an assistant introduces itself, asks what tools
// there are, and calls them. Each message is a JSON-RPC object, answered on
// its own — nothing is remembered between two of them, so there are no
// sessions and no stream to keep open.
//
// Pure: a message in, what to answer out. The HTTP around it is
// app/api/mcp/route.ts; the tools are lib/library-tools.ts.

// The revisions of the protocol this speaks, newest first. Asked for one of
// them, the server answers in it; asked for any other, it offers the newest.
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export type McpTool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  // Set on a tool that changes something; every other tool only reads
  writes?: boolean;
  // Set, with writes, on a tool that changes what is already there instead of
  // only adding to it
  changes?: boolean;
  /** What the tool found, as text. Throwing says it could not do what was asked. */
  run(args: Record<string, unknown>): Promise<string>;
};

export type McpServer = {
  name: string;
  title: string;
  version: string;
  // Read by the assistant once, when it connects: how to use the tools
  instructions: string;
  tools: McpTool[];
};

/** An HTTP answer: 202 with nothing when the message wanted no reply. */
export type McpReply = { status: number; body?: unknown };

type Id = string | number;
type Answer = { jsonrpc: "2.0"; id: Id; result: unknown } | { jsonrpc: "2.0"; id?: Id; error: { code: number; message: string } };

const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isId = (value: unknown): value is Id => typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
const failure = (id: Id | undefined, code: number, message: string): Answer => ({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), error: { code, message } });

// What a tool is said to do, which an assistant's own app goes by when it
// decides whether to ask before running it. A tool reads, and reads only this
// library, unless it says it writes: then it adds, and may fetch from the
// web. One that also changes what is there is said to — the mark an app asks
// its user about most readily.
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const CHANGES = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true };

async function call(method: string, params: Record<string, unknown>, server: McpServer): Promise<{ result: unknown } | { code: number; message: string }> {
  if (method === "initialize") {
    const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
    return {
      result: {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: server.name, title: server.title, version: server.version },
        instructions: server.instructions,
      },
    };
  }
  if (method === "ping") return { result: {} };
  if (method === "tools/list") {
    return {
      result: {
        tools: server.tools.map((tool) => ({
          name: tool.name,
          title: tool.title,
          description: tool.description,
          inputSchema: tool.inputSchema,
          annotations: { title: tool.title, ...(tool.writes ? (tool.changes ? CHANGES : WRITES) : READ_ONLY) },
        })),
      },
    };
  }
  if (method === "tools/call") {
    const tool = server.tools.find((t) => t.name === params.name);
    if (!tool) return { code: INVALID_PARAMS, message: `Unknown tool: ${typeof params.name === "string" ? params.name : "(none named)"}` };
    if (params.arguments !== undefined && !isObject(params.arguments)) return { code: INVALID_PARAMS, message: "A tool's arguments are an object." };
    // A tool that could not do what was asked says so as its result, where
    // the assistant reads it and can try again; it is not a protocol error
    try {
      return { result: { content: [{ type: "text", text: await tool.run((params.arguments as Record<string, unknown>) ?? {}) }], isError: false } };
    } catch (error) {
      return { result: { content: [{ type: "text", text: error instanceof Error ? error.message : "The tool failed." }], isError: true } };
    }
  }
  return { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` };
}

// One message: an answer for a request, nothing for a notification or for an
// answer of the assistant's own
async function answerOne(message: unknown, server: McpServer): Promise<{ answer?: Answer; invalid?: boolean }> {
  if (!isObject(message) || message.jsonrpc !== "2.0") return { answer: failure(undefined, INVALID_REQUEST, "Not a JSON-RPC 2.0 message."), invalid: true };
  if (typeof message.method !== "string") {
    // An answer to something the server asked: it asks nothing, and takes it
    if (isId(message.id) && ("result" in message || "error" in message)) return {};
    return { answer: failure(undefined, INVALID_REQUEST, "A message names a method."), invalid: true };
  }
  if (message.id === undefined) return {}; // a notification: initialized, cancelled
  if (!isId(message.id)) return { answer: failure(undefined, INVALID_REQUEST, "A request's id is a string or a number."), invalid: true };
  if (message.params !== undefined && !isObject(message.params)) return { answer: failure(message.id, INVALID_PARAMS, "A request's params are an object.") };
  const outcome = await call(message.method, (message.params as Record<string, unknown>) ?? {}, server);
  return { answer: "result" in outcome ? { jsonrpc: "2.0", id: message.id, result: outcome.result } : failure(message.id, outcome.code, outcome.message) };
}

/**
 * What to answer to the body of one POST: a single message, or — as the
 * protocol's earlier revisions allowed — several in an array.
 */
export async function answerMcp(body: unknown, server: McpServer): Promise<McpReply> {
  if (Array.isArray(body)) {
    if (!body.length) return { status: 400, body: failure(undefined, INVALID_REQUEST, "An empty batch.") };
    const answers: Answer[] = [];
    for (const message of body) {
      const { answer } = await answerOne(message, server);
      if (answer) answers.push(answer);
    }
    return answers.length ? { status: 200, body: answers } : { status: 202 };
  }
  const { answer, invalid } = await answerOne(body, server);
  if (!answer) return { status: 202 };
  return { status: invalid ? 400 : 200, body: answer };
}
