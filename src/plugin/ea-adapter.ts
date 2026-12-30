import type { App, TAbstractFile, TFile, WorkspaceLeaf } from "obsidian";
import { validateVaultRelativePath } from "../shared/protocol.ts";
import {
  copyLibraryItem,
  getItemWidth,
  hasImages,
  layoutContactSheet,
  parseLibrary,
  resolveImages,
  type LibraryElement,
  type LibraryImage,
  type LibraryItem,
} from "./library-items.ts";
import { computeRestackOrder } from "./restack-order.ts";
import type {
  AddMermaidInput,
  AnchorSide,
  BoundElementRef,
  ConnectElementsInput,
  CreateElementsInput,
  DeleteElementsInput,
  ElementBinding,
  ElementCreateSpec,
  ElementSnapshot,
  ElementStyle,
  ElementType,
  ExportImageInput,
  ExportImageOutput,
  GetSceneInfoOutput,
  InsertedLibraryItem,
  LibraryItemPlacement,
  RestackDirection,
  SetViewInput,
  SetViewOutput,
  UpdateElementsInput,
} from "../shared/types.ts";

export interface SceneReadResult {
  filePath: string;
  title: string;
  activeViewType?: string;
  appState?: GetSceneInfoOutput["appState"];
  elements: ElementSnapshot[];
}

export interface ElementPositionPatch {
  id: string;
  x: number;
  y: number;
}

export interface ExtendedExportImageInput extends ExportImageInput {
  includeBoundElements?: boolean;
  saveToVaultPath?: string;
}

export interface LibraryInsertRequest {
  filePath?: string;
  placements: { item: LibraryItem; placement: LibraryItemPlacement }[];
  addAnchors?: boolean;
  selectCreated?: boolean;
  scrollToCreated?: boolean;
}

export interface EaAdapter {
  isAvailable(): boolean;
  getActiveFilePath(): string | null;
  /** `ids` limits the returned elements to those ids (scene order kept). */
  getSceneElements(
    filePath?: string,
    includeDeleted?: boolean,
    ids?: readonly string[],
  ): Promise<SceneReadResult>;
  getSelectedElementIds(filePath?: string): Promise<{ filePath: string; selectedIds: string[] }>;
  setView(input: SetViewInput): Promise<SetViewOutput>;
  createElements(input: CreateElementsInput): Promise<{
    filePath: string;
    createdIds: string[];
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }>;
  updateElements(input: UpdateElementsInput): Promise<{
    filePath: string;
    updatedIds: string[];
    notFoundIds: string[];
    updatedElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }>;
  deleteElements(input: DeleteElementsInput): Promise<{
    filePath: string;
    deletedIds: string[];
    notFoundIds: string[];
    /** The scene after deletion; delete_elements reports layout warnings on it. */
    allElements: ElementSnapshot[];
  }>;
  connectElements(input: ConnectElementsInput): Promise<{
    filePath: string;
    arrowId: string;
    labelId?: string;
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }>;
  addMermaid(input: AddMermaidInput): Promise<{
    filePath: string;
    createdIds: string[];
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }>;
  /** Reads the user's library without ever opening Excalidraw's migration prompt. */
  readLibrary(): Promise<{ items: LibraryItem[]; notice?: string }>;
  renderLibraryPreview(items: LibraryItem[]): Promise<{ mimeType: string; data: string }>;
  insertLibraryItems(input: LibraryInsertRequest): Promise<{
    filePath: string;
    inserted: InsertedLibraryItem[];
    allElements: ElementSnapshot[];
  }>;
  applyElementPositions(
    filePath: string | undefined,
    patches: ElementPositionPatch[],
  ): Promise<{
    filePath: string;
    updatedElements: ElementSnapshot[];
  }>;
  restackElements(
    filePath: string | undefined,
    ids: string[],
    direction: RestackDirection,
  ): Promise<{
    filePath: string;
    /** Target ids found in the scene, in their prior z-order. Empty means nothing moved. */
    restackedIds: string[];
    order: string[];
  }>;
  clearScene(filePath?: string): Promise<{
    filePath: string;
    clearedCount: number;
  }>;
  exportImage(input: ExtendedExportImageInput): Promise<ExportImageOutput>;
}

export class EaAdapterError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "EaAdapterError";
    this.code = code;
  }
}

