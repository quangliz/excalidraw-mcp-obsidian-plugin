import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ObsidianEaAdapter } from "../src/plugin/ea-adapter.ts";
import { createBridgeHandlers } from "../src/plugin/handlers.ts";
import {
  copyLibraryItem,
  layoutContactSheet,
  matchesQuery,
  parseLibrary,
  resolveImages,
  SHEET_CELL_SIZE,
  summarizeLibraryItem,
} from "../src/plugin/library-items.ts";
import { analyzeLayout } from "../src/shared/layout.ts";
import { processMcpJsonRpcMessage } from "../src/plugin/mcp-http.ts";

// In Obsidian `window` is the global object; Node has none.
globalThis.window ??= globalThis;

const rect = (id, x, y, width, height, extra = {}) => ({
  id, type: "rectangle", x, y, width, height, angle: 0, groupIds: [], ...extra,
});

/** A labelled box with an arrow to a second box, plus references that leave the item. */
const serverItem = {
  id: "server",
  name: "Web server",
  elements: [
    rect("box", 100, 100, 100, 50, {
      groupIds: ["inner"],
      frameId: "gone",
      index: "a1",
      boundElements: [{ id: "label", type: "text" }, { id: "link", type: "arrow" }, { id: "gone", type: "arrow" }],
    }),
    {
      id: "label", type: "text", x: 110, y: 110, width: 80, height: 25, text: "ng\ninx",
      originalText: "nginx", rawText: "", fontSize: 20, containerId: "box", groupIds: ["inner"],
    },
    rect("disk", 250, 100, 50, 50),
    {
      id: "link", type: "arrow", x: 200, y: 125, width: 50, height: 0, points: [[0, 0], [50, 0]],
      groupIds: [], startBinding: { elementId: "box", focus: 0 }, endBinding: { elementId: "gone" },
    },
  ],
};
const iconItem = {
  id: "icon",
  elements: [
    { id: "s1", type: "freedraw", x: 0, y: 0, width: 40, height: 20, points: [[0, 0], [40, 20]] },
    { id: "s2", type: "line", x: 0, y: 40, width: 40, height: 0, points: [[0, 0], [40, 0]] },
  ],
};
const photoItem = {
  id: "photo", name: "Photo",
  elements: [{ id: "p", type: "image", x: 0, y: 0, width: 10, height: 10, fileId: "f" }],
};
/** A framed logo whose library file carries the data of one of its two images. */
const logoItem = {
  id: "logo", name: "Logo",
  elements: [
    rect("card", 0, 0, 100, 100),
    { id: "i1", type: "image", x: 10, y: 10, width: 30, height: 30, fileId: "img-1" },
    { id: "i2", type: "image", x: 50, y: 10, width: 30, height: 30, fileId: "lost" },
  ],
};
const PNG = "data:image/png;base64,AQID";
const [server, icon, photo] = parseLibrary({ libraryItems: [serverItem, iconItem, photoItem] });

