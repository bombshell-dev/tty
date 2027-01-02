import { type Asset, type Op, pack } from "./ops.ts";
import {
  type AssetEncoding,
  type BoundingBox,
  createTermNative,
  ownsAsset,
  POINTER_ABSENT,
  POINTER_DOWN,
  POINTER_UP,
} from "./term-native.ts";
import type { InputEvent, KittyKeyboardFlag, PixelSize } from "./input.ts";
import type { Capabilities, Rgb, TerminalInfo } from "./terminfo.ts";

export type { BoundingBox };

export interface TermOptions {
  height: number;
  width: number;
  /**
   * Terminal info from detectTerminal(). Seeds term.capabilities from
   * terminfo.capabilities. When omitted, the renderer uses the 256-color
   * baseline.
   */
  terminfo?: TerminalInfo;
  /**
   * Most bytes of assets the Term stores at once (graphics-spec §5.1).
   * Defaults to 32 MiB.
   */
  assetBytes?: number;
}

const DEFAULT_ASSET_BYTES = 32 * 1024 * 1024;

/** Pixels for `Term.addAsset()` (graphics-spec §5). */
export interface Bitmap {
  width: number;
  height: number;
  /** Straight-alpha RGBA, 8 bits per channel, rows from top to bottom. */
  pixels: Uint8Array;
  /** Set when `pixels` holds those rows as a zlib stream, or a whole PNG file. */
  encoding?: Exclude<AssetEncoding, "rgba">;
}

/**
 * The renderer's merged view of capabilities: the static Capabilities fields
 * plus all CapabilityEvent values folded in by update() calls.
 */
export interface RuntimeCapabilities extends Capabilities {
  readonly syncOutput: boolean;
  readonly kittyKeyboard: boolean;
  readonly kittyKeyboardFlags: readonly KittyKeyboardFlag[];
  readonly kittyGraphics: boolean;
  /** One cell's size in pixels; absent until the terminal reports it. */
  readonly cellSize?: PixelSize;
  readonly theme: {
    readonly foreground?: Rgb;
    readonly background?: Rgb;
    readonly cursor?: Rgb;
    readonly scheme?: "dark" | "light";
    /** The 16 ANSI palette entries; `undefined` until the terminal reports one. */
    readonly palette: readonly (Rgb | undefined)[];
  };
}

/**
 * Fold one InputEvent into the current RuntimeCapabilities and return the next
 * snapshot. Pure: performs no IO, no WASM calls.
 */
function applyUpdate(
  current: RuntimeCapabilities,
  event: InputEvent,
  grid: { width: number; height: number },
): RuntimeCapabilities {
  if (event.type !== "capability") {
    return current;
  }
  let next: RuntimeCapabilities;
  switch (event.key) {
    case "foreground-color":
      next = {
        ...current,
        theme: { ...current.theme, foreground: event.value },
      };
      break;
    case "background-color":
      next = {
        ...current,
        theme: { ...current.theme, background: event.value },
      };
      break;
    case "cursor-color":
      next = { ...current, theme: { ...current.theme, cursor: event.value } };
      break;
    case "palette-color": {
      let { index, color } = event.value;
      let palette = current.theme.palette.map((entry, i) =>
        i === index ? Object.freeze({ ...color }) : entry
      );
      next = {
        ...current,
        theme: { ...current.theme, palette: Object.freeze(palette) },
      };
      break;
    }
    case "colordepth": {
      let trueColor = event.value === "truecolor";
      next = { ...current, trueColor };
      break;
    }
    case "color-scheme":
      next = { ...current, theme: { ...current.theme, scheme: event.value } };
      break;
    case "sync-output":
      next = { ...current, syncOutput: event.value };
      break;
    case "kitty-keyboard":
      next = { ...current, kittyKeyboard: event.value };
      break;
    case "kitty-keyboard-flags":
      next = {
        ...current,
        kittyKeyboardFlags: Object.freeze([...event.value]),
      };
      break;
    case "kitty-graphics":
      next = { ...current, kittyGraphics: event.value };
      break;
    case "pointer-shape":
      next = { ...current, pointerShape: event.value };
      break;
    case "cell-size":
      next = { ...current, cellSize: Object.freeze({ ...event.value }) };
      break;
    case "text-area-size": {
      let width = Math.floor(event.value.width / grid.width);
      let height = Math.floor(event.value.height / grid.height);
      next = width > 0 && height > 0
        ? { ...current, cellSize: Object.freeze({ width, height }) }
        : current;
      break;
    }
    default:
      next = current;
  }
  return Object.freeze(next);
}

