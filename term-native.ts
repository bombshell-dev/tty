import { f32, offsets, struct } from "./typedef.ts";
import type { Op } from "./ops.ts";
import type { ElementInfo } from "./term.ts";
import type { PixelSize } from "./input.ts";

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

const BoundingBoxStruct = struct<BoundingBox>({
  x: f32(),
  y: f32(),
  width: f32(),
  height: f32(),
});

const BOUNDING_BOX = offsets(BoundingBoxStruct);

const WASM_PAGE_BYTES = 65536;
const TEXT_TRANSFER_BUFFER_BYTES = 1024 * 1024;
const CLAY_DEFAULT_MAX_ELEMENT_COUNT = 8192;

// Conservative fixed wire-format budget per element. This covers the largest
// non-text open/close element encoding we currently support; text and element
// id bytes live in TEXT_TRANSFER_BUFFER_BYTES.
const MAX_FIXED_ELEMENT_WIRE_BYTES = 124;

/** An 8-bit RGB color reported by the terminal's theme probe. */
export interface RenderRgb {
  r: number;
  g: number;
  b: number;
}

/** Probed theme colors the renderer resolves and interpolates system colors with. */
export interface RenderTheme {
  foreground?: RenderRgb;
  background?: RenderRgb;
  palette: readonly (RenderRgb | undefined)[];
}

/* THEME_KNOWN | 0xRRGGBB, or 0 while the color is unprobed (clayterm.h). */
const THEME_KNOWN = 0x01000000;

function themeWord(rgb: RenderRgb | undefined): number {
  return rgb === undefined
    ? 0
    : THEME_KNOWN | ((rgb.r & 0xff) << 16) | ((rgb.g & 0xff) << 8) |
      (rgb.b & 0xff);
}

/** Capability evidence the renderer consumes for emission. */
export interface RenderCapabilities {
  syncOutput: boolean;
  pointerShape: boolean;
  colors: number;
  trueColor: boolean;
  styledUnderline: boolean;
  kittyGraphics: boolean;
  cellSize?: PixelSize;
}

const RENDER_CAP_SYNC_OUTPUT = 1 << 0;
const RENDER_CAP_POINTER_SHAPE = 1 << 1;
const RENDER_CAP_TRUE_COLOR = 1 << 2;
const RENDER_CAP_STYLED_UNDERLINE = 1 << 3;
const RENDER_CAP_KITTY_GRAPHICS = 1 << 4;

/* Asset encodings — mirrors src/graphics.h. */
const ENCODINGS = { rgba: 0, deflate: 1, png: 2 };

/** How an asset's stored bytes encode its pixels. */
export type AssetEncoding = keyof typeof ENCODINGS;

/* Whether a Term issued an asset handle, for validated(). */
export const ownsAsset = Symbol("owns asset");

/** Pointer passed to reduce(): absent, up, or down. */
export const POINTER_ABSENT = 0;
export const POINTER_UP = 1;
export const POINTER_DOWN = 2;

export interface Native {
  memory: WebAssembly.Memory;
  statePtr: number;
  opsBuf: number;
  opsCapacity: number;
  /**
   * Rebuild dimension-dependent renderer storage in place (renderer-spec 7.7).
   * Reuses this instance and memory; statePtr stays fixed and opsBuf may move.
   * Growing memory detaches prior buffer views.
   */
  update(w: number, h: number): void;
  /**
   * Push capability evidence into the renderer. The renderer holds it across
   * frames and resize updates.
   */
  setCapabilities(caps: RenderCapabilities): void;
  /**
   * Push the probed default foreground/background colors into the renderer,
   * which resolves cross-field default keywords against them while rendering
   * (renderer-spec 8.5). Held across frames and resize updates.
   */
  setTheme(theme: RenderTheme): void;
  /**
   * Set the next render's window title (renderer-spec 7.12). Call once per
   * render, before packing ops.
   */
  setTitle(title: string | undefined): void;
  /**
   * Copy an asset's bytes into the renderer and return its id. Throws when they
   * do not fit. May grow memory, which detaches prior buffer views.
   */
  addAsset(
    width: number,
    height: number,
    encoding: AssetEncoding,
    bytes: Uint8Array,
  ): number;
  removeAsset(id: number): void;
  reduce(
    ct: number,
    buf: number,
    len: number,
    mode: number,
    row: number,
    deltaTime: number,
    px: number,
    py: number,
    pointer: number,
  ): void;
  output(ct: number): number;
  length(ct: number): number;
  getPointerOverIds(): string[];
  hitTest(x: number, y: number): string[];
  getElementInfo(id: string): ElementInfo | undefined;
  animating(ct: number): number;
  errorCount(ct: number): number;
  errorType(ct: number, index: number): number;
  errorMessage(ct: number, index: number): string;
}

