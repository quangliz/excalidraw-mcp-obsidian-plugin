import type { BridgeAction } from "./protocol.ts";

export interface McpToolSchema {
  name: BridgeAction;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
}

const ELEMENT_TYPES = [
  "rectangle",
  "ellipse",
  "diamond",
  "text",
  "arrow",
  "line",
  "frame",
  "freedraw",
  "image",
  "embeddable",
];

const FILE_PATH_PROP = {
  type: "string",
  description:
    "Optional vault-relative path to an open Excalidraw note (e.g. 'Drawings/arch.excalidraw.md'). Defaults to the active/first Excalidraw view.",
};

const POINT_SCHEMA = {
  type: "array",
  items: { type: "number" },
  minItems: 2,
  maxItems: 2,
};

const ROUNDNESS_SCHEMA = {
  anyOf: [
    {
      type: "object",
      properties: {
        type: { type: "number" },
        value: { type: "number" },
      },
      required: ["type"],
    },
    { type: "null" },
  ],
};

const BINDING_SCHEMA = {
  anyOf: [
    {
      type: "object",
      properties: {
        elementId: { type: "string" },
        focus: { type: "number" },
        gap: { type: "number" },
        fixedPoint: {
          anyOf: [POINT_SCHEMA, { type: "null" }],
        },
      },
      required: ["elementId"],
    },
    { type: "null" },
  ],
};

const STYLE_PROPS: Record<string, unknown> = {
  strokeColor: { type: "string" },
  backgroundColor: { type: "string" },
  fillStyle: { type: "string" },
  strokeWidth: { type: "number" },
  strokeStyle: { type: "string" },
  roughness: { type: "number" },
  opacity: { type: "number" },
  roundness: ROUNDNESS_SCHEMA,
  fontFamily: { type: "number" },
  fontSize: { type: "number" },
  textAlign: { type: "string" },
  verticalAlign: { type: "string" },
  startArrowHead: { type: ["string", "null"] },
  endArrowHead: { type: ["string", "null"] },
  angle: { type: "number" },
};

const ELEMENT_STYLE_SCHEMA = {
  type: "object",
  properties: STYLE_PROPS,
};

