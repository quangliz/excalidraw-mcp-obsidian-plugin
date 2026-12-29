import type { ServerResponse } from "node:http";
import { MCP_TOOLS } from "../shared/mcp-tools.ts";
import { validateVaultRelativePath, type BridgeAction } from "../shared/protocol.ts";
import type {
  ExportImageOutput,
  LayoutWarning,
  SearchLibraryItemsOutput,
} from "../shared/types.ts";
import type { BridgeHandlerMap } from "./handlers.ts";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const TOOL_SET = new Set<string>(MCP_TOOLS.map((t) => t.name));

const MUTATING_WARNING_ACTIONS = new Set<string>([
  "create_elements",
  "update_elements",
  "delete_elements",
  "connect_elements",
  "add_mermaid",
  "insert_library_items",
  "align_elements",
]);

function sendJsonRpc(
  res: ServerResponse,
  statusCode: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function makeRpcResult(
  id: string | number | null | undefined,
  result: unknown,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  };
}

function makeRpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message },
  };
}

function makeToolError(
  id: string | number | null | undefined,
  message: string,
): Record<string, unknown> {
  return makeRpcResult(id, {
    isError: true,
    content: [{ type: "text", text: message }],
  });
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeMutationPayload(res: Record<string, unknown>): Record<string, unknown> {
  const layoutWarnings = Array.isArray(res.layoutWarnings)
    ? (res.layoutWarnings as LayoutWarning[])
    : Array.isArray(res.warnings)
      ? (res.warnings as LayoutWarning[])
      : [];
  return { ...res, layoutWarnings };
}

function formatExportToolResult(
  args: Record<string, unknown>,
  rawRes: ExportImageOutput & Record<string, unknown>,
): Record<string, unknown> {
  const format = args.format === "svg" ? "svg" : "png";
  const savedPath =
    asNonEmptyString(rawRes.savedPath) ??
    asNonEmptyString((rawRes as { savedToPath?: unknown }).savedToPath) ??
    null;
  const elementCount =
    typeof rawRes.elementCount === "number"
      ? rawRes.elementCount
      : Array.isArray(args.ids)
        ? args.ids.length
        : undefined;

  if (format === "png") {
    const base64 = asNonEmptyString(rawRes.base64) ?? asNonEmptyString(rawRes.data);
    if (!base64) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Bridge export_image response for format 'png' did not include base64 image data.",
          },
        ],
      };
    }
    const mimeType = asNonEmptyString(rawRes.mimeType) ?? "image/png";
    const sizeBytes =
      typeof rawRes.sizeBytes === "number"
        ? rawRes.sizeBytes
        : Buffer.from(base64, "base64").byteLength;

    const metadata = {
      filePath: rawRes.filePath,
      format: "png",
      mimeType,
      sizeBytes,
      ...(elementCount !== undefined ? { elementCount } : {}),
      ...(typeof rawRes.width === "number" ? { width: rawRes.width } : {}),
      ...(typeof rawRes.height === "number" ? { height: rawRes.height } : {}),
      savedPath,
    };

    return {
      content: [
        { type: "text", text: JSON.stringify(metadata, null, 2) },
        { type: "image", data: base64, mimeType },
      ],
    };
  }

  const svgText =
    asNonEmptyString((rawRes as { svg?: unknown }).svg) ?? asNonEmptyString(rawRes.data);
  if (svgText === undefined) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: "Bridge export_image response for format 'svg' did not include SVG text.",
        },
      ],
    };
  }
  const mimeType = asNonEmptyString(rawRes.mimeType) ?? "image/svg+xml";
  const sizeBytes =
    typeof rawRes.sizeBytes === "number" ? rawRes.sizeBytes : Buffer.byteLength(svgText, "utf8");

  const metadata = {
    filePath: rawRes.filePath,
    format: "svg",
    mimeType,
    sizeBytes,
    ...(elementCount !== undefined ? { elementCount } : {}),
    ...(typeof rawRes.width === "number" ? { width: rawRes.width } : {}),
    ...(typeof rawRes.height === "number" ? { height: rawRes.height } : {}),
    savedPath,
  };

  return {
    content: [
      { type: "text", text: JSON.stringify(metadata, null, 2) },
      { type: "text", text: svgText },
    ],
  };
}