describe("library item helpers", () => {
  it("parses v2 and v1 libraries and skips unusable entries", () => {
    assert.deepEqual(
      parseLibrary({ libraryItems: [serverItem, { id: "empty", elements: [] }, null] }).map((i) => i.id),
      ["server"],
    );
    assert.deepEqual(parseLibrary({ library: [iconItem.elements] })[0].id, "item-1");
    assert.deepEqual(parseLibrary(undefined), []);
    assert.deepEqual(parseLibrary({ libraryItems: [{ id: "bad", elements: [{ id: "x", type: "line" }] }] }), []);
  });

  it("matches every query word against name, library and text", () => {
    assert.ok(matchesQuery(server, "SERVER nginx"));
    assert.ok(!matchesQuery(server, "server mysql"));
    assert.ok(matchesQuery({ ...icon, library: "AWS icons" }, "aws"));
    assert.ok(matchesQuery(icon, "  "));
  });

  it("summarizes an item without its raw elements", () => {
    const summary = summarizeLibraryItem(server);
    assert.deepEqual(summary, {
      itemId: "server", name: "Web server", width: 200, height: 50, elementCount: 4,
      typeCounts: { rectangle: 2, text: 1, arrow: 1 }, text: "nginx",
    });
    assert.equal(summarizeLibraryItem(icon).name, null);
    assert.match(summarizeLibraryItem(photo).unsupportedReason, /image/);
  });

  it("pairs images with their data and counts those without", () => {
    const [logo] = parseLibrary([logoItem]);
    const resolved = resolveImages(logo, { "img-1": { dataURL: PNG } });
    const [, image] = resolved.elements;
    assert.equal(resolved.elements.length, 2);
    assert.match(image.fileId, /^[0-9a-f]{40}$/);
    assert.equal(resolved.images[image.fileId].mimeType, "image/png");
    assert.equal(summarizeLibraryItem(resolved).missingImages, 1);
    assert.equal(summarizeLibraryItem(resolved).unsupportedReason, undefined);

    // One part is left: still insertable, with both images reported missing.
    const bare = resolveImages(logo, undefined);
    assert.deepEqual(bare.elements.map((el) => el.id), ["card"]);
    assert.equal(summarizeLibraryItem(bare).missingImages, 2);
    assert.equal(summarizeLibraryItem(bare).unsupportedReason, undefined);

    assert.match(summarizeLibraryItem(resolveImages(photo, undefined)).unsupportedReason, /only images/);
    // Only image data is accepted, and items without images are left alone.
    assert.equal(resolveImages(logo, { "img-1": { dataURL: "https://example.com/a.png" } }).missingImages, 2);
    assert.equal(resolveImages(server, undefined), server);
  });

  it("copies with fresh ids, remapped references and one outer group", () => {
    const { elements, groupId, bounds } = copyLibraryItem(server, { x: 10, y: 20 });
    const [box, label, , link] = elements;
    const ids = elements.map((el) => el.id);
    assert.equal(new Set(ids).size, 4);
    for (const id of ids) assert.match(id, /^[0-9A-Za-z]{8}$/);

    assert.deepEqual(box.boundElements, [{ id: label.id, type: "text" }, { id: link.id, type: "arrow" }]);
    assert.equal(label.containerId, box.id);
    assert.equal(label.rawText, "nginx");
    assert.deepEqual(link.startBinding, { elementId: box.id, focus: 0 });
    assert.equal(link.endBinding, null);
    assert.equal(box.frameId, null);
    assert.ok(!("index" in box));

    assert.equal(box.groupIds.length, 2);
    assert.notEqual(box.groupIds[0], "inner");
    assert.equal(box.groupIds[0], label.groupIds[0]);
    assert.ok(elements.every((el) => el.groupIds.at(-1) === groupId));

    assert.deepEqual([box.x, box.y], [10, 20]);
    assert.deepEqual([bounds.minX, bounds.minY, bounds.width, bounds.height], [10, 20, 200, 50]);
    // The library itself must stay untouched.
    assert.equal(server.elements[0].id, "box");
    assert.equal(server.elements[0].x, 100);
  });

  it("scales geometry, points and fonts uniformly", () => {
    const { elements, bounds } = copyLibraryItem(server, { x: 0, y: 0, scale: 0.5 });
    assert.deepEqual([bounds.width, bounds.height], [100, 25]);
    assert.equal(elements[1].fontSize, 10);
    assert.deepEqual(elements[3].points, [[0, 0], [25, 0]]);
    assert.deepEqual([elements[2].x, elements[2].y], [75, 0]);
  });

  it("anchors on a spanning shape, or adds an invisible one only when asked", () => {
    const [boxed] = parseLibrary([{ id: "b", elements: [rect("small", 40, 40, 10, 10), rect("big", 0, 0, 100, 100)] }]);
    const copy = copyLibraryItem(boxed, { x: 0, y: 0 });
    assert.equal(copy.anchorId, copy.elements[1].id);

    assert.equal(copyLibraryItem(icon, { x: 0, y: 0 }).anchorId, null);
    const anchored = copyLibraryItem(icon, { x: 5, y: 5 }, { addAnchor: true });
    const [anchor] = anchored.elements;
    assert.equal(anchored.anchorId, anchor.id);
    assert.equal(anchor.strokeColor, "transparent");
    assert.deepEqual([anchor.x, anchor.y, anchor.width, anchor.height], [5, 5, 40, 40]);
    assert.ok(anchor.groupIds.includes(anchored.groupId));
  });

  it("fits every item inside its contact sheet cell", () => {
    const [tall] = parseLibrary([
      { id: "t", elements: [{ id: "l", type: "line", x: 0, y: 0, width: 0, height: 900, points: [[0, 0], [0, 900]] }] },
    ]);
    const cells = layoutContactSheet([server, tall, photo]);
    assert.equal(cells.length, 3);
    assert.equal(cells[1].elements[0].height, SHEET_CELL_SIZE);
    assert.deepEqual(cells[2].elements, []);
  });
});

