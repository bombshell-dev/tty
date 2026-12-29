import type { names } from "hueful";
import { isCurrentColor, resolveColor, type systemColors } from "./color.ts";
import {
  type Axis,
  type Length,
  parsePercentage,
  type Size,
  toCells,
} from "./length.ts";
import { type PointerShape, pointerShapeIndex } from "./pointer-shape.ts";

export type { Length, PointerShape, Size };

export type TransitionProperty =
  | "x"
  | "y"
  | "position"
  | "width"
  | "height"
  | "size"
  | "bg"
  | "overlay"
  | "borderColor"
  | "borderWidth"
  | "all";

export type Easing = "linear" | "easeIn" | "easeOut" | "easeInOut";

export interface Transition {
  duration: number;
  easing?: Easing;
  properties: TransitionProperty[];
  interactive?: boolean;
}

/* Command buffer opcodes — mirrors src/clayterm.h. */
const OP_OPEN_ELEMENT = 0x02;
const OP_TEXT = 0x03;
const OP_CLOSE_ELEMENT = 0x04;
const OP_REPLAY = 0x05;
const PACKED_LINKED_TEXT = 0x06;
const OP_GRAPHIC = 0x07;

/* Flags of a packed graphic — mirrors src/graphics.h. */
const GRAPHIC_SLICE = 1;
const GRAPHIC_FILL = 2;
const GRAPHIC_REPEAT = 4;

/* The underline bit of the text attribute byte (§12.2). */
const ATTR_UNDERLINE = 0x08;

/* Property group masks for OPEN_ELEMENT */
const PROP_LAYOUT = 0x01;
const PROP_BG_COLOR = 0x02;
const PROP_CORNER_RADIUS = 0x04;
const PROP_BORDER = 0x08;
const PROP_CLIP = 0x10;
// Clip word flag: the offset's x and y follow as two float words.
const CLIP_OFFSET = 0x10000;
const PROP_FLOATING = 0x20;
const PROP_TRANSITION = 0x40;
const PROP_CURSOR = 0x80;
const PROP_COLOR = 0x200;
const PROP_THIN_BOTTOM = 0x800;
const PROP_THIN_TOP = 0x1000;
const PROP_THIN_LEFT = 0x2000;
const PROP_THIN_RIGHT = 0x4000;

/* Color words (§12.1) are read by their alpha byte: nonzero is packed ARGB,
 * 0 is transparent, and zero alpha with low bits set names a symbolic color
 * the renderer resolves while rendering the frame. */
const TRANSPARENT = 0;
const PALETTE = 0x100;
const FG_DEFAULT = 0x200;
const BG_DEFAULT = 0x400;
const CURRENT = 0x800;

const encoder = new TextEncoder();

/** A CSS size as a sizing axis: a length fixes it, a percentage is of the parent. */
function toSizing(size: SizingAxis | Size | undefined): SizingAxis {
  if (size === undefined || size === "fit-content") return { type: "fit" };
  if (typeof size === "object") return size;
  let share = parsePercentage(size);
  return share === undefined
    ? { type: "fixed", value: size as Length }
    : { type: "percent", value: share };
}

function packAxis(
  view: DataView,
  offset: number,
  axis: SizingAxis,
  dimension: Axis,
): number {
  let o = offset;
  switch (axis.type) {
    case "fit":
      view.setUint32(o, 0, true);
      o += 4;
      view.setFloat32(o, toCells(axis.min ?? 0, dimension), true);
      o += 4;
      view.setFloat32(o, toCells(axis.max ?? 0, dimension), true);
      o += 4;
      break;
    case "grow":
      view.setUint32(o, 1, true);
      o += 4;
      view.setFloat32(o, toCells(axis.min ?? 0, dimension), true);
      o += 4;
      view.setFloat32(o, toCells(axis.max ?? 0, dimension), true);
      o += 4;
      break;
    case "percent":
      view.setUint32(o, 2, true);
      o += 4;
      view.setFloat32(o, axis.value, true);
      o += 4;
      view.setFloat32(o, 0, true);
      o += 4;
      break;
    case "fixed":
      view.setUint32(o, 3, true);
      o += 4;
      view.setFloat32(o, toCells(axis.value, dimension), true);
      o += 4;
      view.setFloat32(o, 0, true);
      o += 4;
      break;
  }
  return o;
}

