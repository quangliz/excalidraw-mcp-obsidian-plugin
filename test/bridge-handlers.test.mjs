import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { BridgeServer } from "../src/plugin/bridge-server.ts";
import { buildAntidianMcpServerDescriptor } from "../src/plugin/companion-descriptor.ts";
import { collectBoundElementClosure, ObsidianEaAdapter } from "../src/plugin/ea-adapter.ts";
import { createBridgeHandlers } from "../src/plugin/handlers.ts";
import { computeRestackOrder } from "../src/plugin/restack-order.ts";
import { MCP_TOOLS } from "../src/shared/mcp-tools.ts";

function createMockAdapter(initialElements = []) {
  let nextId = 1;
  let elements = initialElements.map((el) => structuredClone(el));
  let selectedIds = [];
  let lastExportCall = null;
  const savedFiles = new Map();

  const snapshotAll = (includeDeleted = false) =>
    elements
      .filter((el) => includeDeleted || !el.isDeleted)
      .map((el) => structuredClone(el));

  return {
    get state() {
      return { elements, selectedIds, lastExportCall, savedFiles };
    },
    setSelectedIds(ids) {
      selectedIds = [...ids];
    },
    isAvailable() {
      return true;
    },
    getActiveFilePath() {
      return "Drawings/test.excalidraw.md";
    },
    async getSceneElements(filePath, includeDeleted = false) {
      return {
        filePath: filePath ?? "Drawings/test.excalidraw.md",
        title: "test",
        activeViewType: "excalidraw",
        appState: {
          viewBackgroundColor: "#ffffff",
          gridSize: null,
          theme: "light",
          scrollX: 0,
          scrollY: 0,
          zoom: 1,
        },
        elements: snapshotAll(includeDeleted),
      };
    },
    async getSelectedElementIds(filePath) {
      return {
        filePath: filePath ?? "Drawings/test.excalidraw.md",
        selectedIds: [...selectedIds],
      };
    },
    async setView(input) {
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        scrollX: input.scrollX ?? 10,
        scrollY: input.scrollY ?? 20,
        zoom: input.zoom ?? 1,
        ...(input.targetElementIds ? { focusedElementIds: input.targetElementIds } : {}),
      };
    },
    async createElements(input) {
      const createdIds = [];
      const createdElements = [];
      for (const spec of input.elements) {
        const id = spec.id ?? `el-${nextId++}`;
        const el = {
          id,
          type: spec.type,
          x: spec.x,
          y: spec.y,
          width: spec.width ?? 160,
          height: spec.height ?? 80,
          ...(spec.text !== undefined ? { text: spec.text } : {}),
          ...(spec.points !== undefined ? { points: spec.points } : {}),
          ...(spec.frameId !== undefined ? { frameId: spec.frameId } : {}),
          ...(spec.groupIds !== undefined ? { groupIds: spec.groupIds } : {}),
          ...(spec.startBinding !== undefined ? { startBinding: spec.startBinding } : {}),
          ...(spec.endBinding !== undefined ? { endBinding: spec.endBinding } : {}),
          ...(spec.fontSize !== undefined ? { fontSize: spec.fontSize } : {}),
        };
        elements.push(el);
        createdIds.push(id);
        createdElements.push(structuredClone(el));

        const labelText = spec.label?.text ?? (spec.type !== "text" ? spec.text : undefined);
        if (labelText && (spec.type === "rectangle" || spec.type === "ellipse" || spec.type === "diamond")) {
          const textId = `text-${nextId++}`;
          const textEl = {
            id: textId,
            type: "text",
            x: el.x + 10,
            y: el.y + 10,
            width: Math.max(20, el.width - 20),
            height: Math.max(20, el.height - 20),
            text: labelText,
            fontSize: spec.label?.fontSize ?? 20,
            containerId: id,
          };
          el.boundElements = [{ id: textId, type: "text" }];
          elements.push(textEl);
          createdIds.push(textId);
          createdElements.push(structuredClone(textEl));
        }
      }
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        createdIds,
        createdElements,
        allElements: snapshotAll(false),
      };
    },
    async updateElements(input) {
      const updatedIds = [];
      const notFoundIds = [];
      const updatedElements = [];
      for (const patch of input.updates) {
        const el = elements.find((item) => item.id === patch.id && !item.isDeleted);
        if (!el) {
          notFoundIds.push(patch.id);
          continue;
        }
        Object.assign(el, patch);
        updatedIds.push(patch.id);
        updatedElements.push(structuredClone(el));
      }
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        updatedIds,
        notFoundIds,
        updatedElements,
        allElements: snapshotAll(false),
      };
    },
    async deleteElements(input) {
      const active = snapshotAll(false);
      const seedIds = input.ids.filter((id) => active.some((el) => el.id === id));
      const notFoundIds = input.ids.filter((id) => !seedIds.includes(id));
      const deleteSet = input.deleteBoundElements
        ? collectBoundElementClosure(active, seedIds)
        : new Set(seedIds);
      elements = elements.filter((el) => !deleteSet.has(el.id));
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        deletedIds: Array.from(deleteSet),
        notFoundIds,
        allElements: snapshotAll(false),
      };
    },
    async connectElements(input) {
      const fromEl = elements.find((el) => el.id === input.fromId && !el.isDeleted);
      const toEl = elements.find((el) => el.id === input.toId && !el.isDeleted);
      if (!fromEl || !toEl) {
        throw new Error("Missing element to connect");
      }
      const arrowId = `arrow-${nextId++}`;
      const startX = fromEl.x + fromEl.width;
      const startY = fromEl.y + fromEl.height / 2;
      const endX = toEl.x;
      const endY = toEl.y + toEl.height / 2;
      const arrow = {
        id: arrowId,
        type: "arrow",
        x: startX,
        y: startY,
        width: endX - startX,
        height: endY - startY,
        points: [
          [0, 0],
          [endX - startX, endY - startY],
        ],
        startBinding: { elementId: fromEl.id },
        endBinding: { elementId: toEl.id },
      };
      elements.push(arrow);
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        arrowId,
        createdElements: [structuredClone(arrow)],
        allElements: snapshotAll(false),
      };
    },
    async addMermaid(input) {
      const id = `mermaid-${nextId++}`;
      const rect = { id, type: "rectangle", x: input.offsetX ?? 0, y: input.offsetY ?? 0, width: 140, height: 60 };
      elements.push(rect);
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        createdIds: [id],
        createdElements: [structuredClone(rect)],
        allElements: snapshotAll(false),
      };
    },
    async applyElementPositions(filePath, patches) {
      const updatedElements = [];
      for (const patch of patches) {
        const el = elements.find((item) => item.id === patch.id);
        if (el) {
          el.x = patch.x;
          el.y = patch.y;
          updatedElements.push(structuredClone(el));
        }
      }
      return {
        filePath: filePath ?? "Drawings/test.excalidraw.md",
        updatedElements,
      };
    },
    async restackElements(filePath, ids, direction) {
      const active = elements.filter((el) => !el.isDeleted);
      const { restackedIds, orderedIds } = computeRestackOrder(
        active.map((el) => el.id),
        ids,
        direction,
      );
      const byId = new Map(active.map((el) => [el.id, el]));
      elements = [
        ...orderedIds.map((id) => byId.get(id)),
        ...elements.filter((el) => el.isDeleted),
      ];
      return {
        filePath: filePath ?? "Drawings/test.excalidraw.md",
        restackedIds,
        order: orderedIds,
      };
    },
    async clearScene(filePath) {
      const clearedCount = elements.filter((el) => !el.isDeleted).length;
      elements = [];
      return {
        filePath: filePath ?? "Drawings/test.excalidraw.md",
        clearedCount,
      };
    },
    async exportImage(input) {
      const active = snapshotAll(false);
      let exportedIds;
      if (input.ids && input.ids.length > 0) {
        const includeBound = input.includeBoundElements ?? true;
        exportedIds = includeBound
          ? Array.from(collectBoundElementClosure(active, input.ids))
          : [...input.ids];
      } else {
        exportedIds = active.map((el) => el.id);
      }

      const savePath = input.outputPath ?? input.saveToVaultPath;
      lastExportCall = { ...input, exportedIds };

      if (input.format === "png") {
        const b64 = Buffer.from(`png:${exportedIds.join(",")}`).toString("base64");
        if (savePath) savedFiles.set(savePath, b64);
        return {
          filePath: input.filePath ?? "Drawings/test.excalidraw.md",
          format: "png",
          mimeType: "image/png",
          data: b64,
          encoding: "base64",
          ...(savePath ? { savedToPath: savePath } : {}),
        };
      }

      const svg = `<svg data-ids="${exportedIds.join(",")}"></svg>`;
      if (savePath) savedFiles.set(savePath, svg);
      return {
        filePath: input.filePath ?? "Drawings/test.excalidraw.md",
        format: "svg",
        mimeType: "image/svg+xml",
        data: svg,
        encoding: "utf8",
        ...(savePath ? { savedToPath: savePath } : {}),
      };
    },
  };
}