interface RawExcalidrawElement {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  angle?: number;
  text?: string;
  rawText?: string;
  originalText?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: string;
  verticalAlign?: string;
  groupIds?: string[];
  frameId?: string | null;
  boundElements?: BoundElementRef[] | null;
  containerId?: string | null;
  startBinding?: ElementBinding | null;
  endBinding?: ElementBinding | null;
  points?: [number, number][];
  strokeColor?: string;
  backgroundColor?: string;
  fillStyle?: string;
  strokeWidth?: number;
  strokeStyle?: string;
  roughness?: number;
  opacity?: number;
  roundness?: { type: number; value?: number } | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  startArrowHead?: string | null;
  endArrowHead?: string | null;
  isDeleted?: boolean;
  customData?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ExcalidrawAppState {
  viewBackgroundColor?: string;
  gridSize?: number | null;
  theme?: string;
  scrollX?: number;
  scrollY?: number;
  zoom?: { value?: number } | number;
}

interface ExcalidrawImperativeApi {
  getAppState?(): ExcalidrawAppState;
  updateScene?(sceneData: {
    elements?: RawExcalidrawElement[];
    appState?: Record<string, unknown>;
    captureUpdate?: string;
  }): void;
  scrollToContent?(
    target?: RawExcalidrawElement | RawExcalidrawElement[],
    opts?: { fitToViewport?: boolean; viewportZoomFactor?: number },
  ): void;
  bringToFront?(elements: RawExcalidrawElement[]): void;
  sendToBack?(elements: RawExcalidrawElement[]): void;
}

interface ExcalidrawViewLike {
  file?: TFile | null;
  getViewType?(): string;
  updateScene?(scene: { elements?: RawExcalidrawElement[]; captureUpdate?: string }): void;
  excalidrawAPI?: ExcalidrawImperativeApi;
}

/** The parts of the Excalidraw plugin that hold the user's library; none are public API. */
interface ExcalidrawPluginLike {
  settings?: {
    library2?: unknown;
    /** "vault" or "data-json"; absent in versions that only had the latter. */
    libraryStorageMode?: string;
    libraryMigrationStatus?: string;
    libraryMigrationSnoozeUntil?: number;
  };
  getStencilLibrary?(): unknown;
  getLegacyStencilLibrary?(): unknown;
  /** Maps item IDs to the vault file they were loaded from. */
  stencilLibraryManager?: { itemSource?: unknown };
}

interface ExcalidrawAutomateApi {
  plugin?: ExcalidrawPluginLike;
  /** Returns a separate instance with its own working set. */
  getAPI?(view?: unknown): ExcalidrawAutomateApi;
  destroy?(): void;
  targetView: ExcalidrawViewLike | null;
  style: Record<string, unknown>;
  canvas: { theme?: string; viewBackgroundColor?: string };
  elementsDict?: Record<string, RawExcalidrawElement>;
  /** Image data committed or rendered along with `elementsDict`, by file ID. */
  imagesDict?: Record<string, LibraryImage>;
  setView(view?: unknown, show?: boolean): ExcalidrawViewLike | null;
  clear(): void;
  reset(): void;
  getViewElements(): RawExcalidrawElement[];
  getViewSelectedElements(includeFrameChildren?: boolean): RawExcalidrawElement[];
  copyViewElementsToEAforEditing(elements: RawExcalidrawElement[], copyImages?: boolean): void;
  getElement(id: string): RawExcalidrawElement | undefined;
  getElements(): RawExcalidrawElement[];
  addElementsToView(
    repositionToCursor?: boolean,
    save?: boolean,
    newElementsOnTop?: boolean,
    shouldRestoreElements?: boolean,
  ): Promise<boolean>;
  deleteViewElements(elements: RawExcalidrawElement[]): boolean;
  selectElementsInView(elements: RawExcalidrawElement[] | string[]): void;
  viewZoomToElements(
    selectElements: boolean,
    elements: RawExcalidrawElement[],
    margin?: number,
  ): void;
  addRect(x: number, y: number, w: number, h: number, id?: string): string;
  addEllipse(x: number, y: number, w: number, h: number, id?: string): string;
  addDiamond(x: number, y: number, w: number, h: number, id?: string): string;
  addText(
    x: number,
    y: number,
    text: string,
    formatting?: Record<string, unknown>,
    id?: string,
  ): string;
  addLine(points: [number, number][], id?: string): string;
  addArrow(
    points: [number, number][],
    formatting?: Record<string, unknown>,
    id?: string,
  ): string;
  addFrame(x: number, y: number, w: number, h: number, name?: string, id?: string): string;
  addMermaid(diagram: string, groupElements?: boolean): Promise<string[] | string>;
  moveViewElementToZIndex(elementId: string, newZIndex: number): void;
  createPNG(
    templatePath?: string,
    scale?: number,
    exportSettings?: unknown,
    loader?: unknown,
    theme?: string,
    padding?: number,
  ): Promise<unknown>;
  createSVG(
    templatePath?: string,
    embedFont?: boolean,
    exportSettings?: unknown,
    loader?: unknown,
    theme?: string,
    padding?: number,
    convertMarkdownLinksToObsidianURLs?: boolean,
    includeInternalLinks?: boolean,
  ): Promise<SVGSVGElement>;
  getExportSettings(withBackground: boolean, withTheme: boolean): unknown;
  getEmbeddedFilesLoader(isDark?: boolean): unknown;
  checkAndCreateFolder(folderPath: string): Promise<unknown>;
  getExcalidrawAPI(): ExcalidrawImperativeApi | null;
}

export function mapRawElementToSnapshot(el: RawExcalidrawElement): ElementSnapshot {
  const snap: ElementSnapshot = {
    id: el.id,
    type: el.type,
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
  };

  if (el.angle !== undefined) snap.angle = el.angle;
  if (el.text !== undefined) snap.text = el.text;
  if (el.rawText !== undefined) snap.rawText = el.rawText;
  if (el.fontSize !== undefined) snap.fontSize = el.fontSize;
  if (el.fontFamily !== undefined) snap.fontFamily = el.fontFamily;
  if (el.textAlign !== undefined) snap.textAlign = el.textAlign;
  if (el.verticalAlign !== undefined) snap.verticalAlign = el.verticalAlign;
  if (el.groupIds !== undefined) snap.groupIds = [...el.groupIds];
  if (el.frameId !== undefined) snap.frameId = el.frameId;
  if (el.boundElements !== undefined) {
    snap.boundElements = el.boundElements
      ? el.boundElements.map((ref) => ({ id: ref.id, type: ref.type }))
      : null;
  }
  if (el.containerId !== undefined) snap.containerId = el.containerId;
  if (el.startBinding !== undefined) {
    snap.startBinding = el.startBinding ? { ...el.startBinding } : null;
  }
  if (el.endBinding !== undefined) {
    snap.endBinding = el.endBinding ? { ...el.endBinding } : null;
  }
  if (el.points !== undefined) {
    snap.points = el.points.map(([px, py]) => [px, py]);
  }
  if (el.strokeColor !== undefined) snap.strokeColor = el.strokeColor;
  if (el.backgroundColor !== undefined) snap.backgroundColor = el.backgroundColor;
  if (el.fillStyle !== undefined) snap.fillStyle = el.fillStyle;
  if (el.strokeWidth !== undefined) snap.strokeWidth = el.strokeWidth;
  if (el.strokeStyle !== undefined) snap.strokeStyle = el.strokeStyle;
  if (el.roughness !== undefined) snap.roughness = el.roughness;
  if (el.opacity !== undefined) snap.opacity = el.opacity;
  if (el.roundness !== undefined) {
    snap.roundness = el.roundness ? { ...el.roundness } : null;
  }
  const startHead = el.startArrowHead ?? el.startArrowhead;
  if (startHead !== undefined) snap.startArrowHead = startHead;
  const endHead = el.endArrowHead ?? el.endArrowhead;
  if (endHead !== undefined) snap.endArrowHead = endHead;
  if (el.isDeleted !== undefined) snap.isDeleted = el.isDeleted;
  if (el.customData !== undefined) snap.customData = { ...el.customData };

  return snap;
}

/**
 * Computes the transitive closure of elements connected to `seedIds` via
 * `boundElements`, `containerId`, and frame children (`frameId`).
 */
export function collectBoundElementClosure(
  elements: ElementSnapshot[],
  seedIds: Iterable<string>,
): Set<string> {
  const byId = new Map<string, ElementSnapshot>();
  // Children of each element, in scene order: elements it contains
  // (`containerId`) and, for frames, elements inside it (`frameId`).
  const children = new Map<string, { id: string; viaFrame: boolean }[]>();
  const addChild = (parentId: string, id: string, viaFrame: boolean) => {
    const list = children.get(parentId);
    if (list) list.push({ id, viaFrame });
    else children.set(parentId, [{ id, viaFrame }]);
  };
  for (const el of elements) {
    if (el.isDeleted) continue;
    byId.set(el.id, el);
    if (el.containerId) {
      addChild(el.containerId, el.id, false);
    } else if (el.frameId) {
      addChild(el.frameId, el.id, true);
    }
    if (el.containerId && el.frameId && el.frameId !== el.containerId) {
      addChild(el.frameId, el.id, true);
    }
  }

  const visited = new Set<string>();
  const queue: string[] = [];

  for (const id of seedIds) {
    if (byId.has(id) && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }

  // Index-based dequeue: `shift()` would copy the queue on every step.
  for (let head = 0; head < queue.length; head++) {
    const currentId = queue[head];
    const current = byId.get(currentId);
    if (!current) continue;

    if (current.boundElements) {
      for (const ref of current.boundElements) {
        if (byId.has(ref.id) && !visited.has(ref.id)) {
          visited.add(ref.id);
          queue.push(ref.id);
        }
      }
    }

    const isFrame = current.type === "frame";
    for (const child of children.get(currentId) ?? []) {
      if (visited.has(child.id)) continue;
      if (child.viaFrame && !isFrame) continue;
      visited.add(child.id);
      queue.push(child.id);
    }
  }

  return visited;
}

function getZoomValue(appState: ExcalidrawAppState | undefined): number | undefined {
  if (!appState || appState.zoom === undefined) return undefined;
  return typeof appState.zoom === "number" ? appState.zoom : appState.zoom.value;
}

function sideToFixedPoint(side: AnchorSide | undefined): [number, number] | undefined {
  switch (side) {
    case "left":
      return [0, 0.5];
    case "right":
      return [1, 0.5];
    case "top":
      return [0.5, 0];
    case "bottom":
      return [0.5, 1];
    case "center":
      return [0.5, 0.5];
    default:
      return undefined;
  }
}

function resolveAutoSides(
  fromEl: RawExcalidrawElement,
  toEl: RawExcalidrawElement,
): { startSide: AnchorSide; endSide: AnchorSide } {
  const fromCx = fromEl.x + fromEl.width / 2;
  const fromCy = fromEl.y + fromEl.height / 2;
  const toCx = toEl.x + toEl.width / 2;
  const toCy = toEl.y + toEl.height / 2;
  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { startSide: "right", endSide: "left" }
      : { startSide: "left", endSide: "right" };
  }
  return dy >= 0
    ? { startSide: "bottom", endSide: "top" }
    : { startSide: "top", endSide: "bottom" };
}

function getSidePoint(
  el: RawExcalidrawElement,
  side: AnchorSide,
  pad = 4,
): [number, number] {
  const cx = el.x + el.width / 2;
  const cy = el.y + el.height / 2;
  switch (side) {
    case "left":
      return [el.x - pad, cy];
    case "right":
      return [el.x + el.width + pad, cy];
    case "top":
      return [cx, el.y - pad];
    case "bottom":
      return [cx, el.y + el.height + pad];
    default:
      return [cx, cy];
  }
}

function isTFile(file: TAbstractFile | null): file is TFile {
  return Boolean(file && "extension" in file && !("children" in file));
}

/**
 * Brings old-format elements up to date with Excalidraw's own upgrade, which it
 * exposes globally. Items must already have IDs: the upgrade gives those without
 * one a random ID, so an ID from a search would be gone by the time of an insert.
 */
function upgradeLibraryItems(items: LibraryItem[]): LibraryItem[] {
  const lib = (window as unknown as {
    ExcalidrawLib?: { restoreLibraryItems?(items: unknown[], status: string): unknown };
  }).ExcalidrawLib;
  return lib?.restoreLibraryItems
    ? parseLibrary(lib.restoreLibraryItems(items, "unpublished"))
    : items;
}

function addImageData(ea: ExcalidrawAutomateApi, items: LibraryItem[]): void {
  for (const { images } of items) {
    if (images && ea.imagesDict) Object.assign(ea.imagesDict, images);
  }
}

async function toArrayBuffer(pngResult: unknown): Promise<ArrayBuffer> {
  if (pngResult && typeof (pngResult as Blob).arrayBuffer === "function") {
    return (pngResult as Blob).arrayBuffer();
  }
  if (pngResult instanceof ArrayBuffer) return pngResult;
  if (ArrayBuffer.isView(pngResult)) {
    return pngResult.buffer.slice(
      pngResult.byteOffset,
      pngResult.byteOffset + pngResult.byteLength,
    ) as ArrayBuffer;
  }
  throw new EaAdapterError(
    "EXPORT_FAILED",
    "ExcalidrawAutomate.createPNG did not return a Blob or binary buffer.",
  );
}

// Excalidraw stores light-theme colors and inverts them when rendering in dark
// theme, so the default stroke must not depend on the current theme: a stored
// white stroke renders dark on a dark canvas and white-on-white in light theme.
const DEFAULT_STROKE_COLOR = "#000000";

/** Excalidraw's padding between a container's edge and its bound text. */
const BOUND_TEXT_PADDING = 5;

/**
 * Places bound text along one axis of its container after the container was
 * resized. Text that fills the container (as labels created here do) keeps
 * filling it; narrower text keeps its size, which comes from its font and
 * wrapping, and is aligned inside the padded container. Text larger than the
 * padded container is clamped to it, since it cannot be re-wrapped here.
 */
function placeBoundTextOnAxis(
  containerStart: number,
  containerSize: number,
  prevContainerSize: number,
  textSize: number,
  align: "start" | "center" | "end",
): { start: number; size: number } {
  if (prevContainerSize <= 0 || textSize >= prevContainerSize) {
    return { start: containerStart, size: containerSize };
  }
  const inner = Math.max(1, containerSize - 2 * BOUND_TEXT_PADDING);
  const size = Math.min(textSize, inner);
  const offset =
    align === "start"
      ? BOUND_TEXT_PADDING
      : align === "end"
        ? containerSize - BOUND_TEXT_PADDING - size
        : (containerSize - size) / 2;
  return { start: containerStart + offset, size };
}

function resetEaStyle(ea: ExcalidrawAutomateApi): void {
  Object.assign(ea.style, {
    strokeColor: DEFAULT_STROKE_COLOR,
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
  });
}

function applyStyleToEa(ea: ExcalidrawAutomateApi, style: ElementStyle): void {
  if (style.strokeColor !== undefined) ea.style.strokeColor = style.strokeColor;
  if (style.backgroundColor !== undefined) ea.style.backgroundColor = style.backgroundColor;
  if (style.fillStyle !== undefined) ea.style.fillStyle = style.fillStyle;
  if (style.strokeWidth !== undefined) ea.style.strokeWidth = style.strokeWidth;
  if (style.strokeStyle !== undefined) ea.style.strokeStyle = style.strokeStyle;
  if (style.roughness !== undefined) ea.style.roughness = style.roughness;
  if (style.opacity !== undefined) ea.style.opacity = style.opacity;
  if (style.fontFamily !== undefined) ea.style.fontFamily = style.fontFamily;
  if (style.fontSize !== undefined) ea.style.fontSize = style.fontSize;
  if (style.angle !== undefined) ea.style.angle = style.angle;
}

function mergeSpecStyle(spec: { style?: ElementStyle } & ElementStyle): ElementStyle {
  return {
    ...(spec.style ?? {}),
    ...(spec.strokeColor !== undefined ? { strokeColor: spec.strokeColor } : {}),
    ...(spec.backgroundColor !== undefined ? { backgroundColor: spec.backgroundColor } : {}),
    ...(spec.fillStyle !== undefined ? { fillStyle: spec.fillStyle } : {}),
    ...(spec.strokeWidth !== undefined ? { strokeWidth: spec.strokeWidth } : {}),
    ...(spec.strokeStyle !== undefined ? { strokeStyle: spec.strokeStyle } : {}),
    ...(spec.roughness !== undefined ? { roughness: spec.roughness } : {}),
    ...(spec.opacity !== undefined ? { opacity: spec.opacity } : {}),
    ...(spec.roundness !== undefined ? { roundness: spec.roundness } : {}),
    ...(spec.fontFamily !== undefined ? { fontFamily: spec.fontFamily } : {}),
    ...(spec.fontSize !== undefined ? { fontSize: spec.fontSize } : {}),
    ...(spec.textAlign !== undefined ? { textAlign: spec.textAlign } : {}),
    ...(spec.verticalAlign !== undefined ? { verticalAlign: spec.verticalAlign } : {}),
    ...(spec.startArrowHead !== undefined ? { startArrowHead: spec.startArrowHead } : {}),
    ...(spec.endArrowHead !== undefined ? { endArrowHead: spec.endArrowHead } : {}),
    ...(spec.angle !== undefined ? { angle: spec.angle } : {}),
  };
}

function applyDirectElementFields(
  el: RawExcalidrawElement,
  style: ElementStyle,
  extra: {
    frameId?: string | null;
    groupIds?: string[];
    containerId?: string | null;
    startBinding?: ElementBinding | null;
    endBinding?: ElementBinding | null;
    customData?: Record<string, unknown>;
  },
): void {
  if (style.strokeColor !== undefined) el.strokeColor = style.strokeColor;
  if (style.backgroundColor !== undefined) el.backgroundColor = style.backgroundColor;
  if (style.fillStyle !== undefined) el.fillStyle = style.fillStyle;
  if (style.strokeWidth !== undefined) el.strokeWidth = style.strokeWidth;
  if (style.strokeStyle !== undefined) el.strokeStyle = style.strokeStyle;
  if (style.roughness !== undefined) el.roughness = style.roughness;
  if (style.opacity !== undefined) el.opacity = style.opacity;
  if (style.roundness !== undefined) el.roundness = style.roundness;
  if (style.fontFamily !== undefined) el.fontFamily = style.fontFamily;
  if (style.fontSize !== undefined) el.fontSize = style.fontSize;
  if (style.textAlign !== undefined) el.textAlign = style.textAlign;
  if (style.verticalAlign !== undefined) el.verticalAlign = style.verticalAlign;
  if (style.angle !== undefined) el.angle = style.angle;
  if (style.startArrowHead !== undefined) el.startArrowhead = style.startArrowHead;
  if (style.endArrowHead !== undefined) el.endArrowhead = style.endArrowHead;

  if (extra.frameId !== undefined) el.frameId = extra.frameId;
  if (extra.groupIds !== undefined) el.groupIds = [...extra.groupIds];
  if (extra.containerId !== undefined) el.containerId = extra.containerId;
  if (extra.startBinding !== undefined) el.startBinding = extra.startBinding;
  if (extra.endBinding !== undefined) el.endBinding = extra.endBinding;
  if (extra.customData !== undefined) el.customData = { ...extra.customData };
}

export class ObsidianEaAdapter implements EaAdapter {
  private readonly app: App;
  private readonly getDefaultViewTarget: () => "active" | "first";
  private readonly getEaOverride?: () => ExcalidrawAutomateApi | null;