/* A side's width in cells. A thin side (§7.15) takes a cell on the left and
 * right, and none on the top and bottom, where it draws as a line instead. */
function sideWidth(
  side: BorderSide | undefined,
  shared: Color,
  horizontal: boolean,
): number {
  let width = typeof side === "object" ? side.width : side ?? 0;
  if (width !== "thin") return width;
  // A thin side in a color with alpha 0 draws nothing at all.
  if (horizontal || hidesUnderlineColor(sideColor(side, shared))) return 0;
  return 1;
}

function isThin(side: BorderSide | undefined): boolean {
  return side === "thin" || (typeof side === "object" && side.width === "thin");
}

function sideColor(side: BorderSide | undefined, shared: Color): Color {
  return typeof side === "object" && side.color !== undefined
    ? side.color
    : shared;
}

/* The underline style code of a thin bottom side (§7.15), or 0 for none. */
function thinBottomWord(border: OpenElement["border"]): number {
  if (!border || !isThin(border.bottom)) return 0;
  let color = sideColor(border.bottom, border.color ?? "currentcolor");
  if (hidesUnderlineColor(color)) return 0;
  let style = typeof border.bottom === "object"
    ? border.bottom.style
    : undefined;
  return underlineStyleCode(style ?? "solid");
}

/* The overline color word of a thin top side (§7.15), or undefined. */
function thinTopWord(border: OpenElement["border"]): number | undefined {
  if (!border || !isThin(border.top)) return undefined;
  let color = sideColor(border.top, border.color ?? "currentcolor");
  return hidesUnderlineColor(color) ? undefined : colorWord(color);
}

function sideFg(side: BorderSide | undefined, shared: Color): number {
  return colorWord(sideColor(side, shared));
}

function sideBg(
  side: BorderSide | undefined,
  shared: Color | undefined,
): number {
  // A thin side's bg has no effect (§7.15).
  if (isThin(side)) return TRANSPARENT;
  let bg = typeof side === "object" && side.bg !== undefined ? side.bg : shared;
  return bg === undefined ? TRANSPARENT : colorWord(bg);
}

function packString(
  view: DataView,
  bytes: Uint8Array,
  str: string,
  o: number,
  end: number,
  context: string,
): number {
  let start = o + 4;
  let length = encodeAt(bytes, str, start, end);
  if (length < 0 || start + Math.ceil(length / 4) * 4 > end) {
    let next = start + Math.ceil(encoder.encode(str).length / 4) * 4;
    throw new RangeError(
      `transfer buffer capacity exceeded while packing ${context} ` +
        `(${next} byte offset, ${end} byte limit). ` +
        `Render a smaller visible slice or reduce frame content.`,
    );
  }

  view.setUint32(o, length, true);
  return start + Math.ceil(length / 4) * 4;
}

/**
 * Encode `str` as UTF-8 into `bytes` at `at`, returning the byte length, or -1
 * when it does not fit before `end`. Encoding in place avoids the native
 * backing store `encode()` allocates per string, which only a GC frees.
 */
function encodeAt(
  bytes: Uint8Array,
  str: string,
  at: number,
  end: number,
): number {
  // ASCII, the common case for ids and text, needs no encoder.
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code > 0x7f) {
      let rest = encoder.encodeInto(str.slice(i), bytes.subarray(at + i, end));
      return rest.read < str.length - i ? -1 : i + rest.written;
    }
    if (at + i >= end) return -1;
    bytes[at + i] = code;
  }
  return str.length;
}

function insets(value: number | Insets = 0): Insets {
  return typeof value === "number"
    ? { top: value, right: value, bottom: value, left: value }
    : value;
}

