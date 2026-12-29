import { FormatRegistry, Type } from "@sinclair/typebox";
import { TypeCompiler } from "@sinclair/typebox/compiler";
import { resolveColor } from "./color.ts";
import {
  isLength,
  type Length,
  parsePercentage,
  type Size,
  toCells,
} from "./length.ts";
import type { Graphic, Op } from "./ops.ts";
import { POINTER_SHAPES } from "./pointer-shape.ts";
import { ownsAsset } from "./term-native.ts";
import type { RenderInfo, RenderOptions, RenderResult, Term } from "./term.ts";

/* ── Range helpers (match bit-packing in pack()) ──────────────────── */

const u8 = Type.Integer({ minimum: 0, maximum: 255 });
const i16 = Type.Integer({ minimum: -32768, maximum: 32767 });

/* RGBA color packed as (a << 24 | r << 16 | g << 8 | b). When alpha >= 128,
 * bit 31 is set and JavaScript interprets the value as a negative int32.
 * Accept both signed and unsigned representations of the same bit pattern. */
const rgba = Type.Integer({ minimum: -0x80000000, maximum: 0xFFFFFFFF });

/* §8.5 CSS color string, checked by the same resolver the packer uses. */
FormatRegistry.Set("css-color", (value) => resolveColor(value) !== undefined);
const cssColor = Type.String({ format: "css-color" });

/* A §8.5 color value: packed ARGB number or a CSS color string. */
const color = Type.Union([rgba, cssColor]);

/* A cell count, or a CSS length string (§8.4.1). */
FormatRegistry.Set("css-length", isLength);
FormatRegistry.Set(
  "css-inset",
  (value) => isLength(value) && toCells(value as Length, "x") >= 0,
);
FormatRegistry.Set(
  "css-size",
  (value) =>
    value === "fit-content" || isLength(value) ||
    parsePercentage(value) !== undefined,
);
const length = Type.Unsafe<Length>(Type.Union([
  Type.Number({ minimum: 0 }),
  Type.String({ format: "css-inset" }),
]));
const bound = Type.Unsafe<Length>(Type.Union([
  Type.Number(),
  Type.String({ format: "css-length" }),
]));
const size = Type.Unsafe<Size>(Type.String({ format: "css-size" }));

/* ── Sizing axis (discriminated union) ────────────────────────────── */

const Fit = Type.Object({
  type: Type.Literal("fit"),
  min: Type.Optional(bound),
  max: Type.Optional(bound),
});

const Grow = Type.Object({
  type: Type.Literal("grow"),
  min: Type.Optional(bound),
  max: Type.Optional(bound),
});

const Percent = Type.Object({
  type: Type.Literal("percent"),
  value: Type.Number(),
});

const Fixed = Type.Object({
  type: Type.Literal("fixed"),
  value: bound,
});

const SizingAxis = Type.Union([
  Fit,
  Grow,
  Percent,
  Fixed,
  size,
]);

/* ── Sub-objects ──────────────────────────────────────────────────── */

const Padding = Type.Object({
  left: Type.Optional(length),
  right: Type.Optional(length),
  top: Type.Optional(length),
  bottom: Type.Optional(length),
});

const Layout = Type.Object({
  width: Type.Optional(SizingAxis),
  height: Type.Optional(SizingAxis),
  padding: Type.Optional(Padding),
  gap: Type.Optional(length),
  direction: Type.Optional(
    Type.Union([Type.Literal("ltr"), Type.Literal("ttb")]),
  ),
  alignX: Type.Optional(
    Type.Union([
      Type.Literal("left"),
      Type.Literal("center"),
      Type.Literal("right"),
    ]),
  ),
  alignY: Type.Optional(
    Type.Union([
      Type.Literal("top"),
      Type.Literal("center"),
      Type.Literal("bottom"),
    ]),
  ),
});

const CornerRadius = Type.Object({
  tl: Type.Optional(u8),
  tr: Type.Optional(u8),
  bl: Type.Optional(u8),
  br: Type.Optional(u8),
});

const UnderlineStyle = Type.Union([
  Type.Literal("solid"),
  Type.Literal("double"),
  Type.Literal("dotted"),
  Type.Literal("dashed"),
  Type.Literal("wavy"),
]);

const BorderWidth = Type.Union([u8, Type.Literal("thin")]);

/* A border side's style. Only a thin bottom side draws one, as its underline
 * (§7.15), so it takes the underline styles; every other side draws solid. */
const BorderStyle = UnderlineStyle;

const BorderSide = Type.Union([
  BorderWidth,
  Type.Object({
    width: BorderWidth,
    color: Type.Optional(color),
    bg: Type.Optional(color),
    style: Type.Optional(BorderStyle),
  }),
]);

