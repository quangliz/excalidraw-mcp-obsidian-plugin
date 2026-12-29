import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { analyzeLayout } from "../src/shared/layout.ts";
import { validateVaultRelativePath } from "../src/shared/protocol.ts";

describe("analyzeLayout", () => {
  it("returns 0 warnings for a clean, non-overlapping connected diagram", () => {
    const elements = [
      {
        id: "frame-1",
        type: "frame",
        x: 0,
        y: 0,
        width: 700,
        height: 300,
      },
      {
        id: "box-a",
        type: "rectangle",
        x: 40,
        y: 80,
        width: 180,
        height: 80,
        frameId: "frame-1",
        boundElements: [
          { id: "text-a", type: "text" },
          { id: "arrow-1", type: "arrow" },
        ],
      },
      {
        id: "text-a",
        type: "text",
        x: 60,
        y: 105,
        width: 140,
        height: 25,
        fontSize: 20,
        text: "Client App",
        containerId: "box-a",
      },
      {
        id: "box-b",
        type: "rectangle",
        x: 340,
        y: 80,
        width: 180,
        height: 80,
        frameId: "frame-1",
        boundElements: [
          { id: "text-b", type: "text" },
          { id: "arrow-1", type: "arrow" },
        ],
      },
      {
        id: "text-b",
        type: "text",
        x: 360,
        y: 105,
        width: 140,
        height: 25,
        fontSize: 20,
        text: "API Server",
        containerId: "box-b",
      },
      {
        id: "arrow-1",
        type: "arrow",
        x: 220,
        y: 120,
        width: 120,
        height: 0,
        points: [
          [0, 0],
          [120, 0],
        ],
        startBinding: { elementId: "box-a" },
        endBinding: { elementId: "box-b" },
      },
    ];

    const warnings = analyzeLayout(elements);
    assert.deepEqual(warnings, []);
  });

  it("ignores deleted elements when checking overlaps and text overflow", () => {
    const elements = [
      {
        id: "box-1",
        type: "rectangle",
        x: 0,
        y: 0,
        width: 150,
        height: 80,
      },
      {
        id: "box-deleted",
        type: "rectangle",
        x: 20,
        y: 10,
        width: 150,
        height: 80,
        isDeleted: true,
      },
      {
        id: "text-deleted",
        type: "text",
        x: -100,
        y: 0,
        width: 500,
        height: 200,
        text: "Deleted overflow",
        containerId: "box-1",
        isDeleted: true,
      },
    ];

    assert.deepEqual(analyzeLayout(elements), []);
  });

  describe("text_overflow", () => {
    it("flags bound text whose bounds exceed its container shape", () => {
      const elements = [
        {
          id: "box-1",
          type: "rectangle",
          x: 100,
          y: 100,
          width: 120,
          height: 50,
        },
        {
          id: "text-1",
          type: "text",
          x: 80,
          y: 105,
          width: 170,
          height: 40,
          fontSize: 20,
          text: "Too wide text",
          containerId: "box-1",
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "text_overflow");
      assert.deepEqual(warnings[0].elementIds, ["text-1", "box-1"]);
    });

    it("flags bound text whose wrapped content overflows container height even if box width is small", () => {
      const elements = [
        {
          id: "box-1",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 120,
          height: 40,
        },
        {
          id: "text-1",
          type: "text",
          x: 10,
          y: 5,
          width: 100,
          height: 30,
          fontSize: 20,
          text: "Line 1\nLine 2\nLine 3\nLine 4",
          containerId: "box-1",
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "text_overflow");
    });

    it("flags standalone text whose content exceeds its own bounding box", () => {
      const elements = [
        {
          id: "standalone-text",
          type: "text",
          x: 0,
          y: 0,
          width: 80,
          height: 25,
          fontSize: 20,
          text: "Supercalifragilisticexpialidocious",
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "text_overflow");
      assert.deepEqual(warnings[0].elementIds, ["standalone-text"]);
    });

    it("trusts the size Excalidraw measured, whatever the script or font", () => {
      // [text, width, height, fontSize, container size], as measured in Excalidraw.
      const measured = [
        ["Người dùng", 105, 25, 20],
        ["Hệ thống quản lý", 212, 32, 28],
        ["illicit little lily", 151, 32, 28],
        ["数据库服务器", 120, 25, 20],
        ["Supercalifragilisticexpialidocious", 308, 25, 20],
        ["Web server", 106, 25, 20, [120, 40]],
        ["Đăng nhập\nbằng Google", 115, 50, 20, [160, 60]],
        ["A long sentence that\nhas to wrap over\nseveral lines to fit\nin the box", 208, 100, 20, [220, 110]],
      ];
      for (const [text, width, height, fontSize, box] of measured) {
        const [w, h] = box ?? [width, height];
        const el = {
          id: "t", type: "text", x: (w - width) / 2, y: (h - height) / 2, width, height, fontSize, text,
        };
        const scene = box
          ? [{ id: "b", type: "rectangle", x: 0, y: 0, width: w, height: h }, { ...el, containerId: "b" }]
          : [el, { ...el, id: "rotated", x: 1000, angle: Math.PI / 2 }];
        assert.deepEqual(analyzeLayout(scene), [], text);
      }
    });
  });

  describe("shape_overlap", () => {
    it("flags colliding shapes that partially overlap", () => {
      const elements = [
        {
          id: "rect-1",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 150,
          height: 100,
        },
        {
          id: "ellipse-1",
          type: "ellipse",
          x: 100,
          y: 40,
          width: 150,
          height: 100,
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "shape_overlap");
      assert.deepEqual(warnings[0].elementIds, ["rect-1", "ellipse-1"]);
    });

    it("ignores intentional containment when an outer shape encloses an inner shape", () => {
      const elements = [
        {
          id: "outer-box",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 400,
          height: 250,
        },
        {
          id: "inner-a",
          type: "rectangle",
          x: 30,
          y: 40,
          width: 140,
          height: 80,
        },
        {
          id: "inner-b",
          type: "diamond",
          x: 220,
          y: 40,
          width: 140,
          height: 80,
        },
      ];

      assert.deepEqual(analyzeLayout(elements), []);
    });

    it("ignores frames overlapping their child shapes", () => {
      const elements = [
        {
          id: "frame-1",
          type: "frame",
          x: 0,
          y: 0,
          width: 500,
          height: 300,
        },
        {
          id: "child-1",
          type: "rectangle",
          x: 40,
          y: 40,
          width: 120,
          height: 80,
          frameId: "frame-1",
        },
      ];

      assert.deepEqual(analyzeLayout(elements), []);
    });
  });

  describe("grouped shapes", () => {
    const shape = (id, x, groupIds) => ({
      id, type: "rectangle", x, y: 0, width: 60, height: 60, groupIds,
    });
    const arrow = (id, startId, endId, groupIds = []) => ({
      id, type: "arrow", x: 0, y: 30, width: 400, height: 0, groupIds,
      points: [[0, 0], [400, 0]],
      startBinding: { elementId: startId },
      endBinding: { elementId: endId },
    });
    const types = (elements) => analyzeLayout(elements).map((w) => w.type);

    it("ignores overlaps between the parts of one group, but not between groups", () => {
      assert.deepEqual(types([shape("a", 0, ["g"]), shape("b", 30, ["g"])]), []);
      assert.deepEqual(types([shape("a", 0, ["g"]), shape("b", 30, ["h"])]), ["shape_overlap"]);
      assert.deepEqual(types([shape("a", 0, ["g"]), shape("b", 30, [])]), ["shape_overlap"]);
    });

    it("still reports overlaps inside a grouped diagram with bound arrows", () => {
      const found = types([
        shape("a", 0, ["g"]),
        shape("b", 30, ["g"]),
        arrow("e", "a", "b", ["g"]),
      ]);
      assert.ok(found.includes("shape_overlap"));
    });

    it("lets an arrow cross the group it is attached to, but not other shapes", () => {
      const scene = (midGroup) => [
        shape("start", 0, []),
        shape("mid", 200, midGroup),
        shape("target", 340, ["g"]),
        arrow("e", "start", "target"),
      ];
      assert.deepEqual(types(scene(["g"])), []);
      assert.deepEqual(types(scene([])), ["arrow_intersects_shape"]);
    });
  });

  describe("arrow_intersects_shape", () => {
    it("flags an arrow passing through an unrelated middle shape", () => {
      const elements = [
        {
          id: "start",
          type: "rectangle",
          x: 0,
          y: 50,
          width: 100,
          height: 60,
        },
        {
          id: "obstacle",
          type: "rectangle",
          x: 180,
          y: 30,
          width: 100,
          height: 100,
        },
        {
          id: "end",
          type: "rectangle",
          x: 360,
          y: 50,
          width: 100,
          height: 60,
        },
        {
          id: "arrow-1",
          type: "arrow",
          x: 100,
          y: 80,
          width: 260,
          height: 0,
          points: [
            [0, 0],
            [260, 0],
          ],
          startBinding: { elementId: "start" },
          endBinding: { elementId: "end" },
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "arrow_intersects_shape");
      assert.deepEqual(warnings[0].elementIds, ["arrow-1", "obstacle"]);
    });

    it("does not flag an arrow traversing inside an enclosing container box", () => {
      const elements = [
        {
          id: "container",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 500,
          height: 200,
        },
        {
          id: "start",
          type: "rectangle",
          x: 30,
          y: 60,
          width: 120,
          height: 60,
        },
        {
          id: "end",
          type: "rectangle",
          x: 300,
          y: 60,
          width: 120,
          height: 60,
        },
        {
          id: "arrow-1",
          type: "arrow",
          x: 150,
          y: 90,
          width: 150,
          height: 0,
          points: [
            [0, 0],
            [150, 0],
          ],
          startBinding: { elementId: "start" },
          endBinding: { elementId: "end" },
        },
      ];

      assert.deepEqual(analyzeLayout(elements), []);
    });
  });

  describe("disconnected_arrow", () => {
    it("flags an arrow missing startBinding or endBinding", () => {
      const elements = [
        {
          id: "box-1",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 60,
        },
        {
          id: "arrow-missing-end",
          type: "arrow",
          x: 100,
          y: 30,
          width: 120,
          height: 0,
          points: [
            [0, 0],
            [120, 0],
          ],
          startBinding: { elementId: "box-1" },
          endBinding: null,
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "disconnected_arrow");
      assert.equal(warnings[0].severity, "warning");
      assert.deepEqual(warnings[0].elementIds, ["arrow-missing-end"]);
    });

    it("flags an arrow pointing to a deleted or non-existent target as error", () => {
      const elements = [
        {
          id: "box-1",
          type: "rectangle",
          x: 0,
          y: 0,
          width: 100,
          height: 60,
        },
        {
          id: "box-2",
          type: "rectangle",
          x: 240,
          y: 0,
          width: 100,
          height: 60,
          isDeleted: true,
        },
        {
          id: "arrow-dangling",
          type: "arrow",
          x: 100,
          y: 30,
          width: 140,
          height: 0,
          points: [
            [0, 0],
            [140, 0],
          ],
          startBinding: { elementId: "box-1" },
          endBinding: { elementId: "box-2" },
        },
      ];

      const warnings = analyzeLayout(elements);
      assert.equal(warnings.length, 1);
      assert.equal(warnings[0].type, "disconnected_arrow");
      assert.equal(warnings[0].severity, "error");
      assert.deepEqual(warnings[0].elementIds, ["arrow-dangling"]);
    });
  });
});

describe("validateVaultRelativePath", () => {
  it("accepts clean vault-relative paths", () => {
    assert.deepEqual(validateVaultRelativePath("Drawings/architecture.excalidraw.md"), {
      ok: true,
      path: "Drawings/architecture.excalidraw.md",
    });
    assert.deepEqual(validateVaultRelativePath("diagram.excalidraw"), {
      ok: true,
      path: "diagram.excalidraw",
    });
    assert.deepEqual(validateVaultRelativePath("a/b/c/my..note.excalidraw.md"), {
      ok: true,
      path: "a/b/c/my..note.excalidraw.md",
    });
  });

  it("rejects empty, whitespace-only, or padded paths", () => {
    assert.equal(validateVaultRelativePath("").ok, false);
    assert.equal(validateVaultRelativePath("   ").ok, false);
    assert.equal(validateVaultRelativePath(" Drawings/test.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings/test.md ").ok, false);
  });

  it("rejects leading slashes, trailing slashes, and double slashes", () => {
    assert.equal(validateVaultRelativePath("/Drawings/test.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings/").ok, false);
    assert.equal(validateVaultRelativePath("Drawings//test.md").ok, false);
  });

  it("rejects path traversal segments (. and ..)", () => {
    assert.equal(validateVaultRelativePath("../secret.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings/../secret.md").ok, false);
    assert.equal(validateVaultRelativePath("./Drawings/test.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings/.").ok, false);
  });

  it("rejects Windows drive letters, backslashes, null bytes, and URI schemes", () => {
    assert.equal(validateVaultRelativePath("C:\\vault\\test.md").ok, false);
    assert.equal(validateVaultRelativePath("C:/vault/test.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings\\test.md").ok, false);
    assert.equal(validateVaultRelativePath("Drawings/test.md\0.png").ok, false);
    assert.equal(validateVaultRelativePath("file:///etc/passwd").ok, false);
    assert.equal(validateVaultRelativePath("obsidian://open?vault=test").ok, false);
  });
});

describe("analyzeLayout on large canvases", () => {
  it("stays fast and still reports overlaps and crossings in order", () => {
    const els = [];
    for (let i = 0; i < 2000; i++) {
      els.push({ id: `s${i}`, type: "rectangle", x: (i % 50) * 200, y: Math.floor(i / 50) * 150, width: 120, height: 80 });
    }
    for (let i = 0; i < 1000; i++) {
      const a = i * 2;
      els.push({
        id: `a${i}`, type: "arrow", x: (a % 50) * 200 + 120, y: Math.floor(a / 50) * 150 + 40,
        width: 80, height: 0, points: [[0, 0], [80, 0]],
        startBinding: { elementId: `s${a}` }, endBinding: { elementId: `s${a + 1}` },
      });
    }
    // Two overlapping shapes far apart in the list, and an arrow through a shape.
    els.push({ id: "late", type: "rectangle", x: 10, y: 10, width: 120, height: 80 });
    els.push({
      id: "cross", type: "arrow", x: 0, y: 1540, width: 400, height: 0, points: [[0, 0], [400, 0]],
      startBinding: { elementId: "s500" }, endBinding: { elementId: "s502" },
    });

    analyzeLayout(els); // warm up the JIT before timing
    const start = performance.now();
    const warnings = analyzeLayout(els);
    const ms = performance.now() - start;

    assert.ok(ms < 150, `analyzeLayout took ${ms.toFixed(1)} ms`);
    assert.deepEqual(
      warnings.map((w) => [w.type, ...w.elementIds]),
      [
        ["shape_overlap", "s0", "late"],
        ["arrow_intersects_shape", "a0", "late"],
        ["arrow_intersects_shape", "cross", "s501"],
      ],
    );
  });
});