export function pack(
  ops: Op[],
  mem: ArrayBufferLike,
  offset: number,
  limit?: number,
): number {
  let view = new DataView(mem);
  let bytes = new Uint8Array(mem);
  let end = limit ?? mem.byteLength;
  let o = offset;

  for (let op of ops) {
    switch (op.directive) {
      case OP_CLOSE_ELEMENT:
        view.setUint32(o, op.directive, true);
        o += 4;
        break;

      case OP_OPEN_ELEMENT: {
        view.setUint32(o, OP_OPEN_ELEMENT, true);
        o += 4;

        o = packString(view, bytes, op.id, o, end, "element id");

        // §8.5: currentcolor as an element's own color inherits, exactly
        // like omitting it, so neither writes a color group.
        let color = op.color === undefined ? undefined : colorWord(op.color);
        if (color === CURRENT) {
          color = undefined;
        }
        let bg = op.bg === undefined ? undefined : colorWord(op.bg);
        let mask = 0;
        if (color !== undefined) mask |= PROP_COLOR;
        if (op.layout) mask |= PROP_LAYOUT;
        if (bg !== undefined) mask |= PROP_BG_COLOR;
        if (op.cornerRadius) mask |= PROP_CORNER_RADIUS;
        if (op.border) mask |= PROP_BORDER;
        if (op.clip) mask |= PROP_CLIP;
        if (op.floating) mask |= PROP_FLOATING;
        if (op.transition) mask |= PROP_TRANSITION;
        let cursor = pointerShapeIndex(op.cursor);
        if (cursor !== undefined) mask |= PROP_CURSOR;
        let thinBottom = thinBottomWord(op.border);
        let thinBottomColor = thinBottom === 0 || !op.border ? 0 : colorWord(
          sideColor(op.border.bottom, op.border.color ?? "currentcolor"),
        );
        if (thinBottom !== 0) mask |= PROP_THIN_BOTTOM;
        let thinTop = thinTopWord(op.border);
        if (thinTop !== undefined) mask |= PROP_THIN_TOP;
        if (isThin(op.border?.left)) mask |= PROP_THIN_LEFT;
        if (isThin(op.border?.right)) mask |= PROP_THIN_RIGHT;
        view.setUint32(o, mask, true);
        o += 4;

        if (color !== undefined) {
          view.setUint32(o, color, true);
          o += 4;
        }

        if (op.layout) {
          let l = op.layout;
          o = packAxis(view, o, toSizing(l.width), "x");
          o = packAxis(view, o, toSizing(l.height), "y");

          let p = l.padding ?? {};
          let column = l.direction === "ttb";
          view.setFloat32(o, toCells(p.left ?? 0, "x"), true);
          view.setFloat32(o + 4, toCells(p.right ?? 0, "x"), true);
          view.setFloat32(o + 8, toCells(p.top ?? 0, "y"), true);
          view.setFloat32(o + 12, toCells(p.bottom ?? 0, "y"), true);
          view.setFloat32(
            o + 16,
            toCells(l.gap ?? 0, column ? "y" : "x"),
            true,
          );
          view.setUint32(o + 20, column ? 1 : 0, true);
          o += 24;

          let alignX = l.alignX === "right" ? 1 : l.alignX === "center" ? 2 : 0;

          let alignY = l.alignY === "bottom"
            ? 1
            : l.alignY === "center"
            ? 2
            : 0;

          view.setUint32(o, alignX | (alignY << 8), true);
          o += 4;
        }

        if (bg !== undefined) {
          view.setUint32(o, bg, true);
          o += 4;
        }

        if (op.cornerRadius) {
          let cr = op.cornerRadius;
          view.setUint32(
            o,
            (cr.tl ?? 0) | ((cr.tr ?? 0) << 8) | ((cr.bl ?? 0) << 16) |
              ((cr.br ?? 0) << 24),
            true,
          );
          o += 4;
        }

        if (op.border) {
          let b = op.border;
          let shared: Color = b.color ?? "currentcolor";
          view.setUint32(
            o,
            sideWidth(b.left, shared, false) |
              (sideWidth(b.right, shared, false) << 8) |
              (sideWidth(b.top, shared, true) << 16) |
              (sideWidth(b.bottom, shared, true) << 24),
            true,
          );
          o += 4;

          // Must match render_border() in src/clayterm.c.
          // Resolve CSS-like side fallbacks here, then write eight required
          // attribute words: fg/bg pairs in top, right, bottom, left order.
          // C treats the presence and order of these words as a wire-format
          // invariant and only consumes the explicit values.
          let sharedColor: Color = b.color ?? "currentcolor";
          for (let side of [b.top, b.right, b.bottom, b.left]) {
            view.setUint32(o, sideFg(side, sharedColor), true);
            o += 4;
            view.setUint32(o, sideBg(side, b.bg), true);
            o += 4;
          }
        }

        if (op.clip) {
          let offset = op.clip.offset;
          view.setUint32(
            o,
            (op.clip.horizontal ? 1 : 0) | ((op.clip.vertical ? 1 : 0) << 8) |
              (offset ? CLIP_OFFSET : 0),
            true,
          );
          o += 4;
          if (offset) {
            view.setFloat32(o, offset.x ?? 0, true);
            view.setFloat32(o + 4, offset.y ?? 0, true);
            o += 8;
          }
        }

        if (op.floating) {
          let f = op.floating;
          view.setFloat32(o, f.x ?? 0, true);
          o += 4;
          view.setFloat32(o, f.y ?? 0, true);
          o += 4;
          view.setFloat32(o, f.expand?.width ?? 0, true);
          o += 4;
          view.setFloat32(o, f.expand?.height ?? 0, true);
          o += 4;
          view.setUint32(o, f.parent ?? 0, true);
          o += 4;
          view.setUint32(
            o,
            encodeAttachTo(f.attachTo) |
              (encodeAttachPoint(f.attachPoints?.element) << 8) |
              (encodeAttachPoint(f.attachPoints?.parent) << 16) |
              (encodePointerCaptureMode(f.pointerCaptureMode) << 24),
            true,
          );
          o += 4;
          view.setUint32(
            o,
            encodeClipTo(f.clipTo) | (((f.zIndex ?? 0) & 0xffff) << 8),
            true,
          );
          o += 4;
        }

        if (op.transition) {
          let t = op.transition;
          let pmask = 0;
          for (let name of t.properties) pmask |= propertyMask(name);

          view.setFloat32(o, t.duration, true);
          o += 4;
          view.setUint16(o, pmask, true);
          o += 2;
          view.setUint8(o, easingByte(t.easing ?? "linear"));
          o += 1;
          view.setUint8(o, t.interactive ? 1 : 0);
          o += 1;
        }

        if (cursor !== undefined) {
          view.setUint32(o, cursor, true);
          o += 4;
        }

        // Thin border lines (§7.15): the bottom's style and color words, as
        // a text's underline (§12.1), then the top's overline color word.
        if (thinBottom !== 0) {
          view.setUint32(o, thinBottom, true);
          o += 4;
          view.setUint32(o, thinBottomColor, true);
          o += 4;
        }
        if (thinTop !== undefined) {
          view.setUint32(o, thinTop, true);
          o += 4;
        }
        break;
      }

      case OP_REPLAY: {
        view.setUint32(o, OP_REPLAY, true);
        view.setUint32(o + 4, op.offset, true);
        view.setUint32(o + 8, op.length, true);
        o += 12;
        break;
      }

      case OP_GRAPHIC: {
        let { asset, slice } = op;
        let source = op.source ??
          { x: 0, y: 0, width: asset.width, height: asset.height };
        let cut = insets(slice);
        let outset = insets(op.outset);
        let words = [
          OP_GRAPHIC,
          asset.id,
          source.x,
          source.y,
          source.width,
          source.height,
          (slice === undefined ? 0 : GRAPHIC_SLICE) |
          (op.fill ? GRAPHIC_FILL : 0) |
          (op.repeat ?? slice !== undefined ? GRAPHIC_REPEAT : 0),
          cut.top,
          cut.right,
          cut.bottom,
          cut.left,
          op.x ?? 0,
          op.y ?? 0,
          outset.top,
          outset.right,
          outset.bottom,
          outset.left,
          // Two words for the renderer (CLAYTERM_GRAPHIC_PARENT and _NEXT).
          0,
          0,
        ];
        if (o + words.length * 4 > end) {
          throw new RangeError(
            "transfer buffer capacity exceeded while packing a graphic. " +
              "Render a smaller visible slice or reduce frame content.",
          );
        }
        for (let word of words) {
          view.setInt32(o, word, true);
          o += 4;
        }
        break;
      }

      case OP_TEXT: {
        view.setUint32(o, op.href ? PACKED_LINKED_TEXT : OP_TEXT, true);
        o += 4;
        // An omitted color packs as currentcolor, which inherits (§8.5).
        view.setUint32(
          o,
          op.color === undefined ? CURRENT : colorWord(op.color),
          true,
        );
        let hidesUnderline = hidesUnderlineColor(op.underlineColor);
        o += 4;

        view.setUint32(
          o,
          op.bg === undefined ? TRANSPARENT : colorWord(op.bg),
          true,
        );
        o += 4;

        view.setUint32(
          o,
          (op.fontSize ?? 1) |
            ((op.fontId ?? 0) << 8) |
            ((op.wrap ?? 0) << 16) |
            (((op.attrs ?? 0) & (hidesUnderline ? ~ATTR_UNDERLINE : 0xFF)) <<
              24),
          true,
        );
        o += 4;

        // Caret offset (code points), or 0xFFFFFFFF when absent.
        view.setUint32(o, op.caret ?? 0xFFFFFFFF, true);
        o += 4;

        // Underline style code, 0 when absent, then the underline color word
        // (§12.1). An omitted color packs as currentcolor, which resolves to
        // the terminal's own underline color.
        view.setUint32(
          o,
          hidesUnderline ? 0 : underlineStyleCode(op.underline),
          true,
        );
        o += 4;
        view.setUint32(o, underlineColorWord(op.underlineColor), true);
        o += 4;

        o = packString(view, bytes, op.content, o, end, "text content");

        // Only linked text carries a target in the packed stream.
        if (op.href) {
          o = packString(view, bytes, op.href, o, end, "text href");
        }
        break;
      }
    }
    if (o > end) {
      throw new RangeError(
        `ops exceed buffer capacity (${o - offset} bytes packed, ${
          end - offset
        } available)`,
      );
    }
  }

  return (o - offset) / 4;
}