  constructor(
    app: App,
    getDefaultViewTarget: () => "active" | "first" = () => "active",
    getEa?: () => ExcalidrawAutomateApi | null,
  ) {
    this.app = app;
    this.getDefaultViewTarget = getDefaultViewTarget;
    this.getEaOverride = getEa;
  }

  private getEa(): ExcalidrawAutomateApi | null {
    if (this.getEaOverride) {
      return this.getEaOverride();
    }
    const win = window as unknown as { ExcalidrawAutomate?: ExcalidrawAutomateApi };
    return win.ExcalidrawAutomate ?? null;
  }

  isAvailable(): boolean {
    return this.getEa() !== null;
  }

  getActiveFilePath(): string | null {
    const ea = this.getEa();
    if (!ea) return null;
    try {
      const view = ea.setView(this.getDefaultViewTarget());
      if (view?.file?.path) return view.file.path;
      const leaves = this.app.workspace.getLeavesOfType("excalidraw");
      const firstView = leaves[0]?.view as ExcalidrawViewLike | undefined;
      return firstView?.file?.path ?? null;
    } catch {
      return null;
    }
  }

  private requireEa(): ExcalidrawAutomateApi {
    const ea = this.getEa();
    if (!ea) {
      throw new EaAdapterError(
        "EXCALIDRAW_UNAVAILABLE",
        "Excalidraw plugin is not loaded (window.ExcalidrawAutomate is missing). Enable the Excalidraw community plugin first.",
      );
    }
    return ea;
  }