describe("library tools", () => {
  /** Mirrors the parts of ExcalidrawAutomate and its plugin the library tools use. */
  function createEnv({ settings = {}, libraryItems = [serverItem, iconItem, photoItem], pngError, vaultFiles = {} } = {}) {
    let scene = [rect("existing", 1000, 1000, 50, 50)];
    const calls = { stencil: 0, destroyed: 0, sheet: null, images: null };
    const plugin = {
      settings: { libraryMigrationStatus: "not-required", libraryStorageMode: "vault", ...settings },
      async getStencilLibrary() {
        calls.stencil++;
        return { type: "excalidrawlib", version: 2, libraryItems };
      },
      getLegacyStencilLibrary: () => ({ libraryItems: [iconItem] }),
      stencilLibraryManager: {
        itemSource: new Map(
          ["server", "logo"].map((id) => [id, "Excalidraw/Libraries/My icons.excalidrawlib"]),
        ),
      },
    };
    const view = { file: { path: "a.excalidraw.md", basename: "a" } };
    const makeEa = () => {
      let dict = {};
      return {
        plugin,
        imagesDict: {},
        style: {},
        canvas: {},
        setView: () => view,
        clear: () => void (dict = {}),
        reset: () => void (dict = {}),
        destroy: () => void calls.destroyed++,
        getAPI: () => makeEa(),
        getViewElements: () => scene,
        addText(x, y, text) {
          dict[`t${text}`] = { id: `t${text}`, type: "text", x, y, width: 10, height: 10, text };
        },
        copyViewElementsToEAforEditing(els) {
          for (const el of els) dict[el.id] = structuredClone(el);
        },
        async addElementsToView() {
          scene = [...scene, ...Object.values(dict)];
          calls.images = this.imagesDict;
          return true;
        },
        getExportSettings: () => ({}),
        getEmbeddedFilesLoader: () => ({}),
        async createPNG() {
          if (pngError) throw new Error(pngError);
          calls.sheet = Object.values(dict);
          return new Uint8Array([1, 2, 3]);
        },
      };
    };
    const ea = makeEa();
    const app = {
      workspace: { getLeavesOfType: () => [{ view }] },
      vault: {
        // Only what Obsidian 1.5.0 (minAppVersion) has: no getFileByPath.
        getAbstractFileByPath: (path) =>
          path in vaultFiles ? { path, extension: "excalidrawlib" } : null,
        cachedRead: async (file) => vaultFiles[file.path],
      },
    };
    const handlers = createBridgeHandlers(new ObsidianEaAdapter(app, () => "active", () => ea));
    return { handlers, calls, plugin, getScene: () => scene };
  }

  it("lists, searches and pages the library", async () => {
    const { handlers } = createEnv();
    const all = await handlers.search_library_items({});
    assert.deepEqual(all.items.map((i) => i.itemId), ["server", "icon", "photo"]);
    assert.equal(all.items[0].library, "My icons");
    assert.equal(all.unlabeledItems, 1);
    assert.equal(all.preview, undefined);

    const found = await handlers.search_library_items({ query: "nginx" });
    assert.deepEqual([found.totalMatched, found.totalItems], [1, 3]);
    assert.equal(found.hint, undefined);
    const missed = await handlers.search_library_items({ query: "user" });
    assert.match(missed.hint, /^1 library items .*includePreview: true/);
    assert.deepEqual(all.libraries, { "My icons": 1 });
    const inFile = await handlers.search_library_items({ library: "my ICONS" });
    assert.deepEqual(inFile.items.map((i) => i.itemId), ["server"]);
    const page = await handlers.search_library_items({ limit: 1, offset: 1 });
    assert.deepEqual(page.items.map((i) => i.itemId), ["icon"]);
  });

  it("returns a numbered preview as an MCP image block", async () => {
    const { handlers, calls } = createEnv();
    const res = await processMcpJsonRpcMessage(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_library_items", arguments: { includePreview: true } } },
      handlers,
      "0",
    );
    const [text, image] = res.result.content;
    const listing = JSON.parse(text.text);
    assert.deepEqual(listing.items.map((i) => i.previewNumber), [1, 2, 3]);
    assert.equal(listing.preview, undefined);
    assert.deepEqual(image, { type: "image", data: "AQID", mimeType: "image/png" });
    assert.equal(calls.sheet.length, 3 + 4 + 2);
    assert.equal(calls.destroyed, 1);
  });

  it("still lists items when the preview fails", async () => {
    const { handlers } = createEnv({ pngError: "no canvas" });
    const res = await handlers.search_library_items({ includePreview: true });
    assert.equal(res.previewError, "no canvas");
    assert.equal(res.items.length, 3);
    assert.equal(res.items[0].previewNumber, undefined);
  });

  it("never triggers Excalidraw's storage prompt", async () => {
    const later = { libraryMigrationStatus: "later" };
    for (const settings of [
      { libraryMigrationStatus: "pending" },
      { ...later, libraryMigrationSnoozeUntil: 1 },
    ]) {
      const { handlers, calls } = createEnv({ settings });
      const res = await handlers.search_library_items({});
      assert.equal(calls.stencil, 0);
      assert.deepEqual(res.items.map((i) => i.itemId), ["icon"]);
      assert.match(res.notice, /waiting for the user/);
    }
    const snoozed = createEnv({ settings: { ...later, libraryMigrationSnoozeUntil: Date.now() + 60_000 } });
    await snoozed.handlers.search_library_items({});
    assert.equal(snoozed.calls.stencil, 1);
  });

  it("keeps item IDs stable for old-format libraries kept in Excalidraw's settings", async () => {
    const { handlers, plugin, getScene } = createEnv({ settings: { libraryStorageMode: "data-json" } });
    const old = { id: "d", type: "draw", x: 0, y: 0, width: 9, height: 9, points: [[0, 0], [9, 9]] };
    plugin.getLegacyStencilLibrary = () => ({ library: [[old]] });
    // Excalidraw's upgrade invents an ID for items without one, and renames old types.
    window.ExcalidrawLib = {
      restoreLibraryItems: (items) => items.map((item) => ({
        ...item,
        id: item.id || crypto.randomUUID(),
        elements: item.elements.map((el) => ({ ...el, type: el.type === "draw" ? "line" : el.type })),
      })),
    };
    try {
      const { items } = await handlers.search_library_items({});
      await handlers.insert_library_items({ items: [{ itemId: items[0].itemId, x: 0, y: 0 }], addAnchors: false });
      assert.equal(getScene().at(-1).type, "line");
    } finally {
      delete window.ExcalidrawLib;
    }
  });

  it("explains when Excalidraw does not expose the library", async () => {
    const { handlers, plugin } = createEnv();
    delete plugin.getStencilLibrary;
    await assert.rejects(handlers.search_library_items({}), { code: "LIBRARY_UNAVAILABLE" });
  });

  it("inserts the same item twice without clashing or false overlap warnings", async () => {
    const { handlers, getScene } = createEnv();
    const res = await handlers.insert_library_items({
      items: [{ itemId: "icon", x: 0, y: 0 }, { itemId: "icon", x: 200, y: 0, width: 80 }],
    });
    const scene = getScene();
    assert.equal(scene.length, 1 + 2 * 3);
    assert.equal(new Set(scene.map((el) => el.id)).size, scene.length);
    assert.deepEqual(res.inserted.map((i) => i.bounds.width), [40, 80]);
    assert.notEqual(res.inserted[0].groupId, res.inserted[1].groupId);
    assert.ok(res.inserted.every((i) => scene.some((el) => el.id === i.anchorId)));
    assert.deepEqual(res.warnings, []);
    assert.match(res.hint, /connect_elements/);
  });

  it("inserts images whose data is in the library file, and reports the rest", async () => {
    const insertLogo = async (content) => {
      const env = createEnv({
        libraryItems: [logoItem],
        vaultFiles: content === undefined ? {} : { "Excalidraw/Libraries/My icons.excalidrawlib": content },
      });
      const res = await env.handlers.insert_library_items({ items: [{ itemId: "logo", x: 0, y: 0 }] });
      return { res, images: env.calls.images, added: env.getScene().slice(1) };
    };

    const full = await insertLogo(JSON.stringify({ files: { "img-1": { dataURL: PNG } } }));
    const [, image] = full.added;
    assert.deepEqual(full.added.map((el) => el.type), ["rectangle", "image"]);
    assert.equal(full.images[image.fileId].dataURL, PNG);
    assert.equal(full.res.inserted[0].missingImages, 1);

    for (const content of [undefined, "{}", "not json"]) {
      const bare = await insertLogo(content);
      assert.deepEqual(bare.added.map((el) => el.type), ["rectangle"]);
      assert.deepEqual(bare.images, {});
      assert.equal(bare.res.inserted[0].missingImages, 2);
    }
  });

  it("does not report arrows that are part of an item's artwork", async () => {
    const { handlers, getScene } = createEnv();
    const res = await handlers.insert_library_items({ items: [{ itemId: "server", x: 0, y: 0 }] });
    const arrowWarnings = (warnings) => warnings.map((w) => w.type).filter((type) => /arrow/.test(type));
    assert.deepEqual(arrowWarnings(res.warnings), []);
    // The same loose arrow is still a problem when it belongs to the diagram.
    const drawn = getScene().map((el) => ({ ...el, customData: undefined }));
    assert.ok(arrowWarnings(analyzeLayout(drawn)).includes("disconnected_arrow"));
  });

  it("adds no anchor rectangle when addAnchors is false", async () => {
    const { handlers, getScene } = createEnv();
    const res = await handlers.insert_library_items({
      items: [{ itemId: "icon", x: 0, y: 0 }],
      addAnchors: false,
    });
    assert.equal(res.inserted[0].anchorId, null);
    assert.equal(res.hint, undefined);
    assert.equal(getScene().length, 1 + 2);
  });

  it("inserts nothing when any entry is invalid", async () => {
    const { handlers, getScene } = createEnv();
    const ok = { itemId: "icon", x: 0, y: 0 };
    const insert = (bad) => handlers.insert_library_items({ items: [ok, bad] });
    await assert.rejects(insert({ itemId: "nope", x: 0, y: 0 }), { code: "NOT_FOUND" });
    await assert.rejects(insert({ itemId: "photo", x: 0, y: 0 }), { code: "UNSUPPORTED_ITEM" });
    await assert.rejects(insert({ itemId: "icon", x: "1", y: 0 }), { code: "INVALID_PARAMS" });
    await assert.rejects(insert({ ...ok, width: 0 }), { code: "INVALID_PARAMS" });
    await assert.rejects(handlers.insert_library_items({ items: [] }), { code: "INVALID_PARAMS" });
    assert.equal(getScene().length, 1);
  });
});