export function rgba(r: number, g: number, b: number, a = 255): number {
  return ((a & 0xFF) << 24) | ((r & 0xFF) << 16) | ((g & 0xFF) << 8) |
    (b & 0xFF);
}

/**
 * A color value: a packed ARGB `number` as produced by `rgba()`, or a CSS
 * color `string` (§8.5). Strings are parsed at the transfer-encoding
 * boundary; system colors and `currentcolor` reach the wire as symbolic
 * color words the renderer resolves while rendering the frame.
 */
export type Color = number | string;

/**
 * Encodes a color value as its §12.1 color word, independent of where the
 * directive sits and of the terminal theme. Numbers pass through as packed
 * ARGB, with every alpha-0 color folded to the transparent word; strings
 * resolve through the CSS color grammar, with system colors and
 * `currentcolor` packed symbolically. Invalid strings throw rather than
 * decoding to a garbage color.
 */
function colorWord(color: Color): number {
  let value = typeof color === "number" ? color : resolveColor(color);
  if (value === undefined) throw new TypeError(`invalid color: "${color}"`);
  if (typeof value === "number") return value >>> 24 ? value : TRANSPARENT;
  if (isCurrentColor(value)) return CURRENT;
  let { ansi } = value;
  return typeof ansi === "number"
    ? PALETTE | ansi
    : ansi === "fg-default"
    ? FG_DEFAULT
    : BG_DEFAULT;
}

