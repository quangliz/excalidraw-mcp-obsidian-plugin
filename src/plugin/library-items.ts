import { createHash } from "node:crypto";
import { getElementBBox, LIBRARY_ARTWORK_KEY } from "../shared/layout.ts";
import type {
  ElementSnapshot,
  LibraryItemSummary,
  SceneBounds,
} from "../shared/types.ts";

/** A raw Excalidraw element as stored in a library: any field may be present. */
export interface LibraryElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  [key: string]: unknown;
}

/** Image data in the shape ExcalidrawAutomate keeps in its `imagesDict`. */
export interface LibraryImage {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
}

export interface LibraryItem {
  id: string;
  name: string | null;
  /** Name of the vault library file, without folder and extension. */
  library?: string;
  elements: LibraryElement[];
  /** Data of the item's images, by the `fileId` its elements use. */
  images?: Record<string, LibraryImage>;
  /** Images the library has no data for. */
  missingImages?: number;
}

export interface LibraryItemCopy {
  elements: LibraryElement[];
  groupId: string | null;
  anchorId: string | null;
  bounds: SceneBounds;
}

const MAX_SUMMARY_TEXT = 160;

/** Types `connect_elements` can attach an arrow to. */
const BINDABLE_TYPES = new Set(["rectangle", "ellipse", "diamond", "text", "image", "embeddable"]);

/** An anchor must cover this share of the item's width and height. */
const ANCHOR_MIN_COVERAGE = 0.8;

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/** Obsidian Excalidraw stores text as `^id` block refs and expects 8 characters. */
function randomElementId(): string {
  let id = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
    id += ID_ALPHABET[byte % ID_ALPHABET.length];
  }
  return id;
}

function isLibraryElement(value: unknown): value is LibraryElement {
  if (!value || typeof value !== "object") return false;
  const el = value as Record<string, unknown>;
  return (
    typeof el.id === "string" &&
    typeof el.type === "string" &&
    [el.x, el.y, el.width, el.height].every((n) => typeof n === "number" && Number.isFinite(n)) &&
    el.isDeleted !== true
  );
}

/**
 * Reads the library shapes Excalidraw has used: `{ libraryItems }` (v2),
 * `{ library }` (v1, a list of element arrays), or the bare list of either.
 */
export function parseLibrary(
  raw: unknown,
  libraryOf: (itemId: string) => string | undefined = () => undefined,
): LibraryItem[] {
  const data = raw as { libraryItems?: unknown; library?: unknown } | unknown[] | null | undefined;
  const list = Array.isArray(data) ? data : (data?.libraryItems ?? data?.library);
  if (!Array.isArray(list)) return [];

  const items: LibraryItem[] = [];
  list.forEach((entry: unknown, index) => {
    const record = (Array.isArray(entry) ? { elements: entry } : (entry ?? {})) as {
      id?: unknown;
      name?: unknown;
      elements?: unknown;
    };
    const elements = Array.isArray(record.elements)
      ? record.elements.filter(isLibraryElement)
      : [];
    if (elements.length === 0) return;
    const id = typeof record.id === "string" && record.id ? record.id : `item-${index + 1}`;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    const library = libraryOf(id);
    items.push({ id, name: name || null, ...(library ? { library } : {}), elements });
  });
  return items;
}

export function hasImages(item: LibraryItem): boolean {
  return item.elements.some((el) => el.type === "image");
}

/**
 * Pairs an item's images with their data from `files`, the map a library file
 * may carry (Excalidraw itself neither writes nor reads it). Images without
 * data are left out of the item and counted, unless nothing else would remain.
 *
 * File IDs are replaced by a content hash: equal images share one vault file,
 * different ones never clash, and the ID suits Obsidian's drawing format.
 */
export function resolveImages(item: LibraryItem, files: unknown): LibraryItem {
  if (!hasImages(item)) return item;
  const images: Record<string, LibraryImage> = {};
  const elements: LibraryElement[] = [];
  for (const el of item.elements) {
    if (el.type !== "image") {
      elements.push(el);
      continue;
    }
    const file = (files as Record<string, { dataURL?: unknown }> | undefined)?.[String(el.fileId)];
    const dataURL = typeof file?.dataURL === "string" ? file.dataURL : "";
    const mimeType = /^data:(image\/[\w.+-]+)[;,]/.exec(dataURL)?.[1];
    if (!mimeType) continue;
    const id = createHash("sha1").update(dataURL).digest("hex");
    images[id] = { id, mimeType, dataURL, created: Date.now() };
    elements.push({ ...el, fileId: id, status: "saved" });
  }
  const missingImages = item.elements.length - elements.length;
  return {
    ...item,
    elements: elements.length > 0 ? elements : item.elements,
    images,
    ...(missingImages > 0 ? { missingImages } : {}),
  };
}