  private resolveView(filePath?: string): {
    ea: ExcalidrawAutomateApi;
    view: ExcalidrawViewLike;
    filePath: string;
    title: string;
  } {
    const ea = this.requireEa();
    const leaves: WorkspaceLeaf[] = this.app.workspace.getLeavesOfType("excalidraw");
    let view: ExcalidrawViewLike | null = null;

    if (filePath !== undefined) {
      const validation = validateVaultRelativePath(filePath);
      if (!validation.ok) {
        throw new EaAdapterError("INVALID_PATH", validation.error);
      }
      const matchingLeaf = leaves.find((leaf) => {
        const candidate = leaf.view as ExcalidrawViewLike | undefined;
        return candidate?.file?.path === validation.path;
      });
      if (!matchingLeaf) {
        throw new EaAdapterError(
          "VIEW_NOT_FOUND",
          `No open Excalidraw view found for "${validation.path}". Open that drawing in Obsidian first.`,
        );
      }
      view = ea.setView(matchingLeaf.view);
    } else {
      const preferredMode = this.getDefaultViewTarget();
      view = ea.setView(preferredMode);
      if (!view && leaves.length > 0) {
        view = ea.setView(leaves[0].view);
      }
    }

    if (!view) {
      throw new EaAdapterError(
        "NO_ACTIVE_VIEW",
        "No open Excalidraw drawing found. Open an .excalidraw or .excalidraw.md note in Obsidian first.",
      );
    }

    const resolvedPath = view.file?.path ?? "untitled.excalidraw";
    const title = view.file?.basename ?? resolvedPath;
    return { ea, view, filePath: resolvedPath, title };
  }

  private readAllSnapshots(
    ea: ExcalidrawAutomateApi,
    includeDeleted = false,
    ids?: readonly string[],
  ): ElementSnapshot[] {
    const raw = ea.getViewElements() ?? [];
    const idSet = ids ? new Set(ids) : null;
    const filtered = raw.filter(
      (el) => (includeDeleted || !el.isDeleted) && (!idSet || idSet.has(el.id)),
    );
    return filtered.map(mapRawElementToSnapshot);
  }

  /**
   * Copies the active view elements an edit touches into EA's working set:
   * `ids`, plus the elements bound to them and their containers, so bound text
   * and arrow bindings commit along with them. Copying (and later committing)
   * only these keeps a small edit from scaling with the whole scene; EA's
   * `addElementsToView` replaces committed elements in place, so z-order holds.
   */
  private copyAffectedElementsForEditing(
    ea: ExcalidrawAutomateApi,
    ids: Iterable<string>,
  ): void {
    const active = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted);
    const byId = new Map(active.map((el) => [el.id, el]));
    const wanted = new Set<string>();
    for (const id of ids) {
      const el = byId.get(id);
      if (!el) continue;
      wanted.add(id);
      for (const ref of el.boundElements ?? []) wanted.add(ref.id);
      if (el.containerId) wanted.add(el.containerId);
    }
    const toCopy = active.filter((el) => wanted.has(el.id));
    if (toCopy.length > 0) {
      ea.copyViewElementsToEAforEditing(toCopy);
    }
  }

  async getSceneElements(
    filePath?: string,
    includeDeleted = false,
    ids?: readonly string[],
  ): Promise<SceneReadResult> {
    const { ea, view, filePath: resolvedPath, title } = this.resolveView(filePath);
    const api = ea.getExcalidrawAPI?.() ?? view.excalidrawAPI;
    const rawAppState = api?.getAppState?.();
    const elements = this.readAllSnapshots(ea, includeDeleted, ids);

    return {
      filePath: resolvedPath,
      title,
      activeViewType: view.getViewType?.() ?? "excalidraw",
      appState: rawAppState
        ? {
            viewBackgroundColor: rawAppState.viewBackgroundColor,
            gridSize: rawAppState.gridSize,
            theme: rawAppState.theme,
            scrollX: rawAppState.scrollX,
            scrollY: rawAppState.scrollY,
            zoom: getZoomValue(rawAppState),
          }
        : undefined,
      elements,
    };
  }

  async getSelectedElementIds(
    filePath?: string,
  ): Promise<{ filePath: string; selectedIds: string[] }> {
    const { ea, filePath: resolvedPath } = this.resolveView(filePath);
    const selected = ea.getViewSelectedElements?.(true) ?? [];
    return {
      filePath: resolvedPath,
      selectedIds: selected.filter((el) => !el.isDeleted).map((el) => el.id),
    };
  }

  async setView(input: SetViewInput): Promise<SetViewOutput> {
    const { ea, view, filePath } = this.resolveView(input.filePath);
    const api = ea.getExcalidrawAPI?.() ?? view.excalidrawAPI;
    const allRaw = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted);

    let focusedElementIds: string[] | undefined;
    if (input.targetElementIds && input.targetElementIds.length > 0) {
      const targetSet = new Set(input.targetElementIds);
      const targets = allRaw.filter((el) => targetSet.has(el.id));
      if (targets.length === 0) {
        throw new EaAdapterError(
          "NOT_FOUND",
          `None of the targetElementIds exist in "${filePath}".`,
        );
      }
      focusedElementIds = targets.map((el) => el.id);
      const margin = typeof input.padding === "number" ? Math.max(0.01, input.padding / 500) : 0.08;
      if (typeof ea.viewZoomToElements === "function") {
        ea.viewZoomToElements(false, targets, margin);
      } else if (api?.scrollToContent) {
        api.scrollToContent(targets, { fitToViewport: true });
      }
    } else if (input.scrollToContent) {
      if (typeof ea.viewZoomToElements === "function") {
        ea.viewZoomToElements(false, allRaw, 0.08);
      } else if (api?.scrollToContent) {
        api.scrollToContent(allRaw, { fitToViewport: true });
      }
    }

    if (
      api?.updateScene &&
      (input.zoom !== undefined || input.scrollX !== undefined || input.scrollY !== undefined)
    ) {
      const appStatePatch: Record<string, unknown> = {};
      if (input.zoom !== undefined) {
        appStatePatch.zoom = { value: input.zoom };
      }
      if (input.scrollX !== undefined) {
        appStatePatch.scrollX = input.scrollX;
      }
      if (input.scrollY !== undefined) {
        appStatePatch.scrollY = input.scrollY;
      }
      api.updateScene({ appState: appStatePatch });
    }