export type SizingAxis =
  | { type: "fit"; min?: Length; max?: Length }
  | { type: "grow"; min?: Length; max?: Length }
  | { type: "percent"; value: number }
  | { type: "fixed"; value: Length };

export const fit = (min: Length = 0, max: Length = 0): SizingAxis => ({
  type: "fit",
  min,
  max,
});
export const grow = (min: Length = 0, max: Length = 0): SizingAxis => ({
  type: "grow",
  min,
  max,
});
export const percent = (value: number): SizingAxis => ({
  type: "percent",
  value,
});
export const fixed = (value: Length): SizingAxis => ({ type: "fixed", value });

export interface CloseElement {
  directive: typeof OP_CLOSE_ELEMENT;
}

/** A border side's style. Only a thin bottom side draws one, as its underline
 * (§7.15), so it takes the underline styles; every other side draws solid. */
export type BorderStyle = UnderlineStyle;

/** A side's width in cells, or `"thin"`: a line thinner than a cell (§7.15). */
export type BorderWidth = number | "thin";

export type BorderSide =
  | BorderWidth
  | {
    width: BorderWidth;
    color?: Color;
    bg?: Color;
    /** Only a thin bottom side draws a style, as its underline (§7.15). */
    style?: BorderStyle;
  };

export interface OpenElement {
  directive: typeof OP_OPEN_ELEMENT;
  id: string;
  /** The element's own foreground color (§8.5). Inherited by descendants
   * that do not override it; `currentcolor` means "inherit," same as
   * omitting this field. */
  color?: Color;
  layout?: {
    width?: SizingAxis | Size;
    height?: SizingAxis | Size;
    /** Lengths may be fractions of a cell, and stay fractional until paint. */
    padding?: { left?: Length; right?: Length; top?: Length; bottom?: Length };
    gap?: Length;
    direction?: "ltr" | "ttb";
    alignX?: "left" | "center" | "right";
    alignY?: "top" | "center" | "bottom";
  };
  bg?: Color;
  cornerRadius?: { tl?: number; tr?: number; bl?: number; br?: number };
  border?: {
    /** Defaults to `currentcolor` (§8.5): the element's own resolved color. */
    color?: Color;
    bg?: Color;
    left?: BorderSide;
    right?: BorderSide;
    top?: BorderSide;
    bottom?: BorderSide;
  };
  clip?: {
    horizontal?: boolean;
    vertical?: boolean;
    /** Cells to scroll the content by on each selected axis (§7.5.1). */
    offset?: { x?: number; y?: number };
  };
  floating?: {
    x?: number;
    y?: number;
    expand?: { width?: number; height?: number };
    parent?: number;
    attachTo?: AttachTo;
    attachPoints?: { element?: AttachPoint; parent?: AttachPoint };
    pointerCaptureMode?: PointerCaptureMode;
    clipTo?: ClipTo;
    zIndex?: number;
  };
  transition?: Transition;
  cursor?: PointerShape;
}