function getBounds(elements: LibraryElement[]): SceneBounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    const box = getElementBBox(el as unknown as ElementSnapshot);
    minX = Math.min(minX, box.x1);
    minY = Math.min(minY, box.y1);
    maxX = Math.max(maxX, box.x2);
    maxY = Math.max(maxY, box.y2);
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function getItemWidth(item: LibraryItem): number {
  return getBounds(item.elements).width;
}

function getItemText(item: LibraryItem): string {
  return item.elements
    .filter((el) => el.type === "text")
    .map((el) => String(el.originalText ?? el.text ?? ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isUnlabeled(item: LibraryItem): boolean {
  return !item.name && !getItemText(item);
}

/** Why an item cannot be inserted, or undefined when it can. */
export function getUnsupportedReason(item: LibraryItem): string | undefined {
  return item.elements.every((el) => el.type === "image" && !item.images?.[String(el.fileId)])
    ? "Contains only images, and its library has no data for them."
    : undefined;
}

export function matchesQuery(item: LibraryItem, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [item.name ?? "", item.library ?? "", getItemText(item)]
    .join("\n")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export function isInLibrary(item: LibraryItem, library: string): boolean {
  return (item.library ?? "").toLowerCase().includes(library.trim().toLowerCase());
}

/** Number of items per library file, for items that come from one. */
export function countByLibrary(items: LibraryItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { library } of items) if (library) counts[library] = (counts[library] ?? 0) + 1;
  return counts;
}

export function summarizeLibraryItem(item: LibraryItem): LibraryItemSummary {
  const bounds = getBounds(item.elements);
  const typeCounts: Partial<Record<string, number>> = {};
  for (const el of item.elements) typeCounts[el.type] = (typeCounts[el.type] ?? 0) + 1;
  const text = getItemText(item);
  const unsupportedReason = getUnsupportedReason(item);
  return {
    itemId: item.id,
    name: item.name,
    ...(item.library ? { library: item.library } : {}),
    width: Math.round(bounds.width),
    height: Math.round(bounds.height),
    elementCount: item.elements.length,
    typeCounts,
    ...(text
      ? { text: text.length > MAX_SUMMARY_TEXT ? `${text.slice(0, MAX_SUMMARY_TEXT)}…` : text }
      : {}),
    ...(item.missingImages ? { missingImages: item.missingImages } : {}),
    ...(unsupportedReason ? { unsupportedReason } : {}),
  };
}

function scalePoint(value: unknown, scale: number): unknown {
  return Array.isArray(value)
    ? value.map((n: unknown) => (typeof n === "number" ? n * scale : n))
    : value;
}

/** Scales an element's geometry in place around the origin. */
function scaleElement(el: LibraryElement, scale: number): void {
  el.x *= scale;
  el.y *= scale;
  el.width *= scale;
  el.height *= scale;
  if (typeof el.fontSize === "number") el.fontSize *= scale;
  if (Array.isArray(el.points)) el.points = el.points.map((p) => scalePoint(p, scale));
  if (Array.isArray(el.fixedSegments)) {
    el.fixedSegments = (el.fixedSegments as Record<string, unknown>[]).map((segment) => ({
      ...segment,
      start: scalePoint(segment.start, scale),
      end: scalePoint(segment.end, scale),
    }));
  }
}

function findAnchor(elements: LibraryElement[], bounds: SceneBounds): string | null {
  let best: { id: string; area: number } | null = null;
  for (const el of elements) {
    // Bound text moves with its container, which is the better target.
    if (!BINDABLE_TYPES.has(el.type) || el.containerId) continue;
    const box = getElementBBox(el as unknown as ElementSnapshot);
    if (
      box.width < bounds.width * ANCHOR_MIN_COVERAGE ||
      box.height < bounds.height * ANCHOR_MIN_COVERAGE
    ) {
      continue;
    }
    const area = box.width * box.height;
    if (!best || area > best.area) best = { id: el.id, area };
  }
  return best?.id ?? null;
}

function createAnchor(id: string, bounds: SceneBounds): LibraryElement {
  return {
    id,
    type: "rectangle",
    x: bounds.minX,
    y: bounds.minY,
    width: bounds.width,
    height: bounds.height,
    angle: 0,
    strokeColor: "transparent",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 1,
    strokeStyle: "solid",
    roughness: 0,
    opacity: 100,
    roundness: null,
    seed: 1,
    version: 1,
    versionNonce: 0,
    updated: 1,
    isDeleted: false,
    groupIds: [],
    frameId: null,
    boundElements: null,
    link: null,
    locked: false,
  };
}

/**
 * Copies an item to a position under fresh element and group IDs, so the same
 * item can be placed many times. References to elements outside the item are
 * dropped. `isIdTaken` guards against IDs already used by the scene.
 */
export function copyLibraryItem(
  item: LibraryItem,
  placement: { x: number; y: number; scale?: number },
  options: { addAnchor?: boolean; isIdTaken?: (id: string) => boolean } = {},
): LibraryItemCopy {
  const used = new Set<string>();
  const newId = (): string => {
    for (;;) {
      const id = randomElementId();
      if (used.has(id) || options.isIdTaken?.(id)) continue;
      used.add(id);
      return id;
    }
  };

  const elementIds = new Map(item.elements.map((el) => [el.id, newId()]));
  const groupIds = new Map<string, string>();
  const mapGroup = (id: string): string => {
    let mapped = groupIds.get(id);
    if (!mapped) groupIds.set(id, (mapped = newId()));
    return mapped;
  };
  const mapRef = (id: unknown): string | null => elementIds.get(id as string) ?? null;
  const mapBinding = (binding: unknown): unknown => {
    const target = mapRef((binding as { elementId?: unknown } | null)?.elementId);
    return target ? { ...(binding as object), elementId: target } : null;
  };

  const elements = item.elements.map((source) => {
    const el = structuredClone(source);
    el.id = elementIds.get(source.id)!;
    el.groupIds = Array.isArray(el.groupIds) ? el.groupIds.map(mapGroup) : [];
    el.frameId = mapRef(el.frameId);
    el.boundElements = Array.isArray(el.boundElements)
      ? (el.boundElements as { id: string }[]).flatMap((ref) => {
          const id = mapRef(ref.id);
          return id ? [{ ...ref, id }] : [];
        })
      : null;
    if ("containerId" in el) el.containerId = mapRef(el.containerId);
    if ("startBinding" in el) el.startBinding = mapBinding(el.startBinding);
    if ("endBinding" in el) el.endBinding = mapBinding(el.endBinding);
    // Excalidraw rebuilds text from rawText, which library items carry as "".
    if (el.type === "text") el.rawText ||= el.originalText || el.text;
    if (el.type === "arrow") {
      el.customData = { ...(el.customData as object | undefined), [LIBRARY_ARTWORK_KEY]: true };
    }
    // Stacking order comes from the array; a foreign fractional index would clash.
    delete el.index;
    return el;
  });

  if (placement.scale !== undefined) {
    for (const el of elements) scaleElement(el, placement.scale);
  }
  const origin = getBounds(elements);
  for (const el of elements) {
    el.x += placement.x - origin.minX;
    el.y += placement.y - origin.minY;
  }

  const bounds = getBounds(elements);
  let anchorId = findAnchor(elements, bounds);
  if (!anchorId && options.addAnchor) {
    anchorId = newId();
    elements.unshift(createAnchor(anchorId, bounds));
  }

  let groupId: string | null = null;
  if (elements.length > 1) {
    groupId = newId();
    // Excalidraw lists groups innermost first.
    for (const el of elements) (el.groupIds as string[]).push(groupId);
  }

  return { elements, groupId, anchorId, bounds };
}

export const SHEET_CELL_SIZE = 180;
const SHEET_COLUMNS = 6;
const SHEET_GAP = 24;
const SHEET_LABEL_HEIGHT = 28;

/** Position of each cell of the preview contact sheet, and of the item inside it. */
export function layoutContactSheet(
  items: LibraryItem[],
): { label: { x: number; y: number }; elements: LibraryElement[] }[] {
  return items.map((item, index) => {
    const cellX = (index % SHEET_COLUMNS) * (SHEET_CELL_SIZE + SHEET_GAP);
    const cellY =
      Math.floor(index / SHEET_COLUMNS) * (SHEET_CELL_SIZE + SHEET_LABEL_HEIGHT + SHEET_GAP);
    const label = { x: cellX, y: cellY };
    if (getUnsupportedReason(item)) return { label, elements: [] };

    const { width, height } = getBounds(item.elements);
    const scale = Math.min(1, SHEET_CELL_SIZE / Math.max(width, height, 1));
    const copy = copyLibraryItem(item, {
      x: cellX + (SHEET_CELL_SIZE - width * scale) / 2,
      y: cellY + SHEET_LABEL_HEIGHT + (SHEET_CELL_SIZE - height * scale) / 2,
      scale,
    });
    return { label, elements: copy.elements };
  });
}