    const afterState = api?.getAppState?.();
    return {
      filePath,
      scrollX: afterState?.scrollX ?? input.scrollX ?? 0,
      scrollY: afterState?.scrollY ?? input.scrollY ?? 0,
      zoom: getZoomValue(afterState) ?? input.zoom ?? 1,
      ...(focusedElementIds ? { focusedElementIds } : {}),
    };
  }

  private createSingleElementInEa(
    ea: ExcalidrawAutomateApi,
    spec: ElementCreateSpec,
  ): string[] {
    const mergedStyle = mergeSpecStyle(spec);
    applyStyleToEa(ea, mergedStyle);

    const width = spec.width ?? (spec.type === "text" ? undefined : 160);
    const height = spec.height ?? (spec.type === "text" ? undefined : 80);
    const createdIds: string[] = [];

    let primaryId: string;
    switch (spec.type) {
      case "rectangle":
        primaryId = ea.addRect(spec.x, spec.y, width ?? 160, height ?? 80, spec.id);
        break;
      case "ellipse":
        primaryId = ea.addEllipse(spec.x, spec.y, width ?? 160, height ?? 80, spec.id);
        break;
      case "diamond":
        primaryId = ea.addDiamond(spec.x, spec.y, width ?? 160, height ?? 80, spec.id);
        break;
      case "frame": {
        primaryId = ea.addFrame(
          spec.x,
          spec.y,
          width ?? 400,
          height ?? 300,
          spec.label?.text ?? spec.text,
          spec.id,
        );
        if (spec.id && primaryId !== spec.id) {
          const frameEl = ea.getElement(primaryId);
          if (frameEl) {
            frameEl.id = spec.id;
            if (ea.elementsDict && typeof ea.elementsDict === "object") {
              ea.elementsDict[spec.id] = frameEl;
              delete ea.elementsDict[primaryId];
            }
            primaryId = spec.id;
          }
        }
        break;
      }
      case "text": {
        const textValue = spec.text ?? spec.label?.text ?? "";
        const formatting: Record<string, unknown> = {
          textAlign: mergedStyle.textAlign ?? "left",
          textVerticalAlign: mergedStyle.verticalAlign ?? "top",
        };
        if (width !== undefined) formatting.width = width;
        if (height !== undefined) formatting.height = height;
        primaryId = ea.addText(spec.x, spec.y, textValue, formatting, spec.id);
        break;
      }
      case "line": {
        const pts: [number, number][] =
          spec.points && spec.points.length >= 2
            ? spec.points.map(([px, py]) => [spec.x + px, spec.y + py])
            : [
                [spec.x, spec.y],
                [spec.x + (width ?? 100), spec.y + (height ?? 0)],
              ];
        primaryId = ea.addLine(pts, spec.id);
        break;
      }
      case "arrow": {
        const pts: [number, number][] =
          spec.points && spec.points.length >= 2
            ? spec.points.map(([px, py]) => [spec.x + px, spec.y + py])
            : [
                [spec.x, spec.y],
                [spec.x + (width ?? 120), spec.y + (height ?? 0)],
              ];
        const fmt: Record<string, unknown> = {
          startArrowHead: mergedStyle.startArrowHead ?? null,
          endArrowHead: mergedStyle.endArrowHead ?? "arrow",
        };
        if (spec.startBinding?.elementId) fmt.startObjectId = spec.startBinding.elementId;
        if (spec.endBinding?.elementId) fmt.endObjectId = spec.endBinding.elementId;
        primaryId = ea.addArrow(pts, fmt, spec.id);
        break;
      }
      default:
        throw new EaAdapterError(
          "UNSUPPORTED_ELEMENT_TYPE",
          `Element type "${spec.type}" cannot be created via ExcalidrawAutomate.`,
        );
    }

    const primaryEl =
      ea.getElement(primaryId) ?? ea.getElements?.().find((el) => el.id === primaryId);
    if (primaryEl) {
      applyDirectElementFields(primaryEl, mergedStyle, {
        frameId: spec.frameId,
        groupIds: spec.groupIds,
        containerId: spec.containerId,
        startBinding: spec.startBinding,
        endBinding: spec.endBinding,
        customData: spec.customData,
      });
    }
    createdIds.push(primaryId);

    const containerLabelText =
      spec.type === "rectangle" || spec.type === "ellipse" || spec.type === "diamond"
        ? (spec.label?.text ?? spec.text)
        : undefined;

    if (containerLabelText !== undefined && containerLabelText.length > 0 && primaryEl) {
      const labelFontSize = spec.label?.fontSize ?? mergedStyle.fontSize ?? 20;
      const labelFontFamily = spec.label?.fontFamily ?? mergedStyle.fontFamily;
      const labelStroke = spec.label?.strokeColor ?? mergedStyle.strokeColor;
      const labelAlign = spec.label?.textAlign ?? "center";
      const labelVAlign = spec.label?.verticalAlign ?? "middle";

      ea.style.fontSize = labelFontSize;
      if (labelFontFamily !== undefined) ea.style.fontFamily = labelFontFamily;
      if (labelStroke !== undefined) ea.style.strokeColor = labelStroke;

      const textId = ea.addText(spec.x, spec.y, containerLabelText, {
        textAlign: labelAlign,
        textVerticalAlign: labelVAlign,
        width: primaryEl.width,
        height: primaryEl.height,
      });
      const textEl = ea.getElement(textId);
      if (textEl) {
        textEl.containerId = primaryId;
        textEl.textAlign = labelAlign;
        textEl.verticalAlign = labelVAlign;
        if (spec.frameId !== undefined) textEl.frameId = spec.frameId;
      }
      primaryEl.boundElements = [
        ...(primaryEl.boundElements ?? []),
        { id: textId, type: "text" },
      ];
      createdIds.push(textId);
    }

    return createdIds;
  }

  async createElements(input: CreateElementsInput): Promise<{
    filePath: string;
    createdIds: string[];
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    ea.reset();

    const createdIds: string[] = [];
    try {
      for (const spec of input.elements) {
        resetEaStyle(ea);
        const ids = this.createSingleElementInEa(ea, spec);
        createdIds.push(...ids);
      }

      const committed = await ea.addElementsToView(false, true, true);
      if (!committed) {
        throw new EaAdapterError("COMMIT_FAILED", "Failed to add elements to Excalidraw view.");
      }

      if (input.selectCreated && createdIds.length > 0) {
        ea.selectElementsInView(createdIds);
      }
      if (input.scrollToCreated && createdIds.length > 0) {
        const rawCreated = (ea.getViewElements() ?? []).filter((el) =>
          createdIds.includes(el.id),
        );
        if (rawCreated.length > 0) {
          ea.viewZoomToElements(Boolean(input.selectCreated), rawCreated, 0.08);
        }
      }

      const allElements = this.readAllSnapshots(ea, false);
      const createdSet = new Set(createdIds);
      const createdElements = allElements.filter((el) => createdSet.has(el.id));
      return { filePath, createdIds, createdElements, allElements };
    } finally {
      ea.clear();
    }
  }

  async updateElements(input: UpdateElementsInput): Promise<{
    filePath: string;
    updatedIds: string[];
    notFoundIds: string[];
    updatedElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    ea.clear();
    resetEaStyle(ea);

    try {
      this.copyAffectedElementsForEditing(
        ea,
        input.updates.map((patch) => patch.id),
      );

      const updatedIds: string[] = [];
      const notFoundIds: string[] = [];

      for (const patch of input.updates) {
        const el = ea.getElement(patch.id);
        if (!el) {
          notFoundIds.push(patch.id);
          continue;
        }

        const prevX = el.x;
        const prevY = el.y;
        const prevW = el.width;
        const prevH = el.height;

        if (patch.x !== undefined) el.x = patch.x;
        if (patch.y !== undefined) el.y = patch.y;
        if (patch.width !== undefined) el.width = patch.width;
        if (patch.height !== undefined) el.height = patch.height;
        if (patch.points !== undefined) {
          el.points = patch.points.map(([px, py]) => [px, py]);
        }
        if (patch.isDeleted !== undefined) el.isDeleted = patch.isDeleted;

        const mergedStyle = mergeSpecStyle(patch);
        applyDirectElementFields(el, mergedStyle, {
          frameId: patch.frameId,
          groupIds: patch.groupIds,
          containerId: patch.containerId,
          startBinding: patch.startBinding,
          endBinding: patch.endBinding,
          customData: patch.customData,
        });

        // Keep bound text positioned and sized with its container shape
        const dx = el.x - prevX;
        const dy = el.y - prevY;
        const dw = el.width - prevW;
        const dh = el.height - prevH;
        if ((dx !== 0 || dy !== 0 || dw !== 0 || dh !== 0) && el.boundElements) {
          for (const ref of el.boundElements) {
            if (ref.type === "text") {
              const boundText = ea.getElement(ref.id);
              if (boundText) {
                const textAlign = mergedStyle.textAlign ?? boundText.textAlign;
                const verticalAlign = mergedStyle.verticalAlign ?? boundText.verticalAlign;
                if (dw !== 0) {
                  const placed = placeBoundTextOnAxis(
                    el.x,
                    el.width,
                    prevW,
                    boundText.width,
                    textAlign === "left" ? "start" : textAlign === "right" ? "end" : "center",
                  );
                  boundText.x = placed.start;
                  boundText.width = placed.size;
                } else if (dx !== 0) {
                  boundText.x += dx;
                }

                if (dh !== 0) {
                  const placed = placeBoundTextOnAxis(
                    el.y,
                    el.height,
                    prevH,
                    boundText.height,
                    verticalAlign === "top" ? "start" : verticalAlign === "bottom" ? "end" : "center",
                  );
                  boundText.y = placed.start;
                  boundText.height = placed.size;
                } else if (dy !== 0) {
                  boundText.y += dy;
                }
              }
            }
          }
        }

        if (el.type === "text") {
          if (patch.text !== undefined) {
            el.text = patch.text;
            el.rawText = patch.text;
            el.originalText = patch.text;
          }
        } else {
          const textRef = el.boundElements?.find((ref) => ref.type === "text");
          const boundText = textRef ? ea.getElement(textRef.id) : undefined;
          if (boundText) {
            if (patch.text !== undefined) {
              boundText.text = patch.text;
              boundText.rawText = patch.text;
              boundText.originalText = patch.text;
            }
            if (mergedStyle.fontSize !== undefined) boundText.fontSize = mergedStyle.fontSize;
            if (mergedStyle.fontFamily !== undefined) boundText.fontFamily = mergedStyle.fontFamily;
            if (mergedStyle.textAlign !== undefined) boundText.textAlign = mergedStyle.textAlign;
            if (mergedStyle.verticalAlign !== undefined) {
              boundText.verticalAlign = mergedStyle.verticalAlign;
            }
            if (mergedStyle.strokeColor !== undefined) {
              boundText.strokeColor = mergedStyle.strokeColor;
            }
          } else if (patch.text !== undefined) {
            resetEaStyle(ea);
            ea.style.fontSize = mergedStyle.fontSize ?? 20;
            if (mergedStyle.fontFamily !== undefined) {
              ea.style.fontFamily = mergedStyle.fontFamily;
            }
            if (mergedStyle.strokeColor !== undefined) {
              ea.style.strokeColor = mergedStyle.strokeColor;
            }
            const newTextId = ea.addText(el.x, el.y, patch.text, {
              textAlign: mergedStyle.textAlign ?? "center",
              textVerticalAlign: mergedStyle.verticalAlign ?? "middle",
              width: el.width,
              height: el.height,
            });
            const newTextEl = ea.getElement(newTextId);
            if (newTextEl) {
              newTextEl.containerId = el.id;
              newTextEl.textAlign = mergedStyle.textAlign ?? "center";
              newTextEl.verticalAlign = mergedStyle.verticalAlign ?? "middle";
            }
            el.boundElements = [...(el.boundElements ?? []), { id: newTextId, type: "text" }];
          }
        }

        updatedIds.push(patch.id);
      }

      if (updatedIds.length > 0) {
        await ea.addElementsToView(false, true, false);
      }

      const allElements = this.readAllSnapshots(ea, false);
      const updatedSet = new Set(updatedIds);
      const updatedElements = allElements.filter((el) => updatedSet.has(el.id));
      return { filePath, updatedIds, notFoundIds, updatedElements, allElements };
    } finally {
      ea.clear();
    }
  }

  async deleteElements(input: DeleteElementsInput): Promise<{
    filePath: string;
    deletedIds: string[];
    notFoundIds: string[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    const rawElements = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted);
    const byId = new Map(rawElements.map((el) => [el.id, el]));

    const notFoundIds: string[] = [];
    const seedIds: string[] = [];
    for (const id of input.ids) {
      if (byId.has(id)) {
        seedIds.push(id);
      } else {
        notFoundIds.push(id);
      }
    }

    let deleteSet: Set<string>;
    if (input.deleteBoundElements) {
      const snapshots = rawElements.map(mapRawElementToSnapshot);
      deleteSet = collectBoundElementClosure(snapshots, seedIds);
    } else {
      deleteSet = new Set(seedIds);
    }

    const toDelete = rawElements.filter((el) => deleteSet.has(el.id));
    if (toDelete.length > 0) {
      ea.deleteViewElements(toDelete);
    }

    const allElements = this.readAllSnapshots(ea, false);
    return {
      filePath,
      deletedIds: toDelete.map((el) => el.id),
      notFoundIds,
      allElements,
    };
  }

  async connectElements(input: ConnectElementsInput): Promise<{
    filePath: string;
    arrowId: string;
    labelId?: string;
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    ea.reset();
    resetEaStyle(ea);

    try {
      this.copyAffectedElementsForEditing(ea, [input.fromId, input.toId]);

      const fromEl = ea.getElement(input.fromId);
      const toEl = ea.getElement(input.toId);
      if (!fromEl) {
        throw new EaAdapterError("NOT_FOUND", `Source element "${input.fromId}" not found.`);
      }
      if (!toEl) {
        throw new EaAdapterError("NOT_FOUND", `Target element "${input.toId}" not found.`);
      }

      const autoSides = resolveAutoSides(fromEl, toEl);
      const startSide =
        input.startAnchor && input.startAnchor !== "auto"
          ? input.startAnchor
          : autoSides.startSide;
      const endSide =
        input.endAnchor && input.endAnchor !== "auto" ? input.endAnchor : autoSides.endSide;

      const startPoint = getSidePoint(fromEl, startSide);
      const endPoint = getSidePoint(toEl, endSide);

      if (input.style) {
        applyStyleToEa(ea, input.style);
      }

      const fmt: Record<string, unknown> = {
        startObjectId: input.fromId,
        endObjectId: input.toId,
        startArrowHead: input.style?.startArrowHead ?? null,
        endArrowHead: input.style?.endArrowHead ?? "arrow",
        elbowed: input.lineType === "elbow",
      };
      const startFixed = sideToFixedPoint(startSide);
      const endFixed = sideToFixedPoint(endSide);
      if (startFixed) fmt.startFixedPoint = startFixed;
      if (endFixed) fmt.endFixedPoint = endFixed;

      const arrowId = ea.addArrow([startPoint, endPoint], fmt);
      const arrowEl = ea.getElement(arrowId);
      if (arrowEl) {
        if (input.lineType === "curved") {
          arrowEl.roundness = { type: 2 };
        } else if (input.lineType === "straight") {
          arrowEl.roundness = null;
        }
        if (input.style) {
          applyDirectElementFields(arrowEl, input.style, {});
        }
      }

      let labelId: string | undefined;
      if (input.label && input.label.trim().length > 0 && arrowEl) {
        const midX = (startPoint[0] + endPoint[0]) / 2;
        const midY = (startPoint[1] + endPoint[1]) / 2;
        ea.style.fontSize = input.style?.fontSize ?? 16;
        labelId = ea.addText(midX, midY, input.label, {
          textAlign: "center",
          textVerticalAlign: "middle",
        });
        const labelEl = ea.getElement(labelId);
        if (labelEl) {
          labelEl.x = midX - labelEl.width / 2;
          labelEl.y = midY - labelEl.height / 2;
          labelEl.containerId = arrowId;
          labelEl.textAlign = "center";
          labelEl.verticalAlign = "middle";
        }
        arrowEl.boundElements = [
          ...(arrowEl.boundElements ?? []),
          { id: labelId, type: "text" },
        ];
      }

      await ea.addElementsToView(false, true, true);

      const allElements = this.readAllSnapshots(ea, false);
      const createdIds = new Set(labelId ? [arrowId, labelId] : [arrowId]);
      const createdElements = allElements.filter((el) => createdIds.has(el.id));
      return {
        filePath,
        arrowId,
        ...(labelId ? { labelId } : {}),
        createdElements,
        allElements,
      };
    } finally {
      ea.clear();
    }
  }

  async addMermaid(input: AddMermaidInput): Promise<{
    filePath: string;
    createdIds: string[];
    createdElements: ElementSnapshot[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    ea.reset();

    try {
      if (input.fontSize !== undefined) {
        ea.style.fontSize = input.fontSize;
      }
      const result = await ea.addMermaid(input.mermaid, true);
      if (typeof result === "string") {
        throw new EaAdapterError("MERMAID_ERROR", `Mermaid conversion failed: ${result}`);
      }
      const createdIds = Array.isArray(result) ? result : [];
      const offsetX = input.offsetX ?? 0;
      const offsetY = input.offsetY ?? 0;

      if (offsetX !== 0 || offsetY !== 0 || input.fontSize !== undefined) {
        for (const id of createdIds) {
          const el = ea.getElement(id);
          if (!el) continue;
          el.x += offsetX;
          el.y += offsetY;
          if (input.fontSize !== undefined && el.type === "text") {
            el.fontSize = input.fontSize;
          }
        }
      }

      await ea.addElementsToView(false, true, true);
      const allElements = this.readAllSnapshots(ea, false);
      const createdSet = new Set(createdIds);
      const createdElements = allElements.filter((el) => createdSet.has(el.id));
      return { filePath, createdIds, createdElements, allElements };
    } finally {
      ea.clear();
    }
  }

  async readLibrary(): Promise<{ items: LibraryItem[]; notice?: string }> {
    const plugin = this.requireEa().plugin;
    const settings = plugin?.settings;

    // Until the user decides where Excalidraw should keep libraries, asking it
    // for them opens a modal and waits. Read the old storage directly instead.
    const status = settings?.libraryMigrationStatus;
    const wouldPrompt =
      status === "pending" ||
      (status === "later" && Date.now() >= (settings?.libraryMigrationSnoozeUntil ?? 0));
    if (wouldPrompt) {
      const raw = plugin?.getLegacyStencilLibrary?.() ?? settings?.library2;
      return {
        items: upgradeLibraryItems(parseLibrary(raw)).map((item) => resolveImages(item, undefined)),
        notice:
          "Excalidraw is waiting for the user to choose where to store their library, so only items from its old storage are listed.",
      };
    }

    if (typeof plugin?.getStencilLibrary !== "function") {
      throw new EaAdapterError(
        "LIBRARY_UNAVAILABLE",
        "This version of the Excalidraw plugin does not expose its library. Update the Excalidraw community plugin.",
      );
    }
    if (settings?.libraryStorageMode !== "vault") {
      const raw = plugin.getLegacyStencilLibrary?.() ?? (await plugin.getStencilLibrary());
      return {
        items: upgradeLibraryItems(parseLibrary(raw)).map((item) => resolveImages(item, undefined)),
      };
    }
    const raw = await plugin.getStencilLibrary();
    const sources = plugin.stencilLibraryManager?.itemSource;
    const pathOf = (id: string): string | undefined => {
      const path: unknown = sources instanceof Map ? sources.get(id) : undefined;
      return typeof path === "string" ? path : undefined;
    };
    const items = parseLibrary(raw, (id) =>
      pathOf(id)?.replace(/^.*\//, "").replace(/\.excalidrawlib$/i, ""),
    );

    const filesByPath = new Map<string, unknown>();
    for (const path of new Set(items.filter(hasImages).map((item) => pathOf(item.id)))) {
      if (path) filesByPath.set(path, await this.readLibraryImageData(path));
    }
    return {
      items: items.map((item) => resolveImages(item, filesByPath.get(pathOf(item.id) ?? ""))),
    };
  }

  /** Excalidraw drops a library file's `files` map when loading it, so read it here. */
  private async readLibraryImageData(path: string): Promise<unknown> {
    // Not getFileByPath: Obsidian only has it from 1.5.7 on.
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!isTFile(file)) return undefined;
    try {
      return (JSON.parse(await this.app.vault.cachedRead(file)) as { files?: unknown }).files;
    } catch {
      return undefined;
    }
  }

  async renderLibraryPreview(items: LibraryItem[]): Promise<{ mimeType: string; data: string }> {
    const shared = this.requireEa();
    // Rendering is slow; a separate instance keeps it out of concurrent edits.
    const own = shared.getAPI?.();
    const ea = own ?? shared;
    try {
      ea.reset();
      resetEaStyle(ea);
      ea.canvas.viewBackgroundColor = "#ffffff";
      layoutContactSheet(items).forEach(({ label, elements }, index) => {
        ea.addText(label.x, label.y, String(index + 1));
        ea.copyViewElementsToEAforEditing(elements as RawExcalidrawElement[]);
      });
      addImageData(ea, items);
      const png = await ea.createPNG(
        undefined,
        1,
        ea.getExportSettings(true, true),
        ea.getEmbeddedFilesLoader(false),
        "light",
        16,
      );
      const data = Buffer.from(await toArrayBuffer(png)).toString("base64");
      return { mimeType: "image/png", data };
    } finally {
      if (own?.destroy) own.destroy();
      else ea.clear();
    }
  }

  async insertLibraryItems(input: LibraryInsertRequest): Promise<{
    filePath: string;
    inserted: InsertedLibraryItem[];
    allElements: ElementSnapshot[];
  }> {
    const { ea, filePath } = this.resolveView(input.filePath);
    ea.reset();

    try {
      const taken = new Set((ea.getViewElements() ?? []).map((el) => el.id));
      const added: LibraryElement[] = [];
      const inserted = input.placements.map(({ item, placement }): InsertedLibraryItem => {
        const itemWidth = getItemWidth(item);
        const copy = copyLibraryItem(
          item,
          {
            x: placement.x,
            y: placement.y,
            ...(placement.width !== undefined && itemWidth > 0
              ? { scale: placement.width / itemWidth }
              : {}),
          },
          { addAnchor: input.addAnchors, isIdTaken: (id) => taken.has(id) },
        );
        for (const el of copy.elements) taken.add(el.id);
        added.push(...copy.elements);
        return {
          itemId: item.id,
          name: item.name,
          groupId: copy.groupId,
          anchorId: copy.anchorId,
          elementIds: copy.elements.map((el) => el.id),
          bounds: copy.bounds,
          ...(item.missingImages ? { missingImages: item.missingImages } : {}),
        };
      });

      ea.copyViewElementsToEAforEditing(added as RawExcalidrawElement[]);
      addImageData(ea, input.placements.map(({ item }) => item));
      const committed = await ea.addElementsToView(false, true, true);
      if (!committed) {
        throw new EaAdapterError("COMMIT_FAILED", "Failed to add library items to Excalidraw view.");
      }

      const addedIds = new Set(added.map((el) => el.id));
      if (input.selectCreated) ea.selectElementsInView([...addedIds]);
      if (input.scrollToCreated) {
        const rawAdded = (ea.getViewElements() ?? []).filter((el) => addedIds.has(el.id));
        if (rawAdded.length > 0) {
          ea.viewZoomToElements(Boolean(input.selectCreated), rawAdded, 0.08);
        }
      }
      return { filePath, inserted, allElements: this.readAllSnapshots(ea, false) };
    } finally {
      ea.clear();
    }
  }

  async applyElementPositions(
    filePath: string | undefined,
    patches: ElementPositionPatch[],
  ): Promise<{
    filePath: string;
    updatedElements: ElementSnapshot[];
  }> {
    const { ea, filePath: resolvedPath } = this.resolveView(filePath);
    ea.clear();

    try {
      this.copyAffectedElementsForEditing(
        ea,
        patches.map((patch) => patch.id),
      );

      const updatedIds = new Set<string>();
      for (const patch of patches) {
        const el = ea.getElement(patch.id);
        if (!el) continue;
        el.x = patch.x;
        el.y = patch.y;
        updatedIds.add(patch.id);
      }

      if (updatedIds.size > 0) {
        await ea.addElementsToView(false, true, false);
      }

      const updatedElements = this.readAllSnapshots(ea, false, [...updatedIds]);
      return { filePath: resolvedPath, updatedElements };
    } finally {
      ea.clear();
    }
  }

  async restackElements(
    filePath: string | undefined,
    ids: string[],
    direction: RestackDirection,
  ): Promise<{
    filePath: string;
    restackedIds: string[];
    order: string[];
  }> {
    const { ea, view, filePath: resolvedPath } = this.resolveView(filePath);
    const raw = ea.getViewElements() ?? [];
    const active = raw.filter((el) => !el.isDeleted);
    const currentOrder = active.map((el) => el.id);
    const { restackedIds, orderedIds, changed } = computeRestackOrder(
      currentOrder,
      ids,
      direction,
    );
    if (!changed) {
      return { filePath: resolvedPath, restackedIds, order: currentOrder };
    }

    // One scene update with the reordered array. Calling moveViewElementToZIndex
    // per element costs a full scene update and re-render each time.
    const byId = new Map(active.map((el) => [el.id, el]));
    const reordered = orderedIds.map((id) => byId.get(id) as RawExcalidrawElement);
    const elements = [...reordered, ...raw.filter((el) => el.isDeleted)];
    const targetView = ea.targetView ?? view;
    const api = ea.getExcalidrawAPI?.() ?? view.excalidrawAPI;
    if (targetView.updateScene) {
      // Same call moveViewElementToZIndex makes, so undo and saving behave alike.
      targetView.updateScene({ elements, captureUpdate: "IMMEDIATELY" });
    } else if (api?.updateScene) {
      api.updateScene({ elements, captureUpdate: "IMMEDIATELY" });
    } else {
      throw new EaAdapterError(
        "EXCALIDRAW_UNAVAILABLE",
        "The Excalidraw view cannot update its scene, so elements cannot be restacked.",
      );
    }

    const order = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted).map((el) => el.id);
    return { filePath: resolvedPath, restackedIds, order };
  }

  async clearScene(filePath?: string): Promise<{
    filePath: string;
    clearedCount: number;
  }> {
    const { ea, filePath: resolvedPath } = this.resolveView(filePath);
    const active = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted);
    if (active.length > 0) {
      ea.deleteViewElements(active);
    }
    return { filePath: resolvedPath, clearedCount: active.length };
  }

  async exportImage(input: ExtendedExportImageInput): Promise<ExportImageOutput> {
    const savePath = input.outputPath ?? input.saveToVaultPath;
    if (savePath !== undefined) {
      const pathCheck = validateVaultRelativePath(savePath);
      if (!pathCheck.ok) {
        throw new EaAdapterError("INVALID_PATH", pathCheck.error);
      }
    }

    const { ea, filePath } = this.resolveView(input.filePath);
    ea.clear();

    try {
      const rawAll = (ea.getViewElements() ?? []).filter((el) => !el.isDeleted);
      let rawTargets = rawAll;

      if (input.ids && input.ids.length > 0) {
        const includeBound = input.includeBoundElements ?? true;
        if (includeBound) {
          const snapshots = rawAll.map(mapRawElementToSnapshot);
          const closure = collectBoundElementClosure(snapshots, input.ids);
          rawTargets = rawAll.filter((el) => closure.has(el.id));
        } else {
          const idSet = new Set(input.ids);
          rawTargets = rawAll.filter((el) => idSet.has(el.id));
        }
      }

      if (rawTargets.length > 0) {
        ea.copyViewElementsToEAforEditing(rawTargets, true);
      }

      const withBackground = input.background ?? true;
      const withTheme = input.darkMode !== undefined;
      const theme = input.darkMode === true ? "dark" : input.darkMode === false ? "light" : undefined;
      const exportSettings = ea.getExportSettings(withBackground, withTheme);
      const loader = ea.getEmbeddedFilesLoader(input.darkMode);
      const padding = input.padding ?? 10;
      const scale = input.scale ?? 1;

      if (input.format === "png") {
        const pngResult = await ea.createPNG(
          undefined,
          scale,
          exportSettings,
          loader,
          theme,
          padding,
        );

        const arrayBuf = await toArrayBuffer(pngResult);
        const base64 = Buffer.from(arrayBuf).toString("base64");
        if (savePath !== undefined) {
          await this.writeVaultBinary(ea, savePath, arrayBuf);
        }

        return {
          filePath,
          format: "png",
          mimeType: "image/png",
          data: base64,
          encoding: "base64",
          ...(savePath !== undefined ? { savedToPath: savePath } : {}),
        };
      }

      const svgEl = await ea.createSVG(
        undefined,
        true,
        exportSettings,
        loader,
        theme,
        padding,
      );
      if (!svgEl) {
        throw new EaAdapterError(
          "EXPORT_FAILED",
          "ExcalidrawAutomate.createSVG returned no SVG element.",
        );
      }

      const svgText =
        typeof svgEl.outerHTML === "string" && svgEl.outerHTML.length > 0
          ? svgEl.outerHTML
          : new XMLSerializer().serializeToString(svgEl);

      const widthAttr = Number.parseFloat(svgEl.getAttribute?.("width") ?? "");
      const heightAttr = Number.parseFloat(svgEl.getAttribute?.("height") ?? "");

      if (savePath !== undefined) {
        await this.writeVaultText(ea, savePath, svgText);
      }

      return {
        filePath,
        format: "svg",
        mimeType: "image/svg+xml",
        data: svgText,
        encoding: "utf8",
        ...(Number.isFinite(widthAttr) ? { width: widthAttr } : {}),
        ...(Number.isFinite(heightAttr) ? { height: heightAttr } : {}),
        ...(savePath !== undefined ? { savedToPath: savePath } : {}),
      };
    } finally {
      ea.clear();
    }
  }

  private async ensureParentFolder(ea: ExcalidrawAutomateApi, vaultPath: string): Promise<void> {
    const slashIdx = vaultPath.lastIndexOf("/");
    if (slashIdx > 0) {
      const folderPath = vaultPath.slice(0, slashIdx);
      await ea.checkAndCreateFolder(folderPath);
    }
  }

  private async writeVaultBinary(
    ea: ExcalidrawAutomateApi,
    vaultPath: string,
    data: ArrayBuffer,
  ): Promise<void> {
    await this.ensureParentFolder(ea, vaultPath);
    const existing = this.app.vault.getAbstractFileByPath(vaultPath);
    if (existing) {
      if (!isTFile(existing)) {
        throw new EaAdapterError("INVALID_PATH", `Path "${vaultPath}" exists and is a folder.`);
      }
      await this.app.vault.modifyBinary(existing, data);
      return;
    }
    await this.app.vault.createBinary(vaultPath, data);
  }

  private async writeVaultText(
    ea: ExcalidrawAutomateApi,
    vaultPath: string,
    data: string,
  ): Promise<void> {
    await this.ensureParentFolder(ea, vaultPath);
    const existing = this.app.vault.getAbstractFileByPath(vaultPath);
    if (existing) {
      if (!isTFile(existing)) {
        throw new EaAdapterError("INVALID_PATH", `Path "${vaultPath}" exists and is a folder.`);
      }
      await this.app.vault.modify(existing, data);
      return;
    }
    await this.app.vault.create(vaultPath, data);
  }
}