export type AttachPoint =
  | "left-top"
  | "left-center"
  | "left-bottom"
  | "center-top"
  | "center-center"
  | "center-bottom"
  | "right-top"
  | "right-center"
  | "right-bottom";

export type AttachTo = "none" | "parent" | "element" | "root";

export type PointerCaptureMode = "capture" | "passthrough";

export type ClipTo = "none" | "attached-parent";

const ATTACH_POINT: Record<AttachPoint, number> = {
  "left-top": 0,
  "left-center": 1,
  "left-bottom": 2,
  "center-top": 3,
  "center-center": 4,
  "center-bottom": 5,
  "right-top": 6,
  "right-center": 7,
  "right-bottom": 8,
};

const ATTACH_TO: Record<AttachTo, number> = {
  none: 0,
  parent: 1,
  element: 2,
  root: 3,
};

const POINTER_CAPTURE_MODE: Record<PointerCaptureMode, number> = {
  capture: 0,
  passthrough: 1,
};

const CLIP_TO: Record<ClipTo, number> = {
  none: 0,
  "attached-parent": 1,
};

function encodeAttachPoint(value: AttachPoint | undefined): number {
  return value === undefined ? 0 : ATTACH_POINT[value];
}

function encodeAttachTo(value: AttachTo | undefined): number {
  return value === undefined ? 0 : ATTACH_TO[value];
}

