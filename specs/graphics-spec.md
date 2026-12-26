# Clayterm Graphics Specification

**Version:** 0.2 (draft) **Status:** Proposed.

## 1. Purpose

This specification defines how a Term draws bitmaps through the Kitty graphics
protocol. It has two parts:

- **Assets** are bitmaps a Term uploads once and reuses.
- **Graphics** are directives that draw part of an asset in an element's box, at
  device pixel precision.

Borders, corners, gradients, shadows, tiled backgrounds, sprites, images and
moving boxes are all built from these two parts.

This is a companion to the [Renderer Specification](renderer-spec.md). It reads
`kittyGraphics` and `cellSize` from the capabilities defined by the
[Terminfo Specification](terminfo-spec.md).

## 2. Scope

In scope: assets, the `graphic()` directive, slicing and tiling, paint order,
protocol output, cleanup, capacity and errors.

Out of scope:

- Producing pixels. Decoding files and rasterizing gradients, borders or shadows
  belong to the caller or to a companion specification.
- How much layout space a border takes, and when a consumer switches between
  glyphs and pixels.
- Fallbacks. A consumer decides what its element looks like without graphics.
- Scaling by the terminal, Unicode placeholders, protocol animation, Sixel and
  iTerm2 images.

## 3. Terminology

**Device pixel.** One pixel of the terminal's cell grid, as measured by
`cellSize`. Every length in this specification is in device pixels.

**Pixel box.** An element's layout box in device pixels: each edge, in
fractional cells, multiplied by the cell size and rounded to the nearest
integer. Edges are rounded rather than sizes, so adjacent boxes share an edge.

**Available.** Graphics are available when `kittyGraphics` is true and
`cellSize` is known.

**Placement.** One crop of one asset shown by the terminal at one position.

## 4. Invariants

_This section is normative._

- **GR-1.** The renderer performs no IO. Assets and graphics reach the terminal
  only through the bytes `render()` returns.
- **GR-2.** The terminal never scales a bitmap. A placement is always as large
  as its crop.
- **GR-3.** Availability never changes layout. A frame has the same layout with
  and without graphics.
- **GR-4.** An unchanged placement emits no bytes, and an asset is not uploaded
  again while the Term keeps it in the terminal (§5.1).
- **GR-5.** Every graphics command suppresses the terminal's reply (`q=2`).
- **GR-6.** The renderer deletes only the images and placements it created.

## 5. Assets

_This section is normative._

```ts
interface Bitmap {
  width: number;
  height: number;
  /** Straight-alpha RGBA, 8 bits per channel, rows from top to bottom. */
  pixels: Uint8Array;
  /** Set when `pixels` holds those rows as a zlib stream, or a whole PNG file. */
  encoding?: "deflate" | "png";
}

interface Asset {
  readonly id: number;
  readonly width: number;
  readonly height: number;
}

interface Term {
  addAsset(bitmap: Bitmap): Asset;
  removeAsset(asset: Asset): void;
}
```

`addAsset()` copies the bytes into the Term and returns a handle. The Term
assigns the id, so independent consumers cannot collide. Ids are also the
terminal's image ids, which every program drawing on that terminal shares, and
sending an id again replaces that image. So each Term numbers its assets from a
random start between 1 and 2^32 − 1, counting up and skipping 0. It emits
nothing: the upload happens in the first render that draws the asset.

An asset is immutable. To change pixels, a caller adds a new asset, draws it,
and removes the old one.

`removeAsset()` releases the copy. The next render deletes the terminal's image
and its placements. Removing an asset twice, or an asset from another Term, has
no effect.

The Term stores and uploads the bytes as given, and neither encodes nor decodes
them. An encoded bitmap saves memory in the Term and output, but not memory in
the terminal, which stores decoded pixels. A PNG's dimensions must match `width`
and `height`.

### 5.1 Memory

An asset can occupy memory in two places, and each has its own limit.

| Where        | What is stored                             | Limit                           | When it is full                             |
| ------------ | ------------------------------------------ | ------------------------------- | ------------------------------------------- |
| The Term     | The bytes passed to `addAsset()`           | `assetBytes`, 32 MiB by default | `addAsset()` throws                         |
| The terminal | Decoded pixels, `width * height * 4` bytes | 128 MiB per Term                | The least recently drawn assets are deleted |

