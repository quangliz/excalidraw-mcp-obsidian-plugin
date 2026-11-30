import { createInterface } from "node:readline";
import { MCP_TOOLS } from "../shared/mcp-tools.ts";
import { DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT } from "../shared/protocol.ts";

// Thin stdio <-> HTTP relay. The plugin's /mcp endpoint owns all tool behavior;
// the static handshake is answered locally so tools are listed even while
// Obsidian is closed, and startup stays dependency-free.

type JsonRpcId = string | number | null;

interface JsonRpcMessage {
  id?: JsonRpcId;
  method?: unknown;
}

interface BridgeConfig {
  host: string;
  port: number;
  token: string;
}

const TIMEOUT_MS = 30_000;

// node:http takes ~50ms to load, roughly doubling startup; keep it off the
// handshake path and load it after tools/list (or on the first forward).
let httpModule: Promise<typeof import("node:http")> | undefined;
const loadHttp = () => (httpModule ??= import("node:http"));

function readConfig(env: NodeJS.ProcessEnv): BridgeConfig {
  const rawPort = env.OBSIDIAN_EXCALIDRAW_MCP_PORT?.trim();
  const port = rawPort ? Number(rawPort) : DEFAULT_BRIDGE_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `Invalid OBSIDIAN_EXCALIDRAW_MCP_PORT value "${rawPort}". Expected an integer between 1 and 65535.`,
    );
  }
  return {
    host: env.OBSIDIAN_EXCALIDRAW_MCP_HOST?.trim() || DEFAULT_BRIDGE_HOST,
    port,
    token: env.OBSIDIAN_EXCALIDRAW_MCP_TOKEN?.trim() || "",
  };
}

async function postMcp(cfg: BridgeConfig, body: string): Promise<{ status: number; text: string }> {
  const { request } = await loadHttp();
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: cfg.host,
        port: cfg.port,
        path: "/mcp",
        method: "POST",
        timeout: TIMEOUT_MS,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "Content-Length": Buffer.byteLength(body),
          ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }),
        );
        res.on("error", reject);
      },
    );
    req.on("timeout", () =>
      req.destroy(Object.assign(new Error(`timed out after ${TIMEOUT_MS}ms`), { code: "ETIMEDOUT" })),
    );
    req.on("error", reject);
    req.end(body);
  });
}

function describeFailure(cfg: BridgeConfig, err: unknown): string {
  const baseUrl = `http://${cfg.host}:${cfg.port}`;
  const code = (err as { code?: unknown })?.code;
  if (code === "ECONNREFUSED") {
    return (
      `Cannot connect to the Obsidian Excalidraw MCP bridge at ${baseUrl}. ` +
      `Ensure Obsidian is running, the Excalidraw MCP plugin is enabled, and the bridge is listening on port ${cfg.port}.`
    );
  }
  const message = err instanceof Error ? err.message : String(err);
  return `Bridge request to ${baseUrl} failed: ${message}`;
}

function write(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

async function forward(cfg: BridgeConfig, msg: JsonRpcMessage, line: string): Promise<void> {
  let failure: string;
  try {
    const { status, text } = await postMcp(cfg, line);
    if (status === 200 && text) {
      process.stdout.write(`${text}\n`);
      return;
    }
    if (status === 202) return;
    failure =
      status === 401
        ? `Unauthorized (HTTP 401) from the Obsidian Excalidraw MCP bridge. ` +
          `Set OBSIDIAN_EXCALIDRAW_MCP_TOKEN to match the Auth Token in Obsidian -> Settings -> Excalidraw MCP.`
        : `Bridge returned HTTP ${status}: ${text.slice(0, 200)}`;
  } catch (err) {
    failure = describeFailure(cfg, err);
  }

  if (msg.method === "tools/call") {
    write({ id: msg.id, result: { isError: true, content: [{ type: "text", text: failure }] } });
  } else {
    write({ id: msg.id, error: { code: -32603, message: failure } });
  }
}

function handleLine(cfg: BridgeConfig, line: string): void {
  if (!line.trim()) return;

  let msg: JsonRpcMessage;
  try {
    msg = JSON.parse(line) as JsonRpcMessage;
  } catch {
    write({ id: null, error: { code: -32700, message: "Parse error" } });
    return;
  }

  // Notifications and client responses need no reply.
  if (msg.id === undefined || typeof msg.method !== "string") return;

  switch (msg.method) {
    case "initialize":
      write({
        id: msg.id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "obsidian-excalidraw-mcp", version: "0.1.0" },
        },
      });
      return;
    case "ping":
      write({ id: msg.id, result: {} });
      return;
    case "tools/list":
      write({ id: msg.id, result: { tools: MCP_TOOLS } });
      setImmediate(() => void loadHttp());
      return;
    default:
      void forward(cfg, msg, line);
  }
}

try {
  const cfg = readConfig(process.env);
  createInterface({ input: process.stdin }).on("line", (line) => handleLine(cfg, line));
} catch (err) {
  process.stderr.write(
    `[obsidian-excalidraw-mcp] Fatal startup error: ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
}