function encodePointerCaptureMode(
  value: PointerCaptureMode | undefined,
): number {
  return value === undefined ? 0 : POINTER_CAPTURE_MODE[value];
}

function encodeClipTo(value: ClipTo | undefined): number {
  return value === undefined ? 0 : CLIP_TO[value];
}

export interface Text {
  directive: typeof OP_TEXT;
  content: string;
  color?: Color;
  bg?: Color;
  fontSize?: number;
  fontId?: number;
  wrap?: number;
  attrs?: number;
  caret?: number;
  underline?: UnderlineStyle;
  underlineColor?: Color;
  /**
   * Link target for this text's glyph cells (renderer-spec §7.13). Printable
   * ASCII only; percent-encode anything else.
   */
  href?: string;
}

/** The CSS `text-decoration-style` keywords (renderer-spec §7.14). */
export type UnderlineStyle = "solid" | "double" | "dotted" | "dashed" | "wavy";

/*
 * Underline style codes on the wire. 0 means absent. They are the kitty SGR 4:N subparameters, so the renderer
 * emits them as is.
 */
const UNDERLINE_STYLES: Record<UnderlineStyle, number> = {
  solid: 1,
  double: 2,
  wavy: 3,
  dotted: 4,
  dashed: 5,
};

function underlineColorWord(color: Color | undefined): number {
  return color === undefined ? CURRENT : colorWord(color);
}

/* An underline color with alpha 0 draws no underline at all (§7.14, §7.15):
 * a terminal can't draw one transparent, so it would come out opaque. */
function hidesUnderlineColor(color: Color | undefined): boolean {
  return color !== undefined && colorWord(color) === TRANSPARENT;
}

function underlineStyleCode(style: UnderlineStyle | undefined): number {
  if (style === undefined) return 0;
  let code = Object.hasOwn(UNDERLINE_STYLES, style)
    ? UNDERLINE_STYLES[style]
    : undefined;
  if (code === undefined) {
    throw new TypeError(`invalid underline style: "${style}"`);
  }
  return code;
}

interface Replay {
  directive: typeof OP_REPLAY;
  offset: number;
  length: number;
}

/** A bitmap added to a Term with `addAsset()` (graphics-spec §5). */
export interface Asset {
  readonly id: number;
  readonly width: number;
  readonly height: number;
}

/** Lengths in device pixels, measured from each edge. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** What to draw in the containing element's box (graphics-spec §6). Lengths
 * are in device pixels. */
export interface GraphicProps {
  asset: Asset;
  /** The part of the asset to draw. Defaults to all of it. */
  source?: { x: number; y: number; width: number; height: number };
  /** Cut the source into nine pieces. */
  slice?: number | Insets;
  /** Draw the middle piece too. Only with `slice`. */
  fill?: boolean;
  /** Repeat to cover the box. Defaults to true with `slice`. */
  repeat?: boolean;
  /** Offset from the top left of the box. */
  x?: number;
  y?: number;
  /** Grow the box past its edges. */
  outset?: number | Insets;
}

export interface Graphic extends GraphicProps {
  directive: typeof OP_GRAPHIC;
}

export type Op = OpenElement | Text | CloseElement | Graphic | Replay;

/*
 * Compile-time color checking (§8.5). A string literal assigned to a color
 * field must be a hex color (the type-level equivalent of
 * `#${string{3,4,6,8}}`), start with a supported color function, or be a
 * named or system color. Strings that are not literals (computed colors) and
 * values already narrowed to `#${string}` pass through; the runtime grammar
 * check in validate()/pack() is normative for them. Plain unions like
 * `HexRun<string>` would need ~16^6 union members, which TypeScript cannot
 * represent (TS2590), so hex checking runs per-character via recursion.
 */

type HexDigit =
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F";

