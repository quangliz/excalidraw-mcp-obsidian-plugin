import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { MCP_TOOLS } from "../src/shared/mcp-tools.ts";
import { BRIDGE_ACTIONS } from "../src/shared/protocol.ts";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const TOKEN = "relay-token";

/** Fake plugin /mcp endpoint that echoes tools/call arguments back. */
function startMockBridge() {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    requests.push({ url: req.url, auth: req.headers.authorization, body });
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end(JSON.stringify({ ok: false }));
      return;
    }
    const result = { content: [{ type: "text", text: JSON.stringify(body.params) }] };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port, requests }));
  });
}

function getUnusedPort() {
  return new Promise((resolve) => {
    const srv = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Spawn the stdio relay; returns a request(id, method, params) helper. */
function startRelay(env) {
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", "--no-warnings", path.join(repoRoot, "src/mcp/index.ts")],
    { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "inherit"] },
  );
  const pending = new Map();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const msg = JSON.parse(line);
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  });
  return {
    request(id, method, params) {
      return new Promise((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    notify(method) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method })}\n`);
    },
    close: () => child.kill(),
  };
}

describe("MCP tool schemas", () => {
  it("covers every BRIDGE_ACTION with a valid object schema", () => {
    assert.deepEqual(MCP_TOOLS.map((t) => t.name).sort(), [...BRIDGE_ACTIONS].sort());
    for (const tool of MCP_TOOLS) {
      assert.equal(tool.inputSchema.type, "object");
      assert.ok(tool.description.length > 0);
      assertNoTupleJsonSchema(tool.inputSchema, tool.name);
    }
  });

  function assertNoTupleJsonSchema(node, at) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach((item, idx) => assertNoTupleJsonSchema(item, `${at}[${idx}]`));
      return;
    }
    assert.equal(Array.isArray(node.items), false, `${at}: tuple 'items' breaks MCP clients`);
    assert.equal("additionalItems" in node, false, `${at}: 'additionalItems' breaks MCP clients`);
    for (const [k, v] of Object.entries(node)) assertNoTupleJsonSchema(v, `${at}.${k}`);
  }
});

describe("stdio relay (src/mcp/index.ts)", () => {
  let bridge;
  before(async () => {
    bridge = await startMockBridge();
  });
  after(() => bridge.server.close());

  it("answers initialize and tools/list locally, even with the bridge offline", async () => {
    const relay = startRelay({ OBSIDIAN_EXCALIDRAW_MCP_PORT: String(await getUnusedPort()) });
    try {
      const init = await relay.request(1, "initialize", { protocolVersion: "2025-03-26" });
      assert.deepEqual(init.result.capabilities, { tools: {} });
      relay.notify("notifications/initialized");
      const list = await relay.request(2, "tools/list", {});
      assert.equal(list.result.tools.length, BRIDGE_ACTIONS.length);
      const ping = await relay.request(3, "ping", {});
      assert.deepEqual(ping.result, {});
    } finally {
      relay.close();
    }
  });

  it("forwards tools/call to /mcp with Bearer auth and relays the response", async () => {
    bridge.requests.length = 0;
    const relay = startRelay({
      OBSIDIAN_EXCALIDRAW_MCP_PORT: String(bridge.port),
      OBSIDIAN_EXCALIDRAW_MCP_TOKEN: TOKEN,
    });
    try {
      const params = { name: "get_scene_info", arguments: { filePath: "a.excalidraw.md" } };
      const res = await relay.request("call-1", "tools/call", params);
      assert.equal(res.id, "call-1");
      assert.deepEqual(JSON.parse(res.result.content[0].text), params);
      assert.equal(bridge.requests.length, 1);
      assert.equal(bridge.requests[0].url, "/mcp");
      assert.equal(bridge.requests[0].auth, `Bearer ${TOKEN}`);
    } finally {
      relay.close();
    }
  });

  it("returns actionable isError results when offline or unauthorized", async () => {
    const closedPort = await getUnusedPort();
    const offline = startRelay({ OBSIDIAN_EXCALIDRAW_MCP_PORT: String(closedPort) });
    try {
      const res = await offline.request(1, "tools/call", { name: "get_scene_info", arguments: {} });
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, /Cannot connect to the Obsidian Excalidraw MCP bridge/);
      assert.match(res.result.content[0].text, new RegExp(String(closedPort)));
    } finally {
      offline.close();
    }

    const badToken = startRelay({
      OBSIDIAN_EXCALIDRAW_MCP_PORT: String(bridge.port),
      OBSIDIAN_EXCALIDRAW_MCP_TOKEN: "wrong",
    });
    try {
      const res = await badToken.request(1, "tools/call", { name: "get_scene_info", arguments: {} });
      assert.equal(res.result.isError, true);
      assert.match(res.result.content[0].text, /Unauthorized/);
      assert.match(res.result.content[0].text, /OBSIDIAN_EXCALIDRAW_MCP_TOKEN/);
    } finally {
      badToken.close();
    }
  });

  it("rejects an invalid port at startup", async () => {
    await assert.rejects(
      execFileAsync(
        process.execPath,
        ["--experimental-strip-types", "--no-warnings", path.join(repoRoot, "src/mcp/index.ts")],
        { env: { ...process.env, OBSIDIAN_EXCALIDRAW_MCP_PORT: "99999" } },
      ),
      /Invalid OBSIDIAN_EXCALIDRAW_MCP_PORT/,
    );
  });
});

describe("scripts/deploy-vault.mjs", () => {
  it("--dry-run runs cleanly", async () => {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [path.join(repoRoot, "scripts/deploy-vault.mjs"), "--dry-run", "--vault", "/tmp/example-obsidian-vault"],
      { cwd: repoRoot },
    );
    assert.equal(stderr, "");
    assert.match(stdout, /\[dry-run\] Target plugin directory: \/tmp\/example-obsidian-vault\/\.obsidian\/plugins\/excalidraw-mcp-antidian/);
    assert.match(stdout, /manifest\.json/);
    assert.match(stdout, /main\.js/);
  });
});