const Border = Type.Object({
  color: Type.Optional(color),
  bg: Type.Optional(color),
  left: Type.Optional(BorderSide),
  right: Type.Optional(BorderSide),
  top: Type.Optional(BorderSide),
  bottom: Type.Optional(BorderSide),
});

const Clip = Type.Object({
  horizontal: Type.Optional(Type.Boolean()),
  vertical: Type.Optional(Type.Boolean()),
  offset: Type.Optional(Type.Object({
    x: Type.Optional(Type.Number()),
    y: Type.Optional(Type.Number()),
  })),
});

const AttachPoint = Type.Union([
  Type.Literal("left-top"),
  Type.Literal("left-center"),
  Type.Literal("left-bottom"),
  Type.Literal("center-top"),
  Type.Literal("center-center"),
  Type.Literal("center-bottom"),
  Type.Literal("right-top"),
  Type.Literal("right-center"),
  Type.Literal("right-bottom"),
]);

const AttachTo = Type.Union([
  Type.Literal("none"),
  Type.Literal("parent"),
  Type.Literal("element"),
  Type.Literal("root"),
]);

const PointerCaptureMode = Type.Union([
  Type.Literal("capture"),
  Type.Literal("passthrough"),
]);

const ClipTo = Type.Union([
  Type.Literal("none"),
  Type.Literal("attached-parent"),
]);

const Floating = Type.Object({
  x: Type.Optional(Type.Number()),
  y: Type.Optional(Type.Number()),
  expand: Type.Optional(Type.Object({
    width: Type.Optional(Type.Number()),
    height: Type.Optional(Type.Number()),
  })),
  parent: Type.Optional(Type.Integer({ minimum: 0 })),
  attachTo: Type.Optional(AttachTo),
  attachPoints: Type.Optional(Type.Object({
    element: Type.Optional(AttachPoint),
    parent: Type.Optional(AttachPoint),
  })),
  pointerCaptureMode: Type.Optional(PointerCaptureMode),
  clipTo: Type.Optional(ClipTo),
  zIndex: Type.Optional(i16),
});

const TransitionProperty = Type.Union([
  Type.Literal("x"),
  Type.Literal("y"),
  Type.Literal("position"),
  Type.Literal("width"),
  Type.Literal("height"),
  Type.Literal("size"),
  Type.Literal("bg"),
  Type.Literal("overlay"),
  Type.Literal("borderColor"),
  Type.Literal("borderWidth"),
  Type.Literal("all"),
]);

const Easing = Type.Union([
  Type.Literal("linear"),
  Type.Literal("easeIn"),
  Type.Literal("easeOut"),
  Type.Literal("easeInOut"),
]);

const Transition = Type.Object({
  duration: Type.Number({ minimum: 0 }),
  easing: Type.Optional(Easing),
  properties: Type.Array(TransitionProperty),
  interactive: Type.Optional(Type.Boolean()),
});

const PointerShape = Type.Union(POINTER_SHAPES.map((s) => Type.Literal(s)));

/* ── Op types (discriminated on `directive`) ──────────────────────── */

const CloseElement = Type.Object({ directive: Type.Literal(0x04) });

const OpenElement = Type.Object({
  directive: Type.Literal(0x02),
  id: Type.String(),
  color: Type.Optional(color),
  layout: Type.Optional(Layout),
  bg: Type.Optional(color),
  cornerRadius: Type.Optional(CornerRadius),
  border: Type.Optional(Border),
  clip: Type.Optional(Clip),
  floating: Type.Optional(Floating),
  transition: Type.Optional(Transition),
  cursor: Type.Optional(PointerShape),
});

const TextOp = Type.Object({
  directive: Type.Literal(0x03),
  content: Type.String(),
  color: Type.Optional(color),
  bg: Type.Optional(color),
  fontSize: Type.Optional(u8),
  fontId: Type.Optional(u8),
  wrap: Type.Optional(u8),
  attrs: Type.Optional(u8),
  href: Type.Optional(Type.String()),
  underline: Type.Optional(UnderlineStyle),
  underlineColor: Type.Optional(color),
});

const Replay = Type.Object({
  directive: Type.Literal(0x05),
  offset: Type.Integer({ minimum: 0, maximum: 0xFFFFFFFF, multipleOf: 4 }),
  length: Type.Integer({ minimum: 4, maximum: 0xFFFFFFFF, multipleOf: 4 }),
});

/* Lengths in device pixels, packed as 32-bit integers (graphics-spec 9). */
const offset = Type.Integer({ minimum: -0x1000000, maximum: 0x1000000 });
const spread = Type.Integer({ minimum: 0, maximum: 0x1000000 });
const extent = Type.Integer({ minimum: 0, maximum: 0x7FFFFFFF });
const pixels = Type.Integer({ minimum: 1, maximum: 0x7FFFFFFF });