export async function processMcpJsonRpcMessage(
  rawMsg: unknown,
  handlers: BridgeHandlerMap,
  version: string,
): Promise<Record<string, unknown> | null> {
  if (!rawMsg || typeof rawMsg !== "object" || Array.isArray(rawMsg)) {
    return makeRpcError(null, -32600, "Invalid Request");
  }

  const msg = rawMsg as JsonRpcRequest & { result?: unknown; error?: unknown };

  // Client JSON-RPC response (no method, has result or error) requires no server reply
  if (msg.method === undefined && ("result" in msg || "error" in msg)) {
    return null;
  }

  if (typeof msg.method !== "string" || msg.method.length === 0) {
    return makeRpcError(msg.id ?? null, -32600, "Invalid Request");
  }

  const method = msg.method;
  if (method === "notifications/initialized" || (msg.id === undefined && method.startsWith("notifications/"))) {
    return null;
  }

  if (method === "initialize") {
    return makeRpcResult(msg.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "excalidraw", version },
    });
  }

  if (method === "ping") {
    return makeRpcResult(msg.id, {});
  }

  if (method === "tools/list") {
    return makeRpcResult(msg.id, { tools: MCP_TOOLS });
  }

  if (method === "tools/call") {
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (!TOOL_SET.has(name)) {
      return makeToolError(msg.id, `Tool "${name}" not found.`);
    }

    if (name === "clear_scene" && args.confirm !== true) {
      return makeToolError(
        msg.id,
        "Refusing to clear scene: 'confirm' must be explicitly set to true.",
      );
    }

    if (name === "export_image") {
      const requestedSavePath = args.saveToVaultPath ?? args.outputPath;
      if (requestedSavePath !== undefined) {
        if (typeof requestedSavePath !== "string") {
          return makeToolError(msg.id, "saveToVaultPath must be a string.");
        }
        const check = validateVaultRelativePath(requestedSavePath);
        if (!check.ok) {
          return makeToolError(
            msg.id,
            `Invalid vault-relative saveToVaultPath "${requestedSavePath}": ${check.error}`,
          );
        }
      }
    }

    try {
      const handler = handlers[name as BridgeAction] as (input: unknown) => Promise<unknown>;
      const forwardArgs =
        name === "export_image"
          ? {
              ...args,
              format: args.format === "svg" ? "svg" : "png",
              ...(args.saveToVaultPath !== undefined || args.outputPath !== undefined
                ? {
                    saveToVaultPath: args.saveToVaultPath ?? args.outputPath,
                    outputPath: args.saveToVaultPath ?? args.outputPath,
                  }
                : {}),
            }
          : args;

      const rawOutput = await handler(forwardArgs);

      if (name === "export_image") {
        return makeRpcResult(
          msg.id,
          formatExportToolResult(args, rawOutput as ExportImageOutput & Record<string, unknown>),
        );
      }

      if (name === "search_library_items") {
        const { preview, ...listing } = rawOutput as SearchLibraryItemsOutput;
        return makeRpcResult(msg.id, {
          content: [
            { type: "text", text: JSON.stringify(listing, null, 2) },
            ...(preview ? [{ type: "image", data: preview.data, mimeType: preview.mimeType }] : []),
          ],
        });
      }

      const payload =
        MUTATING_WARNING_ACTIONS.has(name) || name === "check_layout"
          ? normalizeMutationPayload((rawOutput ?? {}) as Record<string, unknown>)
          : rawOutput;

      return makeRpcResult(msg.id, {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return makeToolError(msg.id, message);
    }
  }

  // Unknown notification (no id) does not produce a response per JSON-RPC 2.0
  if (msg.id === undefined) {
    return null;
  }

  return makeRpcError(msg.id, -32601, `Method not found: ${method}`);
}

export async function handleMcpJsonRpc(
  payload: JsonRpcRequest | unknown[],
  res: ServerResponse,
  handlers: BridgeHandlerMap,
  version: string,
): Promise<void> {
  if (Array.isArray(payload)) {
    if (payload.length === 0) {
      sendJsonRpc(res, 400, makeRpcError(null, -32600, "Invalid Request"));
      return;
    }

    const responses: Record<string, unknown>[] = [];
    for (const item of payload) {
      const response = await processMcpJsonRpcMessage(item, handlers, version);
      if (response !== null) {
        responses.push(response);
      }
    }

    if (responses.length === 0) {
      res.writeHead(202);
      res.end();
      return;
    }

    sendJsonRpc(res, 200, responses);
    return;
  }

  const response = await processMcpJsonRpcMessage(payload, handlers, version);
  if (response === null) {
    res.writeHead(202);
    res.end();
    return;
  }

  sendJsonRpc(res, 200, response);
}