describe("bridge server and handlers", () => {
  const servers = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const server = servers.pop();
      await server.stop();
    }
  });

  async function startTestServer(adapter, authToken = "") {
    const handlers = createBridgeHandlers(adapter);
    const server = new BridgeServer({
      port: 0,
      getAuthToken: () => authToken,
      handlers,
      adapter,
    });
    const addr = await server.start();
    servers.push(server);
    return { server, baseUrl: `http://${addr.host}:${addr.port}` };
  }

  it("responds to GET /health on 127.0.0.1 ephemeral port", async () => {
    const adapter = createMockAdapter();
    const { baseUrl } = await startTestServer(adapter, "secret-token");

    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.status, "ok");
    assert.equal(body.host, "127.0.0.1");
    assert.equal(body.authRequired, true);
    assert.equal(body.eaAvailable, true);
    assert.equal(body.activeFilePath, "Drawings/test.excalidraw.md");
  });

  it("rejects unauthorized requests and accepts valid Bearer token", async () => {
    const adapter = createMockAdapter();
    const { baseUrl } = await startTestServer(adapter, "top-secret-token");

    const missingAuth = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "get_scene_info", params: {} }),
    });
    assert.equal(missingAuth.status, 401);
    const missingBody = await missingAuth.json();
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.error.code, "UNAUTHORIZED");

    const wrongAuth = await fetch(`${baseUrl}/action/get_scene_info`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer wrong-token",
      },
      body: JSON.stringify({}),
    });
    assert.equal(wrongAuth.status, 401);

    const validAuth = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer top-secret-token",
      },
      body: JSON.stringify({ action: "get_scene_info", params: {}, requestId: "req-1" }),
    });
    assert.equal(validAuth.status, 200);
    const validBody = await validAuth.json();
    assert.equal(validBody.ok, true);
    assert.equal(validBody.requestId, "req-1");
    assert.equal(validBody.data.filePath, "Drawings/test.excalidraw.md");
  });

  it("create_elements returns fresh layoutWarnings from analyzeLayout", async () => {
    const adapter = createMockAdapter();
    const { baseUrl } = await startTestServer(adapter);

    const res = await fetch(`${baseUrl}/action/create_elements`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        elements: [
          { id: "a", type: "rectangle", x: 0, y: 0, width: 150, height: 80 },
          { id: "b", type: "rectangle", x: 80, y: 20, width: 150, height: 80 },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.data.createdIds, ["a", "b"]);
    assert.ok(Array.isArray(body.data.warnings));
    assert.equal(body.data.warnings.length, 1);
    assert.equal(body.data.warnings[0].type, "shape_overlap");
    assert.deepEqual(body.data.warnings[0].elementIds, ["a", "b"]);
  });

  it("clear_scene rejects unless confirm === true", async () => {
    const adapter = createMockAdapter([
      { id: "box-1", type: "rectangle", x: 0, y: 0, width: 100, height: 50 },
    ]);
    const { baseUrl } = await startTestServer(adapter);

    const rejected = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_scene", params: { confirm: false } }),
    });
    assert.equal(rejected.status, 400);
    const rejectedBody = await rejected.json();
    assert.equal(rejectedBody.ok, false);
    assert.equal(rejectedBody.error.code, "CONFIRMATION_REQUIRED");
    assert.equal(adapter.state.elements.length, 1);

    const accepted = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_scene", params: { confirm: true } }),
    });
    assert.equal(accepted.status, 200);
    const acceptedBody = await accepted.json();
    assert.equal(acceptedBody.ok, true);
    assert.equal(acceptedBody.data.clearedCount, 1);
    assert.equal(adapter.state.elements.length, 0);
  });

  it("align_elements aligns shapes, shifts bound text, and distributes evenly", async () => {
    const adapter = createMockAdapter([
      {
        id: "r1",
        type: "rectangle",
        x: 0,
        y: 10,
        width: 100,
        height: 50,
        boundElements: [{ id: "t1", type: "text" }],
      },
      {
        id: "t1",
        type: "text",
        x: 10,
        y: 20,
        width: 80,
        height: 30,
        text: "One",
        containerId: "r1",
      },
      { id: "r2", type: "rectangle", x: 50, y: 120, width: 100, height: 50 },
      { id: "r3", type: "rectangle", x: 300, y: 60, width: 100, height: 50 },
    ]);
    const handlers = createBridgeHandlers(adapter);

    const leftRes = await handlers.align_elements({
      ids: ["r1", "r2", "r3"],
      alignment: "left",
    });
    assert.deepEqual(leftRes.alignedIds, ["r1", "r2", "r3"]);
    for (const el of leftRes.elements) {
      assert.equal(el.x, 0);
    }

    // Re-position r1, r2, r3 horizontally and test distribute-horizontal + bound text shift
    await adapter.applyElementPositions(undefined, [
      { id: "r1", x: 0, y: 0 },
      { id: "t1", x: 10, y: 10 },
      { id: "r2", x: 40, y: 0 },
      { id: "r3", x: 400, y: 0 },
    ]);

    const distRes = await handlers.align_elements({
      ids: ["r1", "r2", "r3"],
      alignment: "distribute-horizontal",
    });
    const byId = new Map(distRes.elements.map((el) => [el.id, el]));
    assert.equal(byId.get("r1").x, 0);
    assert.equal(byId.get("r2").x, 200);
    assert.equal(byId.get("r3").x, 400);
  });

  it("restack_elements supports front, back, forward, and backward", async () => {
    const adapter = createMockAdapter([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50 },
      { id: "b", type: "rectangle", x: 100, y: 0, width: 50, height: 50 },
      { id: "c", type: "rectangle", x: 200, y: 0, width: 50, height: 50 },
    ]);
    const handlers = createBridgeHandlers(adapter);

    const frontRes = await handlers.restack_elements({ ids: ["a"], direction: "front" });
    assert.deepEqual(frontRes.order, ["b", "c", "a"]);

    const backRes = await handlers.restack_elements({ ids: ["a"], direction: "back" });
    assert.deepEqual(backRes.order, ["a", "b", "c"]);

    const forwardRes = await handlers.restack_elements({ ids: ["a"], direction: "forward" });
    assert.deepEqual(forwardRes.order, ["b", "a", "c"]);

    const backwardRes = await handlers.restack_elements({ ids: ["c"], direction: "backward" });
    assert.deepEqual(backwardRes.order, ["b", "c", "a"]);
  });

  it("restack_elements moves several targets together and keeps their relative order", async () => {
    const ids = ["a", "b", "c", "d", "e"];
    const adapter = createMockAdapter(
      ids.map((id, i) => ({ id, type: "rectangle", x: i * 100, y: 0, width: 50, height: 50 })),
    );
    const handlers = createBridgeHandlers(adapter);

    const front = await handlers.restack_elements({ ids: ["d", "b"], direction: "front" });
    assert.deepEqual(front.restackedIds, ["b", "d"]);
    assert.deepEqual(front.order, ["a", "c", "e", "b", "d"]);

    const back = await handlers.restack_elements({ ids: ["e", "d"], direction: "back" });
    assert.deepEqual(back.order, ["e", "d", "a", "c", "b"]);

    const forward = await handlers.restack_elements({ ids: ["e", "d"], direction: "forward" });
    assert.deepEqual(forward.order, ["a", "e", "d", "c", "b"]);

    const backward = await handlers.restack_elements({ ids: ["c", "b"], direction: "backward" });
    assert.deepEqual(backward.order, ["a", "e", "c", "b", "d"]);
    assert.deepEqual(adapter.state.elements.map((el) => el.id), backward.order);
  });

  it("restack_elements rejects ids that are not in the scene", async () => {
    const adapter = createMockAdapter([
      { id: "a", type: "rectangle", x: 0, y: 0, width: 50, height: 50 },
      { id: "gone", type: "rectangle", x: 0, y: 0, width: 50, height: 50, isDeleted: true },
    ]);
    const handlers = createBridgeHandlers(adapter);
    await assert.rejects(
      handlers.restack_elements({ ids: ["missing", "gone"], direction: "front" }),
      (err) => err.code === "NOT_FOUND",
    );
  });

  it("export_image includes bound elements closure and validates vault-relative paths", async () => {
    const adapter = createMockAdapter([
      {
        id: "box-1",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 160,
        height: 80,
        boundElements: [{ id: "label-1", type: "text" }],
      },
      {
        id: "label-1",
        type: "text",
        x: 20,
        y: 25,
        width: 120,
        height: 30,
        text: "Service A",
        containerId: "box-1",
      },
      {
        id: "box-2",
        type: "rectangle",
        x: 300,
        y: 0,
        width: 160,
        height: 80,
      },
    ]);
    const { baseUrl } = await startTestServer(adapter);

    // Reject path traversal and absolute paths
    for (const badPath of ["../escape.png", "/etc/passwd.png", "file:///tmp/x.png", "C:\\x.png"]) {
      const badRes = await fetch(`${baseUrl}/action/export_image`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          format: "png",
          ids: ["box-1"],
          saveToVaultPath: badPath,
        }),
      });
      assert.equal(badRes.status, 400);
      const badBody = await badRes.json();
      assert.equal(badBody.ok, false);
      assert.equal(badBody.error.code, "INVALID_PATH");
    }

    // Export subset with includeBoundElements (default true) + valid outputPath
    const goodRes = await fetch(`${baseUrl}/action/export_image`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "svg",
        ids: ["box-1"],
        includeBoundElements: true,
        outputPath: "Exports/service-a.svg",
      }),
    });
    assert.equal(goodRes.status, 200);
    const goodBody = await goodRes.json();
    assert.equal(goodBody.ok, true);
    assert.equal(goodBody.data.savedToPath, "Exports/service-a.svg");
    assert.equal(goodBody.data.data, '<svg data-ids="box-1,label-1"></svg>');
    assert.equal(adapter.state.savedFiles.get("Exports/service-a.svg"), goodBody.data.data);

    // Export subset with includeBoundElements: false
    const excludeRes = await fetch(`${baseUrl}/action/export_image`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: "svg",
        ids: ["box-1"],
        includeBoundElements: false,
      }),
    });
    assert.equal(excludeRes.status, 200);
    const excludeBody = await excludeRes.json();
    assert.equal(excludeBody.data.data, '<svg data-ids="box-1"></svg>');
  });

  it("enforces 2MB JSON body limit on POST requests", async () => {
    const adapter = createMockAdapter();
    const { baseUrl } = await startTestServer(adapter);

    const oversized = JSON.stringify({
      action: "search_elements",
      params: { query: "x".repeat(2 * 1024 * 1024 + 1024) },
    });

    const res = await fetch(`${baseUrl}/rpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversized,
    });
    assert.equal(res.status, 413);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");
  });

  it("serves Streamable HTTP MCP JSON-RPC on /mcp with Bearer auth and native image blocks", async () => {
    const adapter = createMockAdapter([
      {
        id: "box-1",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 160,
        height: 80,
        boundElements: [{ id: "label-1", type: "text" }],
      },
      {
        id: "label-1",
        type: "text",
        x: 20,
        y: 25,
        width: 120,
        height: 30,
        text: "API",
        containerId: "box-1",
      },
    ]);
    const { baseUrl } = await startTestServer(adapter, "mcp-secret");

    const health = await (await fetch(`${baseUrl}/health`)).json();
    assert.equal(health.mcpUrl, `${baseUrl}/mcp`);

    // Unauthenticated /mcp rejected
    const unauth = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(unauth.status, 401);

    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: "Bearer mcp-secret",
    };

    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.name, "excalidraw");
    assert.equal(initJson.result.protocolVersion, "2025-03-26");

    const notifRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(notifRes.status, 202);

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    const listJson = await listRes.json();
    assert.equal(listJson.result.tools.length, MCP_TOOLS.length);
    const walkSchema = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        node.forEach(walkSchema);
        return;
      }
      assert.equal(Array.isArray(node.items), false);
      assert.equal(Object.prototype.hasOwnProperty.call(node, "additionalItems"), false);
      Object.values(node).forEach(walkSchema);
    };
    for (const t of listJson.result.tools) {
      walkSchema(t.inputSchema);
    }

    const createRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "create_elements",
          arguments: {
            elements: [{ type: "rectangle", x: 50, y: 20, width: 160, height: 80 }],
          },
        },
      }),
    });
    const createJson = await createRes.json();
    const createPayload = JSON.parse(createJson.result.content[0].text);
    assert.ok(Array.isArray(createPayload.layoutWarnings));
    assert.ok(createPayload.layoutWarnings.some((w) => w.type === "shape_overlap"));

    const exportRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "export_image",
          arguments: { format: "png", ids: ["box-1"] },
        },
      }),
    });
    const exportJson = await exportRes.json();
    assert.equal(exportJson.result.content.length, 2);
    assert.equal(exportJson.result.content[0].type, "text");
    assert.equal("base64" in JSON.parse(exportJson.result.content[0].text), false);
    assert.equal(exportJson.result.content[1].type, "image");
    assert.equal(exportJson.result.content[1].mimeType, "image/png");
    assert.ok(exportJson.result.content[1].data.length > 0);

    const clearNoConfirm = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "clear_scene", arguments: { confirm: false } },
      }),
    });
    const clearJson = await clearNoConfirm.json();
    assert.equal(clearJson.result.isError, true);
  });

  it("delete_elements runs analyzeLayout and returns disconnected_arrow warnings over HTTP and /mcp", async () => {
    const adapter = createMockAdapter([
      { id: "n1", type: "rectangle", x: 0, y: 0, width: 140, height: 60 },
      { id: "n2", type: "rectangle", x: 300, y: 0, width: 140, height: 60 },
      {
        id: "arr-1",
        type: "arrow",
        x: 140,
        y: 30,
        width: 160,
        height: 0,
        points: [
          [0, 0],
          [160, 0],
        ],
        startBinding: { elementId: "n1" },
        endBinding: { elementId: "n2" },
      },
    ]);
    const { baseUrl } = await startTestServer(adapter);

    const mcpRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "delete_elements",
          arguments: { ids: ["n2"] },
        },
      }),
    });
    assert.equal(mcpRes.status, 200);
    const mcpJson = await mcpRes.json();
    const payload = JSON.parse(mcpJson.result.content[0].text);
    assert.deepEqual(payload.deletedIds, ["n2"]);
    assert.ok(Array.isArray(payload.warnings));
    assert.ok(Array.isArray(payload.layoutWarnings));
    assert.ok(
      payload.layoutWarnings.some(
        (w) => w.type === "disconnected_arrow" && w.elementIds.includes("arr-1"),
      ),
    );
  });

  it("handles JSON-RPC 2.0 batch arrays on POST /mcp", async () => {
    const adapter = createMockAdapter([
      { id: "b1", type: "rectangle", x: 0, y: 0, width: 120, height: 60 },
    ]);
    const { baseUrl } = await startTestServer(adapter);

    // Mixed batch: requests + notification -> 200 JSON array of request responses only
    const mixedRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "get_elements", arguments: {} },
        },
      ]),
    });
    assert.equal(mixedRes.status, 200);
    const mixedBody = await mixedRes.json();
    assert.ok(Array.isArray(mixedBody));
    assert.equal(mixedBody.length, 3);
    assert.equal(mixedBody[0].id, 1);
    assert.equal(mixedBody[0].result.serverInfo.name, "excalidraw");
    assert.equal(mixedBody[1].id, 2);
    assert.deepEqual(mixedBody[1].result, {});
    assert.equal(mixedBody[2].id, 3);
    const getElsPayload = JSON.parse(mixedBody[2].result.content[0].text);
    assert.equal(getElsPayload.count, 1);

    // Notification-only batch -> 202 with empty body
    const notifBatchRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", method: "notifications/cancelled", params: {} },
      ]),
    });
    assert.equal(notifBatchRes.status, 202);
    assert.equal(await notifBatchRes.text(), "");

    // Empty batch [] -> 400 Invalid Request (-32600)
    const emptyBatchRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([]),
    });
    assert.equal(emptyBatchRes.status, 400);
    const emptyBatchBody = await emptyBatchRes.json();
    assert.equal(emptyBatchBody.error.code, -32600);

    // Batch with an invalid item + valid request -> 200 array with -32600 and valid result
    const partialInvalidRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([42, { jsonrpc: "2.0", id: "ok", method: "ping" }]),
    });
    assert.equal(partialInvalidRes.status, 200);
    const partialInvalidBody = await partialInvalidRes.json();
    assert.equal(partialInvalidBody.length, 2);
    assert.equal(partialInvalidBody[0].error.code, -32600);
    assert.equal(partialInvalidBody[1].id, "ok");
    assert.deepEqual(partialInvalidBody[1].result, {});
  });
});

describe("ObsidianEaAdapter with realistic ExcalidrawAutomate", () => {
  function createRealisticEaEnv(initialViewElements = [], options = {}) {
    let viewElements = initialViewElements.map((el) => structuredClone(el));
    let seq = 1;
    let elementsDict = {};
    let imagesDict = {};
    const theme = options.theme ?? "light";

    const excalidrawAPI = options.useAppStateTheme
      ? { getAppState: () => ({ theme }) }
      : null;

    const calls = { updateScene: [], moveViewElementToZIndex: 0 };
    const view = {
      file: { path: "Drawings/board.excalidraw.md", basename: "board" },
      getViewType: () => "excalidraw",
      // Mirrors ExcalidrawView.updateScene: replaces the scene's element array.
      updateScene(scene) {
        calls.updateScene.push(scene);
        if (scene.elements) {
          viewElements = scene.elements;
        }
      },
      ...(excalidrawAPI ? { excalidrawAPI } : {}),
    };

    const ea = {
      targetView: null,
      get elementsDict() {
        return elementsDict;
      },
      style: {
        strokeColor: "#000000",
        backgroundColor: "transparent",
        fontSize: 20,
      },
      canvas: {
        theme: options.useAppStateTheme ? undefined : theme,
        viewBackgroundColor: theme === "dark" ? "#121212" : "#ffffff",
      },
      setView(target) {
        this.targetView = target === null ? null : view;
        return this.targetView;
      },
      clear() {
        elementsDict = {};
        imagesDict = {};
      },
      reset() {
        this.clear();
        this.style = {
          strokeColor: "#000000",
          backgroundColor: "transparent",
          angle: 0,
          fillStyle: "hachure",
          strokeWidth: 1,
          strokeStyle: "solid",
          roughness: 1,
          opacity: 100,
          roundness: null,
          fontFamily: 1,
          fontSize: 20,
          textAlign: "left",
          verticalAlign: "top",
          startArrowHead: null,
          endArrowHead: "arrow",
        };
      },
      getViewElements() {
        return viewElements;
      },
      copyViewElementsToEAforEditing(els) {
        for (const el of els) {
          elementsDict[el.id] = structuredClone(el);
        }
      },
      getElement(id) {
        return elementsDict[id];
      },
      getElements() {
        return Object.values(elementsDict);
      },
      addRect(x, y, width, height, id) {
        const eid = id ?? `rect-${seq++}`;
        elementsDict[eid] = {
          id: eid,
          type: "rectangle",
          x,
          y,
          width,
          height,
          strokeColor: this.style.strokeColor,
          backgroundColor: this.style.backgroundColor,
        };
        return eid;
      },
      // Mirrors real ExcalidrawAutomate.addFrame(x, y, w, h, name) which ignores an id parameter
      addFrame(x, y, width, height, name) {
        const eid = `frame-${seq++}`;
        elementsDict[eid] = {
          id: eid,
          type: "frame",
          x,
          y,
          width,
          height,
          name,
          strokeColor: this.style.strokeColor,
        };
        return eid;
      },
      addText(x, y, text, formatting = {}, id) {
        const eid = id ?? `text-${seq++}`;
        elementsDict[eid] = {
          id: eid,
          type: "text",
          x,
          y,
          width: formatting.width ?? 100,
          height: formatting.height ?? 25,
          text,
          rawText: text,
          fontSize: this.style.fontSize,
          strokeColor: this.style.strokeColor,
        };
        return eid;
      },
      addArrow(points, formatting = {}, id) {
        const eid = id ?? `arrow-${seq++}`;
        elementsDict[eid] = {
          id: eid,
          type: "arrow",
          x: points[0][0],
          y: points[0][1],
          width: points[points.length - 1][0] - points[0][0],
          height: points[points.length - 1][1] - points[0][1],
          points: points.map(([px, py]) => [px - points[0][0], py - points[0][1]]),
          strokeColor: this.style.strokeColor,
          startBinding: formatting.startObjectId
            ? { elementId: formatting.startObjectId }
            : null,
          endBinding: formatting.endObjectId
            ? { elementId: formatting.endObjectId }
            : null,
        };
        return eid;
      },
      async addElementsToView() {
        const incoming = Object.values(elementsDict);
        const byId = new Map(incoming.map((el) => [el.id, structuredClone(el)]));
        const updated = viewElements.map((el) => (byId.has(el.id) ? byId.get(el.id) : el));
        const existingIds = new Set(viewElements.map((el) => el.id));
        for (const el of incoming) {
          if (!existingIds.has(el.id)) {
            updated.push(structuredClone(el));
          }
        }
        viewElements = updated;
        return true;
      },
      // Mirrors real ExcalidrawAutomate: one full scene update per call.
      moveViewElementToZIndex(id, newZIndex) {
        calls.moveViewElementToZIndex++;
        const els = [...viewElements];
        const from = els.findIndex((el) => el.id === id);
        if (from < 0) return;
        els.splice(newZIndex, 0, els.splice(from, 1)[0]);
        view.updateScene({ elements: els, captureUpdate: "IMMEDIATELY" });
      },
      getExcalidrawAPI: () => excalidrawAPI,
      getViewSelectedElements: () => [],
    };

    const app = {
      workspace: {
        getLeavesOfType: (type) => (type === "excalidraw" ? [{ view }] : []),
      },
      vault: {},
    };

    return {
      app,
      ea,
      calls,
      getViewElements: () => viewElements,
      getImagesDict: () => imagesDict,
    };
  }

  const rects = (ids) =>
    ids.map((id, i) => ({ id, type: "rectangle", x: i * 100, y: 0, width: 50, height: 50 }));

  it("restacks front, back, forward, and backward with one scene update each", async () => {
    const env = createRealisticEaEnv(rects(["a", "b", "c", "d"]));
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const handlers = createBridgeHandlers(adapter);
    const viewOrder = () => env.getViewElements().map((el) => el.id);

    const steps = [
      [["a"], "front", ["b", "c", "d", "a"]],
      [["a"], "back", ["a", "b", "c", "d"]],
      [["b"], "forward", ["a", "c", "b", "d"]],
      [["d"], "backward", ["a", "c", "d", "b"]],
      [["a", "c"], "forward", ["d", "a", "c", "b"]],
      [["c", "b"], "backward", ["d", "c", "b", "a"]],
    ];
    for (const [ids, direction, expected] of steps) {
      const before = env.calls.updateScene.length;
      const res = await handlers.restack_elements({ ids, direction });
      assert.deepEqual(res.order, expected, `${direction} ${ids}`);
      assert.deepEqual(viewOrder(), expected, `${direction} ${ids} (view)`);
      assert.equal(env.calls.updateScene.length, before + 1, `${direction} ${ids}: one update`);
      assert.equal(env.calls.updateScene.at(-1).captureUpdate, "IMMEDIATELY");
    }
    assert.equal(env.calls.moveViewElementToZIndex, 0);
  });

  it("skips the scene update when the order would not change", async () => {
    const env = createRealisticEaEnv(rects(["a", "b", "c"]));
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const handlers = createBridgeHandlers(adapter);

    assert.deepEqual((await handlers.restack_elements({ ids: ["c"], direction: "front" })).order, [
      "a",
      "b",
      "c",
    ]);
    assert.deepEqual(
      (await handlers.restack_elements({ ids: ["a"], direction: "backward" })).order,
      ["a", "b", "c"],
    );
    assert.equal(env.calls.updateScene.length, 0);
  });

  it("keeps deleted elements out of the restack order without dropping them", async () => {
    const env = createRealisticEaEnv([
      ...rects(["a", "b"]),
      { id: "gone", type: "rectangle", x: 0, y: 0, width: 10, height: 10, isDeleted: true },
      ...rects(["c"]),
    ]);
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const handlers = createBridgeHandlers(adapter);

    const res = await handlers.restack_elements({ ids: ["c"], direction: "back" });
    assert.deepEqual(res.restackedIds, ["c"]);
    assert.deepEqual(res.order, ["c", "a", "b"]);
    assert.deepEqual(
      env.getViewElements().map((el) => el.id),
      ["c", "a", "b", "gone"],
    );
  });

  it("preserves all elements in multi-element createElements batches and resets styles per element", async () => {
    const env = createRealisticEaEnv();
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const res = await adapter.createElements({
      elements: [
        {
          id: "box-1",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 140,
          height: 70,
          strokeColor: "#ff0000",
          label: { text: "First" },
        },
        {
          id: "box-2",
          type: "rectangle",
          x: 240,
          y: 0,
          width: 140,
          height: 70,
          label: { text: "Second" },
        },
        {
          id: "arr-1",
          type: "arrow",
          x: 140,
          y: 35,
          points: [
            [0, 0],
            [100, 0],
          ],
          startBinding: { elementId: "box-1" },
          endBinding: { elementId: "box-2" },
        },
      ],
    });

    assert.equal(res.createdIds.length, 5);
    const viewEls = env.getViewElements();
    assert.equal(viewEls.length, 5);
    const box1 = viewEls.find((e) => e.id === "box-1");
    const box2 = viewEls.find((e) => e.id === "box-2");
    const arr1 = viewEls.find((e) => e.id === "arr-1");
    assert.equal(box1.strokeColor, "#ff0000");
    assert.equal(box2.strokeColor, "#000000");
    assert.equal(arr1.startBinding.elementId, "box-1");
    assert.equal(arr1.endBinding.elementId, "box-2");
  });

  it("partial edits copy only the touched elements and keep z-order", async () => {
    const scene = [];
    for (let i = 0; i < 50; i++) {
      scene.push({ id: `r${i}`, type: "rectangle", x: i * 10, y: 0, width: 5, height: 5 });
    }
    scene[10].boundElements = [{ id: "label", type: "text" }];
    scene.push({ id: "label", type: "text", x: 100, y: 0, width: 5, height: 5, containerId: "r10", text: "hi" });
    const env = createRealisticEaEnv(scene);
    const copied = [];
    const copy = env.ea.copyViewElementsToEAforEditing;
    env.ea.copyViewElementsToEAforEditing = function (els, images) {
      copied.push(els.map((el) => el.id));
      return copy.call(this, els, images);
    };
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const before = env.getViewElements().map((el) => el.id);

    await adapter.updateElements({ updates: [{ id: "r10", x: 500 }] });
    await adapter.applyElementPositions(undefined, [{ id: "r3", x: 7, y: 7 }]);
    await adapter.connectElements({ fromId: "r1", toId: "r2" });

    assert.deepEqual(copied, [["r10", "label"], ["r3"], ["r1", "r2"]]);
    const after = env.getViewElements().map((el) => el.id);
    assert.deepEqual(after.slice(0, before.length), before);
    const byId = new Map(env.getViewElements().map((el) => [el.id, el]));
    assert.equal(byId.get("r10").x, 500);
    assert.equal(byId.get("label").x, 500, "bound text moves with its shape");
    assert.equal(byId.get("r3").x, 7);
    assert.equal(byId.get("r0").x, 0);
  });

  it("preserves existing elementsDict when updateElements adds new bound text to a shape", async () => {
    const env = createRealisticEaEnv([
      { id: "s1", type: "rectangle", x: 10, y: 20, width: 160, height: 80 },
      { id: "s2", type: "rectangle", x: 250, y: 20, width: 160, height: 80 },
    ]);
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);
    const res = await adapter.updateElements({
      updates: [
        { id: "s1", text: "Added Label", fontSize: 18 },
        { id: "s2", x: 300 },
      ],
    });

    assert.deepEqual(res.updatedIds, ["s1", "s2"]);
    const viewEls = env.getViewElements();
    assert.equal(viewEls.length, 3);
    const s1 = viewEls.find((e) => e.id === "s1");
    const s2 = viewEls.find((e) => e.id === "s2");
    const boundText = viewEls.find((e) => e.type === "text" && e.containerId === "s1");
    assert.ok(boundText);
    assert.equal(boundText.text, "Added Label");
    assert.equal(boundText.fontSize, 18);
    assert.equal(s1.boundElements[0].id, boundText.id);
    assert.equal(s2.x, 300);
  });

  it("resizes bound text dimensions and applies textAlign, verticalAlign, and strokeColor on updateElements", async () => {
    const env = createRealisticEaEnv([
      {
        id: "box-full",
        type: "rectangle",
        x: 100,
        y: 50,
        width: 160,
        height: 80,
        boundElements: [{ id: "txt-full", type: "text" }],
      },
      {
        id: "txt-full",
        type: "text",
        x: 100,
        y: 50,
        width: 160,
        height: 80,
        text: "Old",
        textAlign: "center",
        verticalAlign: "middle",
        strokeColor: "#000000",
        containerId: "box-full",
      },
      {
        id: "box-pad",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 160,
        height: 80,
        boundElements: [{ id: "txt-pad", type: "text" }],
      },
      {
        id: "txt-pad",
        type: "text",
        x: 10,
        y: 10,
        width: 140,
        height: 60,
        text: "Padded",
        textAlign: "center",
        verticalAlign: "middle",
        strokeColor: "#000000",
        containerId: "box-pad",
      },
    ]);
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);

    // Resize + update text & styles on box-full, and update only alignment/color + resize on box-pad
    await adapter.updateElements({
      updates: [
        {
          id: "box-full",
          x: 120,
          y: 60,
          width: 240,
          height: 120,
          text: "Updated",
          textAlign: "left",
          verticalAlign: "top",
          strokeColor: "#1971c2",
          fontSize: 24,
          fontFamily: 2,
        },
        {
          id: "box-pad",
          width: 80,
          height: 40,
          textAlign: "right",
          verticalAlign: "bottom",
          strokeColor: "#e03131",
        },
      ],
    });

    const viewEls = env.getViewElements();
    const txtFull = viewEls.find((e) => e.id === "txt-full");
    assert.equal(txtFull.x, 120);
    assert.equal(txtFull.y, 60);
    assert.equal(txtFull.width, 240);
    assert.equal(txtFull.height, 120);
    assert.equal(txtFull.text, "Updated");
    assert.equal(txtFull.textAlign, "left");
    assert.equal(txtFull.verticalAlign, "top");
    assert.equal(txtFull.strokeColor, "#1971c2");
    assert.equal(txtFull.fontSize, 24);
    assert.equal(txtFull.fontFamily, 2);

    const txtPad = viewEls.find((e) => e.id === "txt-pad");
    assert.equal(txtPad.x, 5);
    assert.equal(txtPad.y, 5);
    assert.equal(txtPad.width, 70);
    assert.equal(txtPad.height, 30);
    assert.equal(txtPad.text, "Padded");
    assert.equal(txtPad.textAlign, "right");
    assert.equal(txtPad.verticalAlign, "bottom");
    assert.equal(txtPad.strokeColor, "#e03131");
  });

  it("keeps measured bound text size and re-centers it when its container is resized", async () => {
    const env = createRealisticEaEnv([
      {
        id: "box",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 200,
        height: 100,
        boundElements: [{ id: "label", type: "text" }],
      },
      {
        id: "label",
        type: "text",
        x: 60,
        y: 37.5,
        width: 80,
        height: 25,
        text: "Label",
        textAlign: "center",
        verticalAlign: "middle",
        containerId: "box",
      },
    ]);
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);

    await adapter.updateElements({
      updates: [{ id: "box", x: 10, y: 20, width: 400, height: 300 }],
    });

    const label = env.getViewElements().find((e) => e.id === "label");
    // Size comes from the font, not the container: it must not scale.
    assert.equal(label.width, 80);
    assert.equal(label.height, 25);
    assert.equal(label.x + label.width / 2, 10 + 400 / 2);
    assert.equal(label.y + label.height / 2, 20 + 300 / 2);
  });

  it("respects spec.id when creating frame elements", async () => {
    const env = createRealisticEaEnv();
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);

    const res = await adapter.createElements({
      elements: [
        {
          id: "frame-architecture",
          type: "frame",
          x: 20,
          y: 30,
          width: 500,
          height: 360,
          text: "Backend",
        },
      ],
    });

    assert.deepEqual(res.createdIds, ["frame-architecture"]);
    const frame = env.getViewElements().find((e) => e.id === "frame-architecture");
    assert.ok(frame);
    assert.equal(frame.type, "frame");
    assert.equal(frame.width, 500);
    assert.equal(frame.height, 360);
  });

  it("keeps a frame's spec.id so children in the same batch land inside it", async () => {
    const env = createRealisticEaEnv();
    const adapter = new ObsidianEaAdapter(env.app, () => "active", () => env.ea);

    const res = await adapter.createElements({
      elements: [
        // A child listed before its frame must still resolve to it.
        { id: "early", type: "text", x: 40, y: 50, text: "Early", frameId: "frame1" },
        { id: "frame1", type: "frame", x: 20, y: 30, width: 500, height: 360, text: "Backend" },
        {
          id: "api",
          type: "rectangle",
          x: 60,
          y: 80,
          width: 140,
          height: 70,
          frameId: "frame1",
          label: { text: "API" },
        },
        { id: "outside", type: "rectangle", x: 700, y: 30, width: 100, height: 60 },
      ],
    });

    assert.ok(res.createdIds.includes("frame1"));
    const viewEls = env.getViewElements();
    const frames = viewEls.filter((e) => e.type === "frame");
    assert.deepEqual(
      frames.map((e) => e.id),
      ["frame1"],
      "the frame must keep its id, not a random EA id",
    );

    const api = viewEls.find((e) => e.id === "api");
    const apiLabelId = api.boundElements.find((ref) => ref.type === "text").id;
    const children = viewEls.filter((e) => e.frameId === "frame1").map((e) => e.id);
    assert.deepEqual(children.sort(), ["api", apiLabelId, "early"].sort());
    assert.equal(viewEls.find((e) => e.id === "outside").frameId, undefined);

    const closure = collectBoundElementClosure(res.allElements, ["frame1"]);
    assert.deepEqual([...closure].sort(), ["api", apiLabelId, "early", "frame1"].sort());
  });

  it("centers arrow labels by text dimensions and keeps the light-theme default strokeColor in dark theme", async () => {
    const darkEnv = createRealisticEaEnv(
      [
        { id: "src", type: "rectangle", x: 0, y: 0, width: 100, height: 60 },
        { id: "dst", type: "rectangle", x: 300, y: 0, width: 100, height: 60 },
      ],
      { theme: "dark", useAppStateTheme: true },
    );
    const darkAdapter = new ObsidianEaAdapter(darkEnv.app, () => "active", () => darkEnv.ea);

    const created = await darkAdapter.createElements({
      elements: [{ id: "dark-box", type: "rectangle", x: 0, y: 120, width: 120, height: 60 }],
    });
    const darkBox = created.createdElements.find((e) => e.id === "dark-box");
    // Excalidraw inverts stored colors in dark theme, so the default stays black.
    assert.equal(darkBox.strokeColor, "#000000");

    const conn = await darkAdapter.connectElements({
      fromId: "src",
      toId: "dst",
      label: "HTTP",
    });
    const arrow = darkEnv.getViewElements().find((e) => e.id === conn.arrowId);
    const label = darkEnv.getViewElements().find((e) => e.id === conn.labelId);
    assert.ok(arrow);
    assert.ok(label);
    assert.equal(arrow.strokeColor, "#000000");
    assert.equal(label.strokeColor, "#000000");

    // startPoint = [104, 30], endPoint = [296, 30] -> midX = 200, midY = 30
    // label width = 100, height = 25 -> centered at x = 150, y = 17.5
    assert.equal(label.x + label.width / 2, 200);
    assert.equal(label.y + label.height / 2, 30);
    assert.equal(label.x, 150);
    assert.equal(label.y, 17.5);
  });
});

describe("Antidian companion descriptor (getAntidianMcpServerStatus)", () => {
  it("describes the bridge as stopped or running", () => {
    const stopped = buildAntidianMcpServerDescriptor({
      running: false,
      host: "127.0.0.1",
      port: 27129,
      authToken: "secret-tok",
      description: "Excalidraw MCP bridge",
      version: "0.2.4",
      error: "EADDRINUSE",
    });
    assert.deepEqual(stopped, {
      name: "excalidraw",
      url: "http://127.0.0.1:27129/mcp",
      headers: [{ name: "Authorization", value: "Bearer secret-tok" }],
      description: "Excalidraw MCP bridge",
      version: "0.2.4",
      running: false,
      status: "stopped",
      error: "EADDRINUSE",
    });

    const running = buildAntidianMcpServerDescriptor({
      running: true,
      host: "127.0.0.1",
      port: 27129,
      authToken: "",
      description: "Excalidraw MCP bridge",
      version: "0.2.4",
    });
    assert.deepEqual(running, {
      name: "excalidraw",
      url: "http://127.0.0.1:27129/mcp",
      description: "Excalidraw MCP bridge",
      version: "0.2.4",
      running: true,
      status: "running",
    });
  });
});