**In the Term.** An asset stays until the caller removes it. The Term never
evicts one, because a handle the caller holds must stay valid.
`createTerm({
assetBytes })` sets the limit, an integer from 0 to 2^32 − 1. Any
other value throws a `RangeError`. Space from removed assets is reused, but
WebAssembly memory does not shrink, so a Term keeps its peak size until it is
collected. A Term without assets reserves no storage for them.

**In the terminal.** The Term counts the decoded size of every image it has
uploaded. When a frame would pass the limit, the render deletes images the frame
does not draw, starting with the one drawn longest ago. The asset itself stays
in the Term, and is uploaded again when next drawn. A graphic that would pass
the limit even so is not drawn, and the render reports `GRAPHICS_CAPACITY`.

The limit is below what terminals allow, so the terminal does not evict images
by itself. The Term could not detect that, because replies are suppressed
(GR-5).

**Losing the screen.** Like cell diffing, uploads assume that the screen a Term
draws on is not changed by anyone else. Clearing the whole screen, resetting the
terminal or switching screen buffers removes images. A caller that does so after
the first render must create a new Term.

## 6. The `graphic()` directive

_This section is normative._

```ts
interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface GraphicProps {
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

function graphic(props: GraphicProps): Graphic;
```

`graphic()` is a void directive. It draws in the pixel box of the element that
contains it, takes no space in layout, is not a pointer target and has no
children.

```ts
open("card", { layout: { width: fixed(30), height: fixed(6) } }),
graphic({ asset: shadow, slice: 60, outset: 20 }),
graphic({ asset: gradient, repeat: true }),
graphic({ asset: border, slice: 13 }),
text("hello"),
close(),
```

When graphics are unavailable, a `graphic()` draws nothing.

The **target** is the containing pixel box, grown by `outset` and then moved by
`x` and `y`.

### 6.1 Without `slice`

The source is drawn once at the target's top left. With `repeat`, copies cover
the target in both directions. Drawing is cropped to the target in both cases.

### 6.2 With `slice`

The insets cut the source into four corners, four edges and a middle.

- Each corner is drawn once, against its corner of the target.
- Each edge fills the space between two corners. It starts at the left or top
  and repeats along its length. Without `repeat` it is drawn once.
- The middle is drawn only with `fill`, and repeats in both directions.
- The last copy of a repeated piece is cropped.

When the target is smaller than two opposite corners, each corner is cropped on
its inner side, in proportion to its inset, until the two meet.

### 6.3 Clipping

A graphic is clipped by the clip regions that apply to its containing element
(renderer-spec §7.5), in device pixels. `outset` does not escape a clip region.

## 7. Paint order

_This section is normative._

A graphic paints in directive order, like any other content: over what comes
before it and under what comes after it. Transparent pixels show what is beneath
them.

Two limits follow from how terminals combine images and cells:

- Where a graphic covers a glyph painted before it, the whole glyph is beneath
  the graphic, including the parts its transparent pixels show.
- Content painted after a graphic hides it by whole cells. Where only the glyph
  is painted and no background, the graphic stays visible around the glyph,
  unless the graphic also covers an earlier glyph in its box. Then the later
  cell hides it completely.

A translucent background painted after a graphic hides it like any other
background. It composites over the cell colors beneath the graphic
(renderer-spec §7.16), not over the graphic's pixels. A background that §7.16
leaves out of the cell does not hide the graphic: one with alpha 0, or one with
`α < 128` over a color the renderer does not know.

## 8. Output

_This section is normative._

A frame's graphics output is ordered as follows:

1. Uploads for assets drawn for the first time.
2. The ordinary cell output.
3. New and changed placements, each preceded by a cursor move.
4. Deletion of placements the frame no longer draws.
5. Deletion of removed assets, and of images over the terminal limit.

Deletion comes last, so a replacement is on screen before what it replaces goes
away. The final cursor state is the one renderer-spec §7.6 requires. With
`syncOutput`, all of it is inside the synchronized update.