import { compiled } from "./wasm.ts";

export async function createTermNative(
  w: number,
  h: number,
  caps: RenderCapabilities,
  assetBytes = 0,
): Promise<Native> {
  let memory = new WebAssembly.Memory({ initial: 2 });
  let exports: Record<string, CallableFunction> = {};

  let instance = await WebAssembly.instantiate(compiled, {
    env: { memory },
    clay: {
      measureTextFunction(
        ret: number,
        text: number,
        _config: number,
        _userData: number,
      ) {
        exports.measure(ret, text);
      },
      queryScrollOffsetFunction(
        ret: number,
        _elementId: number,
        _userData: number,
      ) {
        let view = new DataView(memory.buffer);
        view.setFloat32(ret, 0, true);
        view.setFloat32(ret + 4, 0, true);
      },
    },
  });

  Object.assign(exports, instance.exports);

  let ct = exports as unknown as {
    __heap_base: WebAssembly.Global;
    clayterm_size(w: number, h: number, runlistCapacity: number): number;
    clayterm_init(
      mem: number,
      w: number,
      h: number,
      runlistCapacity: number,
    ): number;
    clayterm_resize(ct: number, w: number, h: number): void;
    reduce(
      ct: number,
      buf: number,
      len: number,
      mode: number,
      row: number,
      deltaTime: number,
      px: number,
      py: number,
      pointer: number,
    ): number;
    title_reset(ct: number): void;
    title_append(ct: number, s: number, len: number): number;
    output(ct: number): number;
    length(ct: number): number;
    set_capabilities(ct: number, caps: number, colors: number): void;
    set_cell_size(ct: number, w: number, h: number): void;
    set_theme(ct: number, fg: number, bg: number): void;
    set_palette_color(ct: number, index: number, color: number): void;
    set_asset_limit(ct: number, bytes: number): void;
    set_assets_base(ct: number, base: number): number;
    add_asset(
      ct: number,
      id: number,
      width: number,
      height: number,
      encoding: number,
      length: number,
    ): number;
    asset_ptr(ct: number, id: number): number;
    remove_asset(ct: number, id: number): void;
    pointer_over_count(ct: number): number;
    pointer_over_id_string_length(ct: number, index: number): number;
    pointer_over_id_string_ptr(ct: number, index: number): number;
    hit_test(ct: number, x: number, y: number): number;
    hit_id_string_length(ct: number, index: number): number;
    hit_id_string_ptr(ct: number, index: number): number;
    get_element_info(
      ct: number,
      name: number,
      len: number,
      out: number,
    ): number;
    animating(ct: number): number;
    error_count(ct: number): number;
    error_type(ct: number, index: number): number;
    error_message_length(ct: number, index: number): number;
    error_message_ptr(ct: number, index: number): number;
  };

  // The transfer budget is intentionally fixed: text/id payload bytes
  // get 1MB, and fixed op overhead gets one max-sized element per Clay element.
  // Do not grow this dynamically per render; improve the wire format instead.
  let transferBytes = TEXT_TRANSFER_BUFFER_BYTES +
    CLAY_DEFAULT_MAX_ELEMENT_COUNT * MAX_FIXED_ELEMENT_WIRE_BYTES;

  let statePtr: number | undefined;
  let nextAssetId = Math.floor(Math.random() * 0xFFFFFFFF) + 1;
  let opsBuf = 0;
  function setCaps(next: RenderCapabilities): void {
    let flags = (next.syncOutput ? RENDER_CAP_SYNC_OUTPUT : 0) |
      (next.pointerShape ? RENDER_CAP_POINTER_SHAPE : 0) |
      (next.trueColor ? RENDER_CAP_TRUE_COLOR : 0) |
      (next.styledUnderline ? RENDER_CAP_STYLED_UNDERLINE : 0) |
      (next.kittyGraphics ? RENDER_CAP_KITTY_GRAPHICS : 0);
    ct.set_capabilities(statePtr!, flags, next.colors);
    ct.set_cell_size(
      statePtr!,
      next.cellSize?.width ?? 0,
      next.cellSize?.height ?? 0,
    );
  }

  // Native storage keeps both frames' runlists and metadata before the cells,
  // output buffer, and Clay arena rebuilt on resize. The transfer buffer comes
  // next and may move; native execution borrows strings from the retained
  // runlist, never from this transfer/query workspace. Assets come after it,
  // and move up when it needs their room. Memory above the assets belongs to
  // the renderer: reduce() moves a frame's output there, growing memory
  // itself, when the output outgrows the fixed output buffer. That region is
  // rebuilt by every render that needs it, so a later layout may reuse it.
  // Memory keeps its high-water mark when the viewport shrinks (renderer-spec
  // 7.7).
  function layout(lw: number, lh: number): void {
    let heap = ct.__heap_base.value as number;
    let size = ct.clayterm_size(lw, lh, transferBytes);
    if (size <= 0) {
      throw new RangeError("Terminal dimensions exceed renderer capacity.");
    }
    let buffer = (heap + size + 3) & ~3;
    let needed = buffer + transferBytes;
    if (
      statePtr !== undefined && !ct.set_assets_base(statePtr, needed)
    ) {
      throw new RangeError(
        "Renderer could not grow memory to keep its assets.",
      );
    }
    let pages = Math.ceil(needed / WASM_PAGE_BYTES);
    let current = memory.buffer.byteLength / WASM_PAGE_BYTES;
    if (pages > current) {
      memory.grow(pages - current);
    }
    if (statePtr === undefined) {
      statePtr = ct.clayterm_init(heap, lw, lh, transferBytes);
      ct.set_assets_base(statePtr, needed);
      ct.set_asset_limit(statePtr, assetBytes);
    } else {
      ct.clayterm_resize(statePtr, lw, lh);
    }
    opsBuf = buffer;
  }
  layout(w, h);
  setCaps(caps);

  let encoder = new TextEncoder();
  let transfer = new Uint8Array(memory.buffer, opsBuf, transferBytes);
  let view = new DataView(memory.buffer);

  return {
    memory,
    get statePtr() {
      return statePtr!;
    },
    get opsBuf() {
      return opsBuf;
    },
    opsCapacity: transferBytes,
    update(uw: number, uh: number): void {
      layout(uw, uh);
    },
    setCapabilities(next: RenderCapabilities): void {
      setCaps(next);
    },
    setTheme(theme: RenderTheme): void {
      ct.set_theme(
        statePtr!,
        themeWord(theme.foreground),
        themeWord(theme.background),
      );
      theme.palette.forEach((color, index) =>
        ct.set_palette_color(statePtr!, index, themeWord(color))
      );
    },
    setTitle(title: string | undefined): void {
      ct.title_reset(statePtr!);
      if (!title) return;
      if (transfer.buffer !== memory.buffer || transfer.byteOffset !== opsBuf) {
        transfer = new Uint8Array(memory.buffer, opsBuf, transferBytes);
        view = new DataView(memory.buffer);
      }
      // encodeInto never splits a code point, so each chunk ends on one.
      for (let rest = title; rest.length > 0;) {
        let { read, written } = encoder.encodeInto(rest, transfer);
        if (!ct.title_append(statePtr!, opsBuf, written)) return;
        rest = rest.slice(read);
      }
    },
    addAsset(width, height, encoding, bytes): number {
      let id = nextAssetId;
      let added = ct.add_asset(
        statePtr!,
        id,
        width,
        height,
        ENCODINGS[encoding],
        bytes.length,
      );
      if (added === 0) {
        throw new RangeError(
          `${bytes.length} more asset bytes would pass the limit of ` +
            `${assetBytes} (assetBytes). Remove unused assets or raise it.`,
        );
      }
      if (added < 0) {
        throw new RangeError("Renderer could not grow memory for the asset.");
      }
      new Uint8Array(memory.buffer, ct.asset_ptr(statePtr!, id), bytes.length)
        .set(bytes);
      nextAssetId = id % 0xFFFFFFFF + 1;
      return id;
    },
    removeAsset(id): void {
      ct.remove_asset(statePtr!, id);
    },
    reduce(ptr, buf, len, mode, row, deltaTime, px, py, pointer): void {
      let status = ct.reduce(
        ptr,
        buf,
        len,
        mode,
        row,
        deltaTime,
        px,
        py,
        pointer,
      );
      if (status === 1) {
        throw new RangeError(
          "Frame exceeds retained runlist capacity; render a smaller visible slice or reduce frame content.",
        );
      }
      if (status === 3) {
        throw new RangeError(
          "Renderer could not grow memory to hold the frame output.",
        );
      }
      if (status !== 0) {
        throw new RangeError("Malformed packed render directives.");
      }
    },
    output: ct.output,
    length: ct.length,
    animating: ct.animating,
    getPointerOverIds(): string[] {
      let decoder = new TextDecoder();
      let count = ct.pointer_over_count(statePtr!);
      let ids: string[] = [];
      for (let i = 0; i < count; i++) {
        let len = ct.pointer_over_id_string_length(statePtr!, i);
        if (len === 0) continue;
        let ptr = ct.pointer_over_id_string_ptr(statePtr!, i);
        ids.push(decoder.decode(new Uint8Array(memory.buffer, ptr, len)));
      }
      return ids;
    },
    hitTest(x: number, y: number): string[] {
      let decoder = new TextDecoder();
      let count = ct.hit_test(statePtr!, x, y);
      let ids: string[] = [];
      for (let i = 0; i < count; i++) {
        let len = ct.hit_id_string_length(statePtr!, i);
        let ptr = ct.hit_id_string_ptr(statePtr!, i);
        ids.push(decoder.decode(new Uint8Array(memory.buffer, ptr, len)));
      }
      return ids;
    },
    getElementInfo(
      id: string,
    ): ElementInfo | undefined {
      // Replay lookups run once per unchanged sibling, so reuse the encoder and
      // views instead of allocating per call. Growth detaches the old buffer.
      if (transfer.buffer !== memory.buffer || transfer.byteOffset !== opsBuf) {
        transfer = new Uint8Array(memory.buffer, opsBuf, transferBytes);
        view = new DataView(memory.buffer);
      }
      // Native code consumes the name before writing the result, so the query
      // and metadata share storage even when the name fills the workspace.
      let out = opsBuf;
      let { read, written } = encoder.encodeInto(id, transfer);
      if (read < id.length) {
        return undefined;
      }
      let found = ct.get_element_info(statePtr!, opsBuf, written, out);
      if (!found) {
        return undefined;
      }
      let info: ElementInfo = {
        bounds: {
          x: view.getFloat32(out + BOUNDING_BOX.x, true),
          y: view.getFloat32(out + BOUNDING_BOX.y, true),
          width: view.getFloat32(out + BOUNDING_BOX.width, true),
          height: view.getFloat32(out + BOUNDING_BOX.height, true),
        },
        replay: {
          directive: 0x05,
          offset: view.getUint32(out + 16, true),
          length: view.getUint32(out + 20, true),
        },
      };
      if (view.getUint32(out + 24, true)) {
        info.offset = {
          x: view.getInt32(out + 28, true),
          y: view.getInt32(out + 32, true),
        };
      }
      return info;
    },
    errorCount(ptr: number): number {
      return ct.error_count(ptr);
    },
    errorType(ptr: number, index: number): number {
      return ct.error_type(ptr, index);
    },
    errorMessage(ptr: number, index: number): string {
      let len = ct.error_message_length(ptr, index);
      if (len === 0) return "";
      let p = ct.error_message_ptr(ptr, index);
      let decoder = new TextDecoder();
      return decoder.decode(new Uint8Array(memory.buffer, p, len));
    },
  };
}