function runtimeFromStatic(caps: Capabilities): RuntimeCapabilities {
  return Object.freeze<RuntimeCapabilities>({
    ...caps,
    kittyKeyboard: false,
    kittyKeyboardFlags: Object.freeze([]),
    kittyGraphics: false,
    theme: Object.freeze({
      palette: Object.freeze(Array<undefined>(16).fill(undefined)),
    }),
  });
}

export interface RenderOptions {
  mode?: "line";
  row?: number;
  pointer?: {
    x: number;
    y: number;
    down: boolean;
  };
  deltaTime?: number;
  /** Window title (renderer-spec §7.12). Absent or empty shows the terminal's own. */
  title?: string;
}

export type PointerEvent =
  | { type: "pointerenter"; id: string }
  | { type: "pointerleave"; id: string }
  | { type: "pointerclick"; id: string };

export interface ElementInfo {
  bounds: BoundingBox;
  /** Substitute for this element and its descendants in the next render. */
  replay: Op;
  /** A scrolled clip's applied offset for the frame (§7.5.1). */
  offset?: { x: number; y: number };
}

const ERROR_TYPES = [
  "TEXT_MEASUREMENT_FUNCTION_NOT_PROVIDED",
  "ARENA_CAPACITY_EXCEEDED",
  "ELEMENTS_CAPACITY_EXCEEDED",
  "TEXT_MEASUREMENT_CAPACITY_EXCEEDED",
  "DUPLICATE_ID",
  "FLOATING_CONTAINER_PARENT_NOT_FOUND",
  "PERCENTAGE_OVER_1",
  "INTERNAL_ERROR",
  "UNBALANCED_OPEN_CLOSE",
  "CLIP_DEPTH_EXCEEDED",
  "COMBINING_MARKS_EXCEEDED",
  "TITLE_TOO_LONG",
  "INVALID_HREF",
  "GRAPHICS_CAPACITY",
  "GRAPHICS_ASSET",
  "OPACITY_CAPACITY_EXCEEDED",
] as const;

export interface ClayError {
  type: string;
  message: string;
}

export interface RenderInfo {
  get(id: string): ElementInfo | undefined;
  /** Ids at cell (x, y) in this frame, topmost first (renderer-spec §12.3). */
  at(x: number, y: number): string[];
}

function expiredLookup(): undefined {
  return undefined;
}

function expiredHitTest(): string[] {
  return [];
}

export interface RenderResult {
  output: Uint8Array;
  events: PointerEvent[];
  info: RenderInfo;
  errors: ClayError[];
  animating: boolean;
}

export interface Term {
  render(ops: Op[], options?: RenderOptions): RenderResult;

  /**
   * Fold InputEvents in order. Invoke render() to see the effects (TINV-5).
   *
   * Pass the events array from scan() directly. For an out-of-band resize,
   * pass [{ type: "resize", width, height }].
   */
  update(events: readonly InputEvent[]): void;

  /**
   * Store a bitmap to draw with `graphic()` (graphics-spec §5). The next render
   * that draws it uploads it. Output of earlier renders is no longer valid.
   */
  addAsset(bitmap: Bitmap): Asset;