- **Uploads** send the stored bytes in chunks of at most 4096 base64 characters:
  `f=32` for rows, `f=32,o=z` for deflated rows and `f=100` for a PNG.
- **Placements** are positioned by a cell and an offset within that cell (`X`,
  `Y`), and cropped with `x`, `y`, `w` and `h`. They set `C=1` and never set `c`
  or `r`.
- **Placement identity** is stable between frames, so a moved or resized piece
  replaces itself.

Writing or erasing text does not remove an image, so a cell write never causes a
placement to be sent again.

### 8.1 Resize and capability changes

- After a resize, the next render deletes the Term's placements and draws all of
  them again. Uploaded assets are kept.
- When `cellSize` changes, pixel boxes are recomputed in the next render.
- When graphics stop being available, the next render deletes the Term's images.
  If they become available again, assets are uploaded when next drawn.

### 8.2 Line mode

A line-mode render draws no graphics and leaves existing ones untouched.

## 9. Capacity and errors

_This section is normative._

`addAsset()` throws a `RangeError`, and changes nothing, when:

- `width` or `height` is not a positive integer
- `pixels` has no `encoding` and is not exactly `width * height * 4` bytes
- the stored bytes would pass `assetBytes`

It throws a `TypeError`, and changes nothing, when `pixels` is not a
`Uint8Array` or `encoding` is neither `"deflate"` nor `"png"`.

A frame holds at most 1024 placements. A graphic whose pieces do not all fit is
not drawn at all, and the render reports `GRAPHICS_CAPACITY` in its errors.

A graphic that uses a removed asset is not drawn, and the render reports
`GRAPHICS_ASSET`.

A `source` or `slice` that reaches outside the asset is invalid input and fails
validation, and so does a graphic whose asset came from another Term. Without
validation, a graphic whose `source` or `slice` reaches outside the asset the
Term stores under its id is not drawn, and the render reports `GRAPHICS_ASSET`.

`x` and `y` are integers from −2^24 to 2^24, and each side of `outset` is an
integer from 0 to 2^24. Values outside those ranges fail validation, and are
clamped to them without validation.

## 10. Testing

Tests assert on the graphics commands in `render()` output, decoded into
uploads, placements and deletions. They cover:

- slicing and tiling at exact, off-grid, shorter and longer sizes, including a
  target smaller than its corners
- a one-pixel move or growth sending only placements
- an unchanged frame sending nothing
- paint order against earlier and later backgrounds and glyphs
- clipping on every side
- removal, resize, and losing and regaining availability
- deleting the least recently drawn image at the limit, and uploading it again
- each error in §9

## 11. Implementation notes

_This section is not normative._

Kitty offers three depths, and the renderer picks the lowest one that gives the
order in §7:

| What is already painted under the graphic | Depth             | Later cells that must cut a hole |
| ----------------------------------------- | ----------------- | -------------------------------- |
| Only default backgrounds, no glyphs       | Below backgrounds | None                             |
| A background, no glyphs                   | Below text        | Those with a background          |
| A glyph                                   | Above text        | All                              |

Below backgrounds means `z` under −1,073,741,824. A hole is made by splitting a
placement into crops around it, which native-size drawing makes exact.

Slicing, tiling, clipping and diffing belong in C, next to the box geometry they
need.

Kitty and Ghostty each allow 320 MB of decoded images per screen buffer by
default. Deletion follows upload within a frame, so a Term can briefly hold
twice its limit, which still fits. A user can configure a lower limit in
Ghostty, which the Term cannot see.

The Term does not look for duplicate bitmaps. A consumer that generates pixels,
such as a gradient, caches its assets by the inputs that affect them and removes
those it stops drawing.

Ids are unique within a Term. Two Terms drawing on the same screen would reuse
each other's ids, which is not supported.

## 12. Changes to other specifications

- Renderer spec §4.3: the retained state includes assets and the previous
  frame's placements.
- Renderer spec §7.6: frames with graphics may contain cursor moves.
- Renderer spec §7.8: lists Kitty graphics as a capability consumer.
- Renderer spec §8: adds `assetBytes`, `addAsset()`, `removeAsset()` and
  `graphic()`.
- Renderer spec §12.3: adds the two error codes.
