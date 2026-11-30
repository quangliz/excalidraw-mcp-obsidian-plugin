import type { ServerResponse } from "node:http";
import { MCP_TOOLS } from "../shared/mcp-tools.ts";
import { validateVaultRelativePath, type BridgeAction } from "../shared/protocol.ts";
import type { ExportImageOutput, LayoutWarning } from "../shared/types.ts";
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
  "align_elements",
]);

function sendJsonRpc(
  res: ServerResponse,
  statusCode: number,
  body: Record<string, unknown>,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function sendRpcResult(
  res: ServerResponse,
  id: string | number | null | undefined,
  result: unknown,
): void {
  sendJsonRpc(res, 200, {
    jsonrpc: "2.0",
    id: id ?? null,
    result,
  });
}

function sendToolError(
  res: ServerResponse,
  id: string | number | null | undefined,
  message: string,
): void {
  sendRpcResult(res, id, {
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

export async function handleMcpJsonRpc(
  msg: JsonRpcRequest,
  res: ServerResponse,
  handlers: BridgeHandlerMap,
  version: string,
): Promise<void> {
  const method = typeof msg.method === "string" ? msg.method : "";
  if (method === "notifications/initialized" || (msg.id === undefined && method.startsWith("notifications/"))) {
    res.writeHead(202);
    res.end();
    return;
  }

  if (method === "initialize") {
    sendRpcResult(res, msg.id, {
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "excalidraw", version },
    });
    return;
  }

  if (method === "ping") {
    sendRpcResult(res, msg.id, {});
    return;
  }

  if (method === "tools/list") {
    sendRpcResult(res, msg.id, { tools: MCP_TOOLS });
    return;
  }

  if (method === "tools/call") {
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    if (!TOOL_SET.has(name)) {
      sendToolError(res, msg.id, `Tool "${name}" not found.`);
      return;
    }

    if (name === "clear_scene" && args.confirm !== true) {
      sendToolError(res, msg.id, "Refusing to clear scene: 'confirm' must be explicitly set to true.");
      return;
    }

    if (name === "export_image") {
      const requestedSavePath = args.saveToVaultPath ?? args.outputPath;
      if (requestedSavePath !== undefined) {
        if (typeof requestedSavePath !== "string") {
          sendToolError(res, msg.id, "saveToVaultPath must be a string.");
          return;
        }
        const check = validateVaultRelativePath(requestedSavePath);
        if (!check.ok) {
          sendToolError(
            res,
            msg.id,
            `Invalid vault-relative saveToVaultPath "${requestedSavePath}": ${check.error}`,
          );
          return;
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
        sendRpcResult(
          res,
          msg.id,
          formatExportToolResult(args, rawOutput as ExportImageOutput & Record<string, unknown>),
        );
        return;
      }

      const payload =
        MUTATING_WARNING_ACTIONS.has(name) || name === "check_layout"
          ? normalizeMutationPayload((rawOutput ?? {}) as Record<string, unknown>)
          : rawOutput;

      sendRpcResult(res, msg.id, {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      sendToolError(res, msg.id, message);
    }
    return;
  }

  sendJsonRpc(res, 200, {
    jsonrpc: "2.0",
    id: msg.id ?? null,
    error: {
      code: -32601,
      message: `Method not found: ${method}`,
    },
  });
}