  /** Release an asset. The next render deletes it from the terminal. */
  removeAsset(asset: Asset): void;

  /** Frozen snapshot of the current merged capability state. */
  readonly capabilities: RuntimeCapabilities;
}

export async function createTerm(options: TermOptions): Promise<Term> {
  let { width, height, terminfo, assetBytes = DEFAULT_ASSET_BYTES } = options;
  if (
    !Number.isInteger(assetBytes) || assetBytes < 0 || assetBytes > 0xFFFFFFFF
  ) {
    throw new RangeError(
      `assetBytes must be an integer from 0 to 2^32 - 1, not ${assetBytes}.`,
    );
  }

  let currentCaps: RuntimeCapabilities = runtimeFromStatic(
    terminfo?.capabilities ?? {
      colors: 256,
      trueColor: false,
      bce: true,
      autoMargin: true,
      xenl: true,
      altScreen: true,
      styledUnderline: false,
      syncOutput: false,
      pointerShape: false,
    },
  );

  let native = await createTermNative(width, height, {
    syncOutput: currentCaps.syncOutput,
    pointerShape: currentCaps.pointerShape,
    colors: currentCaps.colors,
    trueColor: currentCaps.trueColor,
    styledUnderline: currentCaps.styledUnderline,
    kittyGraphics: currentCaps.kittyGraphics,
    cellSize: currentCaps.cellSize,
  }, assetBytes);
  let { memory } = native;

  let prev = new Set<string>();
  let pressed = new Set<string>();
  let wasDown = false;
  let lastRenderAt: number | undefined;
  let wasAnimating = false;
  let currentInfo: RenderInfo | undefined;
  let issued = new WeakSet<Asset>();

  let term: Term = {
    get capabilities(): RuntimeCapabilities {
      return currentCaps;
    },

    render(ops: Op[], options?: RenderOptions): RenderResult {
      native.setTitle(options?.title);
      let len = pack(
        ops,
        memory.buffer,
        native.opsBuf,
        native.opsBuf + native.opsCapacity,
      );
      let mode = options?.mode === "line" ? 1 : 0;
      let row = options?.row ?? 1;
      let now = performance.now() / 1000;
      let dt: number;
      if (options?.deltaTime !== undefined) {
        dt = options.deltaTime;
      } else if (!wasAnimating || lastRenderAt === undefined) {
        dt = 0;
      } else {
        dt = now - lastRenderAt;
      }
      let pointer = options?.pointer;
      native.reduce(
        native.statePtr,
        native.opsBuf,
        len,
        mode,
        row,
        dt,
        pointer?.x ?? 0,
        pointer?.y ?? 0,
        pointer ? (pointer.down ? POINTER_DOWN : POINTER_UP) : POINTER_ABSENT,
      );
      lastRenderAt = now;

      let output = new Uint8Array(
        memory.buffer,
        native.output(native.statePtr),
        native.length(native.statePtr),
      );

      let current = new Set(
        options?.pointer ? native.getPointerOverIds() : [],
      );

      let down = options?.pointer?.down ?? false;
      let events: PointerEvent[] = [];

      for (let id of current) {
        if (!prev.has(id)) {
          events.push({ type: "pointerenter", id });
        }
      }

      for (let id of prev) {
        if (!current.has(id)) {
          events.push({ type: "pointerleave", id });
        }
      }

      if (wasDown && !down) {
        for (let id of pressed) {
          if (current.has(id)) {
            events.push({ type: "pointerclick", id });
          }
        }
      }

      if (down && !wasDown) {
        pressed = new Set(current);
      } else if (!down) {
        pressed.clear();
      }

      prev = current;
      wasDown = down;

      let lookup = (id: string): ElementInfo | undefined => {
        if (currentInfo !== info) return undefined;
        return native.getElementInfo(id);
      };
      let hitTest = (x: number, y: number): string[] => {
        if (currentInfo !== info) return [];
        return native.hitTest(x, y);
      };
      let info: RenderInfo = {
        // Expiry is observable without mutating metadata handed to callers.
        // The lookup itself also guards callers that saved the function.
        get get() {
          return currentInfo === info ? lookup : expiredLookup;
        },
        get at() {
          return currentInfo === info ? hitTest : expiredHitTest;
        },
      };
      currentInfo = info;

      let errors: ClayError[] = [];
      let count = native.errorCount(native.statePtr);
      for (let i = 0; i < count; i++) {
        let code = native.errorType(native.statePtr, i);
        errors.push({
          type: ERROR_TYPES[code] ?? `UNKNOWN_${code}`,
          message: native.errorMessage(native.statePtr, i),
        });
      }

      let animating = native.animating(native.statePtr) > 0;
      wasAnimating = animating;
      return { output, events, info, errors, animating };
    },

    addAsset({ width, height, pixels, encoding }: Bitmap): Asset {
      if (!(pixels instanceof Uint8Array)) {
        throw new TypeError("Asset pixels must be a Uint8Array.");
      }
      if (
        encoding !== undefined && encoding !== "deflate" && encoding !== "png"
      ) {
        throw new TypeError(
          `Asset encoding must be "deflate" or "png", not ${String(encoding)}.`,
        );
      }
      for (let size of [width, height]) {
        if (!Number.isInteger(size) || size <= 0) {
          throw new RangeError(
            `Asset size must be positive integers, not ${width}x${height}.`,
          );
        }
      }
      if (encoding === undefined && pixels.length !== width * height * 4) {
        throw new RangeError(
          `A ${width}x${height} asset takes ${width * height * 4} bytes, ` +
            `not ${pixels.length}.`,
        );
      }
      let id = native.addAsset(width, height, encoding ?? "rgba", pixels);
      let asset = Object.freeze({ id, width, height });
      issued.add(asset);
      return asset;
    },

    removeAsset(asset: Asset): void {
      if (issued.has(asset)) native.removeAsset(asset.id);
    },

    update(events: readonly InputEvent[]): void {
      for (let c of events) {
        let next = applyUpdate(currentCaps, c, { width, height });

        if (c.type === "resize") {
          let w = c.width;
          let h = c.height;
          if (
            !Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0
          ) {
            throw new RangeError(`invalid terminal dimensions ${w}x${h}`);
          }
          if (w !== width || h !== height) {
            native.update(w, h);
            width = w;
            height = h;
            prev = new Set();
            pressed = new Set();
            wasDown = false;
            lastRenderAt = undefined;
            wasAnimating = false;
          }
        }

        // A color change resolves a new tier on the next render, which
        // forces a complete redraw (color-encoding-spec §8).
        if (
          next.syncOutput !== currentCaps.syncOutput ||
          next.pointerShape !== currentCaps.pointerShape ||
          next.colors !== currentCaps.colors ||
          next.trueColor !== currentCaps.trueColor ||
          next.styledUnderline !== currentCaps.styledUnderline ||
          next.kittyGraphics !== currentCaps.kittyGraphics ||
          next.cellSize !== currentCaps.cellSize
        ) {
          native.setCapabilities({
            syncOutput: next.syncOutput,
            pointerShape: next.pointerShape,
            colors: next.colors,
            trueColor: next.trueColor,
            styledUnderline: next.styledUnderline,
            kittyGraphics: next.kittyGraphics,
            cellSize: next.cellSize,
          });
        }
        if (
          next.theme.foreground !== currentCaps.theme.foreground ||
          next.theme.background !== currentCaps.theme.background ||
          next.theme.palette !== currentCaps.theme.palette
        ) {
          native.setTheme(next.theme);
        }
        currentCaps = next;
      }
    },
  };
  Object.defineProperty(term, ownsAsset, {
    value: (asset: unknown) => issued.has(asset as Asset),
  });
  return term;
}