const insets = (side: typeof extent) =>
  Type.Union([
    side,
    Type.Object({ top: side, right: side, bottom: side, left: side }),
  ]);

const GraphicOp = Type.Object({
  directive: Type.Literal(0x07),
  asset: Type.Object({
    id: Type.Integer({ minimum: 1, maximum: 0xFFFFFFFF }),
    width: pixels,
    height: pixels,
  }),
  source: Type.Optional(
    Type.Object({ x: extent, y: extent, width: pixels, height: pixels }),
  ),
  slice: Type.Optional(insets(extent)),
  fill: Type.Optional(Type.Boolean()),
  repeat: Type.Optional(Type.Boolean()),
  x: Type.Optional(offset),
  y: Type.Optional(offset),
  outset: Type.Optional(insets(spread)),
});

const Ops = Type.Array(
  Type.Union([OpenElement, TextOp, CloseElement, GraphicOp, Replay]),
);

/* ── Compiled validator ───────────────────────────────────────────── */

const compiled = TypeCompiler.Compile(Ops);

function hasBalancedElements(ops: Op[]): boolean {
  let depth = 0;
  for (let op of ops) {
    if (op.directive === 0x02) {
      depth++;
    } else if (op.directive === 0x04) {
      if (depth === 0) return false;
      depth--;
    }
  }
  return depth === 0;
}

/* Whether a graphic's source and slice stay inside its asset. */
function fitsAsset({ asset, source, slice = 0 }: Graphic): boolean {
  let { x, y, width, height } = source ?? { x: 0, y: 0, ...asset };
  let { top, right, bottom, left } = typeof slice === "number"
    ? { top: slice, right: slice, bottom: slice, left: slice }
    : slice;
  return x + width <= asset.width && y + height <= asset.height &&
    left + right <= width && top + bottom <= height;
}

function graphicsFit(ops: Op[]): boolean {
  return ops.every((op) => op.directive !== 0x07 || fitsAsset(op));
}

export function validate(ops: unknown): ops is Op[] {
  return compiled.Check(ops) && hasBalancedElements(ops) && graphicsFit(ops);
}

export function assert(ops: unknown): asserts ops is Op[] {
  if (!compiled.Check(ops)) {
    let errors = [...compiled.Errors(ops)];
    let msg = errors
      .slice(0, 5)
      .map((e) => `${e.path}: ${e.message}`)
      .join("\n");
    throw new TypeError(`Invalid ops:\n${msg}`);
  }
  if (!hasBalancedElements(ops)) {
    throw new TypeError("Invalid ops: unbalanced open()/close() directives.");
  }
  if (!graphicsFit(ops)) {
    throw new TypeError(
      "Invalid ops: a graphic's source or slice reaches outside its asset.",
    );
  }
}

/* ── Term wrapper ─────────────────────────────────────────────────── */

// Present only on replays obtained through validated(). The source lookup
// retires when another render completes, even through another Term reference.
const replayFrame = Symbol("replay frame");

interface ReplayFrame {
  info: RenderInfo;
  lookup: RenderInfo["get"];
}

export function validated(term: Term): Term {
  let owns: ((asset: unknown) => boolean) | undefined = Reflect.get(
    term,
    ownsAsset,
  );
  let checked: Term = {
    get capabilities() {
      return term.capabilities;
    },
    render(ops: Op[], options?: RenderOptions): RenderResult {
      assert(ops);
      for (let op of ops) {
        if (op.directive !== 0x05) continue;
        let frame: ReplayFrame | undefined = Reflect.get(op, replayFrame);
        if (!frame || frame.info.get !== frame.lookup) {
          throw new TypeError(
            "Replay is not from the latest completed render. " +
              "Obtain a fresh replay from the latest result.info.get(id).",
          );
        }
      }

      for (let op of ops) {
        if (op.directive === 0x07 && owns && !owns(op.asset)) {
          throw new TypeError("Graphic asset was not added to this Term.");
        }
      }

      let result = term.render(ops, options);
      let source = result.info;
      let frame: ReplayFrame = { info: source, lookup: source.get };
      result.info = {
        get(id) {
          let element = source.get(id);
          if (!element) return undefined;
          return {
            bounds: element.bounds,
            // Preserve the original source if validators are nested.
            replay: replayFrame in element.replay
              ? element.replay
              : { ...element.replay, [replayFrame]: frame },
          };
        },
        at(x, y) {
          return source.at(x, y);
        },
      };
      return result;
    },
    update(events) {
      term.update(events);
    },
    addAsset(bitmap) {
      return term.addAsset(bitmap);
    },
    removeAsset(asset) {
      term.removeAsset(asset);
    },
  };
  Object.defineProperty(checked, ownsAsset, { value: owns });
  return checked;
}