type HexRun<S extends string, C extends readonly 0[] = []> = S extends ""
  ? (C["length"] extends 3 | 4 | 6 | 8 ? true : false)
  : S extends `${HexDigit}${infer Rest}` ? HexRun<Rest, [...C, 0]>
  : false;

type ColorFunction =
  | "rgb"
  | "rgba"
  | "hsl"
  | "hsla"
  | "hwb"
  | "lab"
  | "lch"
  | "oklab"
  | "oklch";

type NamedColor =
  | keyof typeof names
  | keyof typeof systemColors
  | "transparent"
  | "currentcolor";

type CheckedColor<T> = T extends number ? T
  : T extends string ? string extends T ? T
    : `#${string}` extends T ? T
    : T extends `#${infer Body}` ? (HexRun<Body> extends true ? T : never)
    : T extends `${string}(${string}`
      ? (Lowercase<T> extends `${ColorFunction}(${string})` ? T : never)
    : Lowercase<T> extends NamedColor ? T
    : never
  : T;

/* Applies CheckedColor to the color fields only; other fields pass through. */
type CheckedColors<T> = {
  [K in keyof T]: K extends "bg" | "color" | "underlineColor"
    ? CheckedColor<T[K]>
    : T[K] extends object ? CheckedColors<T[K]>
    : T[K];
};

export function open<
  P extends Omit<OpenElement, "directive" | "id"> = Omit<
    OpenElement,
    "directive" | "id"
  >,
>(
  id: string,
  props: P & NoInfer<CheckedColors<P>> = {} as P & NoInfer<CheckedColors<P>>,
): OpenElement {
  return { directive: OP_OPEN_ELEMENT, id, ...props };
}

export function text<
  P extends Omit<Text, "directive" | "content"> = Omit<
    Text,
    "directive" | "content"
  >,
>(
  content: string,
  props: P & NoInfer<CheckedColors<P>> = {} as P & NoInfer<CheckedColors<P>>,
): Text {
  return { directive: OP_TEXT, content, ...props };
}

/** Draw part of an asset in the element that contains this directive
 * (graphics-spec §6). */
export function graphic(props: GraphicProps): Graphic {
  return { directive: OP_GRAPHIC, ...props };
}

export function close(): CloseElement {
  return { directive: OP_CLOSE_ELEMENT };
}

const TP_X = 1;
const TP_Y = 2;
const TP_WIDTH = 4;
const TP_HEIGHT = 8;
const TP_BG = 16;
const TP_OVERLAY = 32;
const TP_BORDER_COLOR = 128;
const TP_BORDER_WIDTH = 256;

const TP_POSITION = TP_X | TP_Y;
const TP_SIZE = TP_WIDTH | TP_HEIGHT;
const TP_ALL = TP_X | TP_Y | TP_WIDTH | TP_HEIGHT |
  TP_BG | TP_OVERLAY | TP_BORDER_COLOR | TP_BORDER_WIDTH;

function propertyMask(name: TransitionProperty): number {
  switch (name) {
    case "x":
      return TP_X;
    case "y":
      return TP_Y;
    case "position":
      return TP_POSITION;
    case "width":
      return TP_WIDTH;
    case "height":
      return TP_HEIGHT;
    case "size":
      return TP_SIZE;
    case "bg":
      return TP_BG;
    case "overlay":
      return TP_OVERLAY;
    case "borderColor":
      return TP_BORDER_COLOR;
    case "borderWidth":
      return TP_BORDER_WIDTH;
    case "all":
      return TP_ALL;
  }
}

const EASING_LINEAR = 0;
const EASING_EASE_IN = 1;
const EASING_EASE_OUT = 2;
const EASING_EASE_IN_OUT = 3;

function easingByte(easing: Easing): number {
  switch (easing) {
    case "linear":
      return EASING_LINEAR;
    case "easeIn":
      return EASING_EASE_IN;
    case "easeOut":
      return EASING_EASE_OUT;
    case "easeInOut":
      return EASING_EASE_IN_OUT;
  }
}