export const MCP_TOOLS: McpToolSchema[] = [
  {
    name: "get_scene_info",
    description:
      "Inspect the target Excalidraw scene in Obsidian: filePath, title, elementCount, bounds, typeCounts, frameIds, and appState.",
    inputSchema: {
      type: "object",
      properties: { filePath: FILE_PATH_PROP },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_elements",
    description:
      "Retrieve element snapshots from the Excalidraw scene, optionally filtered by element IDs.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of element IDs to retrieve.",
        },
        includeDeleted: {
          type: "boolean",
          description: "Include soft-deleted elements (default false).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "search_elements",
    description:
      "Search elements in the Excalidraw scene by text query, element type, frameId, or groupId.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        query: { type: "string", description: "Case-insensitive text substring to match." },
        types: {
          type: "array",
          items: { type: "string", enum: ELEMENT_TYPES },
          description: "Filter by element types.",
        },
        frameId: { type: "string", description: "Filter by enclosing frame ID." },
        groupId: { type: "string", description: "Filter by group ID." },
        limit: { type: "integer", minimum: 1, description: "Maximum elements to return." },
        includeDeleted: { type: "boolean" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_selected_elements",
    description: "Get the currently selected elements in the Excalidraw view.",
    inputSchema: {
      type: "object",
      properties: { filePath: FILE_PATH_PROP },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "set_view",
    description:
      "Pan and zoom the Excalidraw viewport to specific elements, full content, or explicit coordinates.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        targetElementIds: {
          type: "array",
          items: { type: "string" },
          description: "Element IDs to center in the viewport.",
        },
        scrollToContent: {
          type: "boolean",
          description: "Fit all scene content (or targetElementIds) in view.",
        },
        zoom: { type: "number", exclusiveMinimum: 0, description: "Zoom factor (e.g. 1.0)." },
        scrollX: { type: "number" },
        scrollY: { type: "number" },
        padding: { type: "number" },
      },
    },
  },
  {
    name: "create_elements",
    description:
      "Create one or more Excalidraw elements (shapes, text, frames, lines, arrows) and return created snapshots plus layoutWarnings.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        elements: {
          type: "array",
          minItems: 1,
          description: "Elements to add to the scene.",
          items: {
            type: "object",
            properties: {
              ...STYLE_PROPS,
              id: { type: "string" },
              type: { type: "string", enum: ELEMENT_TYPES },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              text: { type: "string" },
              points: { type: "array", items: POINT_SCHEMA },
              frameId: { type: ["string", "null"] },
              groupIds: { type: "array", items: { type: "string" } },
              containerId: { type: ["string", "null"] },
              startBinding: BINDING_SCHEMA,
              endBinding: BINDING_SCHEMA,
              label: {
                type: "object",
                properties: {
                  text: { type: "string" },
                  fontSize: { type: "number" },
                  fontFamily: { type: "number" },
                  strokeColor: { type: "string" },
                  textAlign: { type: "string", enum: ["left", "center", "right"] },
                  verticalAlign: { type: "string", enum: ["top", "middle", "bottom"] },
                },
                required: ["text"],
              },
              customData: { type: "object", additionalProperties: true },
              style: ELEMENT_STYLE_SCHEMA,
            },
            required: ["type", "x", "y"],
          },
        },
        selectCreated: { type: "boolean" },
        scrollToCreated: { type: "boolean" },
      },
      required: ["elements"],
    },
  },
  {
    name: "update_elements",
    description:
      "Update properties (position, size, text, colors, bindings, etc.) of existing Excalidraw elements by ID and return layoutWarnings.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        updates: {
          type: "array",
          minItems: 1,
          description: "Element patches keyed by id.",
          items: {
            type: "object",
            properties: {
              ...STYLE_PROPS,
              id: { type: "string" },
              x: { type: "number" },
              y: { type: "number" },
              width: { type: "number" },
              height: { type: "number" },
              text: { type: "string" },
              points: { type: "array", items: POINT_SCHEMA },
              frameId: { type: ["string", "null"] },
              groupIds: { type: "array", items: { type: "string" } },
              containerId: { type: ["string", "null"] },
              startBinding: BINDING_SCHEMA,
              endBinding: BINDING_SCHEMA,
              isDeleted: { type: "boolean" },
              customData: { type: "object", additionalProperties: true },
              style: ELEMENT_STYLE_SCHEMA,
            },
            required: ["id"],
          },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "delete_elements",
    description: "Delete elements by ID from the Excalidraw scene.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        ids: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description: "Element IDs to delete.",
        },
        deleteBoundElements: {
          type: "boolean",
          description: "Also delete bound text/arrow elements attached to the deleted targets.",
        },
      },
      required: ["ids"],
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "connect_elements",
    description:
      "Create a bound arrow connecting two existing Excalidraw elements (fromId -> toId) with optional label, anchors, and line style, returning layoutWarnings.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        fromId: { type: "string", description: "Source element ID." },
        toId: { type: "string", description: "Target element ID." },
        label: { type: "string", description: "Optional arrow label." },
        startAnchor: {
          type: "string",
          enum: ["auto", "top", "bottom", "left", "right", "center"],
        },
        endAnchor: {
          type: "string",
          enum: ["auto", "top", "bottom", "left", "right", "center"],
        },
        lineType: { type: "string", enum: ["straight", "curved", "elbow"] },
        style: ELEMENT_STYLE_SCHEMA,
      },
      required: ["fromId", "toId"],
    },
  },
  {
    name: "add_mermaid",
    description:
      "Convert Mermaid diagram syntax into native Excalidraw elements on the board and return layoutWarnings.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        mermaid: { type: "string", minLength: 1, description: "Mermaid diagram definition." },
        offsetX: { type: "number" },
        offsetY: { type: "number" },
        fontSize: { type: "number", exclusiveMinimum: 0 },
      },
      required: ["mermaid"],
    },
  },
  {
    name: "search_library_items",
    description:
      "List or search the user's personal Excalidraw library (stencils they saved for reuse). Prefer these over drawing an equivalent icon from scratch. Many items have no name: when a query misses, call again without query and with includePreview: true to pick by sight.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Case-insensitive words that must all appear in the item's name, library file name, or text.",
        },
        library: {
          type: "string",
          description:
            "Only items from library files whose name contains this. The result's libraries field lists them all.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum items to return (default 24).",
        },
        offset: { type: "integer", minimum: 0, description: "Matches to skip, for paging." },
        includePreview: {
          type: "boolean",
          description:
            "Also return one PNG contact sheet of the returned items, numbered by previewNumber (default false).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "insert_library_items",
    description:
      "Insert copies of personal library items into the drawing, each as one group, and return their element IDs, bounds, anchorId, and layoutWarnings. To draw arrows to or from items, call connect_elements with their anchorIds; arrows made with create_elements stay loose. Images inside items are saved to the vault as attachments; missingImages counts those the library has no data for. The library itself is never changed.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        items: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          description: "Items to place. The same itemId may be repeated.",
          items: {
            type: "object",
            properties: {
              itemId: { type: "string", description: "itemId from search_library_items." },
              x: { type: "number", description: "Left edge of the placed item." },
              y: { type: "number", description: "Top edge of the placed item." },
              width: {
                type: "number",
                exclusiveMinimum: 0,
                description: "Scale the item uniformly to this width (default: original size).",
              },
            },
            required: ["itemId", "x", "y"],
          },
        },
        addAnchors: {
          type: "boolean",
          description:
            "Add an invisible rectangle, grouped with the item, around items that have no shape spanning them, so every item has an anchorId (default true).",
        },
        selectCreated: { type: "boolean" },
        scrollToCreated: { type: "boolean" },
      },
      required: ["items"],
    },
  },
  {
    name: "align_elements",
    description:
      "Align or evenly distribute a list of elements (left, center, right, top, middle, bottom, distribute-horizontal, distribute-vertical).",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        ids: {
          type: "array",
          minItems: 2,
          items: { type: "string" },
          description: "Element IDs to align or distribute.",
        },
        alignment: {
          type: "string",
          enum: [
            "left",
            "center",
            "right",
            "top",
            "middle",
            "bottom",
            "distribute-horizontal",
            "distribute-vertical",
          ],
        },
      },
      required: ["ids", "alignment"],
    },
  },
  {
    name: "restack_elements",
    description: "Change z-order stacking of elements (front, back, forward, backward).",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        ids: {
          type: "array",
          minItems: 1,
          items: { type: "string" },
          description: "Element IDs to restack.",
        },
        direction: { type: "string", enum: ["front", "back", "forward", "backward"] },
      },
      required: ["ids", "direction"],
    },
  },
  {
    name: "clear_scene",
    description:
      "Remove all elements from the Excalidraw scene. Requires confirm: true to prevent accidental data loss.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        confirm: {
          type: "boolean",
          description: "Safety guard: must be true to clear the scene.",
        },
      },
      required: ["confirm"],
    },
    annotations: { destructiveHint: true },
  },
  {
    name: "check_layout",
    description:
      "Run deterministic layout analysis on the scene to detect text_overflow, shape_overlap, arrow_intersects_shape, and disconnected_arrow.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional subset of element IDs.",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "export_image",
    description:
      "Export the Excalidraw board (or specific element IDs) as PNG or SVG. PNG returns both JSON metadata and a native MCP image block; SVG returns metadata and SVG text. Optionally saves to a vault-relative path via saveToVaultPath.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: FILE_PATH_PROP,
        format: {
          type: "string",
          enum: ["png", "svg"],
          default: "png",
          description: "Export format: 'png' (default) or 'svg'.",
        },
        ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional subset of element IDs to export.",
        },
        includeBoundElements: {
          type: "boolean",
          description:
            "When ids are provided, automatically include bound text/arrows (default true).",
        },
        background: { type: "boolean", description: "Include scene background color." },
        padding: {
          type: "number",
          minimum: 0,
          description: "Padding around exported bounds in px.",
        },
        scale: {
          type: "number",
          exclusiveMinimum: 0,
          description: "Export scale factor (e.g. 1 or 2).",
        },
        darkMode: { type: "boolean", description: "Render using dark mode palette." },
        embedScene: { type: "boolean", description: "Embed Excalidraw scene data in output." },
        saveToVaultPath: {
          type: "string",
          description:
            "Optional vault-relative path to save the exported image (e.g. 'Assets/architecture.png'), indexed immediately for Obsidian / Antidian read_note.",
        },
        outputPath: {
          type: "string",
          description: "Alias for saveToVaultPath (vault-relative path).",
        },
      },
    },
    annotations: { readOnlyHint: true },
  },
];
