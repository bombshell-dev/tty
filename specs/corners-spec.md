# Clayterm Border and Corner Rendering Specification

**Version:** 0.3 (draft) **Status:** Proposed.

---

## 1. Purpose

This specification defines how an element's border and corners render when their
sizes are CSS lengths: the space a border side takes, the `cornerShape`
property, the shape of a corner, and the two ways to draw it.

- The **pixel tier** draws the border and corners as a bitmap through the
  [Graphics Specification](graphics-spec.md).
- The **cell tier** approximates them with glyphs.

It is the companion specification graphics-spec §2 leaves borders to. Lengths
are those of the [Renderer Specification](renderer-spec.md) §8.4.1, where a cell
is 8 CSS px wide and 16 CSS px tall.

## 2. Scope

In scope: border widths and corner radii given as lengths, `cornerShape`, the
layout space of a border, the choice of tier, corner geometry, and both tiers.

Out of scope:

- Borders and radii given as numbers. They keep the meaning renderer-spec §12.2
  gives them (§4.2).
- Transitions on corner radius or shape (transitions-spec §13.4).
- Shadows, gradients, outlines, dashed and dotted borders, elliptical radii (CSS
  `a / b`), and percentage radii.
- Whether an element's size includes its border and padding.
- Clipping an element's children to its rounded corners.

## 3. Terminology

**Device pixel.** One pixel of the terminal's cell grid, as measured by
`cellSize`.

**Border box.** The cells an element covers (renderer-spec §7.11). Its border
and its background both end on them.

**Thin side.** A side of width `"thin"` (renderer-spec §7.15). A length is never
thin, however small.

**Border cells.** The whole cells a border side is drawn in (§4.3).

**Inset.** The distance from an element's edge to its content on one side: the
space layout keeps for that side's border and padding (§4.3).

**Corner region.** The block of cells a corner is drawn in, at the corner of the
border box (§5.6).

**Edge run.** The cells along one border side between its two corner regions.

**Fill.** The element's background. A background with alpha 0 is no fill.

## 4. Directive properties

_This section is normative._

### 4.1 Shape

```ts
type CornerShape =
  | "round"
  | "squircle"
  | "bevel"
  | "scoop"
  | "notch"
  | "square"
  | Superellipse;

interface Superellipse {
  type: "superellipse";
  k: number;
}

function superellipse(k: number): Superellipse;

type BorderWidth = number | "thin" | Length;

interface OpenProps {
  cornerRadius?: { tl?: Length; tr?: Length; bl?: Length; br?: Length };
  cornerShape?: {
    tl?: CornerShape;
    tr?: CornerShape;
    bl?: CornerShape;
    br?: CornerShape;
  };
}
```

`cornerShape` follows CSS `corner-shape`. Each keyword is a superellipse
parameter `k`:

| Keyword    | `k`         |
| ---------- | ----------- |
| `round`    | `1`         |
| `squircle` | `2`         |
| `bevel`    | `0`         |
| `scoop`    | `-1`        |
| `notch`    | `-Infinity` |
| `square`   | `Infinity`  |

An omitted corner, or an omitted `cornerShape`, is `round`. A corner whose
radius is 0 or omitted is square whatever its shape.

### 4.2 Lengths and numbers

A border width or a radius given as a length string is a number of CSS px. A
radius has the same number of px on both axes, so `"1ch"` and `"8px"` are the
same radius.

A number is a count of cells. An element with a border width or radius that is a
nonzero number draws as renderer-spec §12.2 describes, with glyphs only, and its
`cornerShape` has no effect. The rest of this specification applies to elements
without one.

### 4.3 Layout space

The border cells of a side are:

| Side width                  | Left or right side | Top or bottom side |
| --------------------------- | ------------------ | ------------------ |
| 0                           | none               | none               |
| A length `w` greater than 0 | `⌈w / 8⌉` columns  | `⌈w / 16⌉` rows    |
| `"thin"`                    | 1 column           | none               |

A side given as a length therefore draws in at least one whole cell. Padding
shares that cell when there is any. With `w` and the side's padding `p` in cells
along the side's axis, and `n` its border cells, the inset is:

```
inset = max(n, w + p)
```

| Left border | Left padding | Border cells | Inset in columns |
| ----------- | ------------ | ------------ | ---------------- |
| `1px`       | 0            | 1            | 1                |
| `1px`       | `4px`        | 1            | 1                |
| `1px`       | `8px`        | 1            | 1.125            |
| `8px`       | `8px`        | 1            | 2                |

The inset is not rounded. Layout runs on the fraction, and paint resolves it
like any other (renderer-spec §7.11), so a box at a whole column with an inset
of 1.125 starts its text in its second column. Because the inset is never less
than the border cells, content that fits its box never covers them.

> **Open.** Sharing padding is decided for left and right sides. That top and
> bottom sides follow the same rule awaits confirmation.

A thin side does not share padding: its cell, if it takes one, adds to the
padding, as a numeric width does (renderer-spec §12.2). A thin top or bottom
side draws in the element's first or last row, which its content shares
(renderer-spec §7.15).

This section applies to every side given as a length, including in an element
that §4.2 draws with glyphs only. Insets are the same in every terminal and at
either tier, so nothing moves when `cellSize` is reported.

### 4.4 Device pixels

At the pixel tier, with `cw × ch` the terminal's `cellSize`, one CSS px is
`ch / 16` device pixels on both axes, so a side has the same thickness all the
way around and a circle stays a circle.

- A side of width `w`, 1 for a thin side, is `T = max(1, ⌊w · ch / 16⌋)` device
  pixels, as CSS rounds border widths. A cell may be narrower than `ch / 2`, so
  `T` is at most the depth of the side's border cells in device pixels, or one
  cell for a side that has none.
- A radius `r` is `R = r · ch / 16` device pixels.

### 4.5 Validation

- A border width or radius given as a length MUST NOT be negative.
- Each `cornerShape` value MUST be a keyword of §4.1 or a `Superellipse` whose
  `k` is a number that is not `NaN`. `k` may be `Infinity` or `-Infinity`.
- Finite `k` is clamped to `[-15, 15]` and rounded to the nearest multiple of
  `1/8`.

## 5. Geometry

_This section is normative._

Lengths in this section are in device pixels at the pixel tier. The cell tier
uses the same geometry in CSS px (§7). A corner is described as the top-left
one, and the others mirror it. `Tv` and `Th` are the widths of the corner's
vertical and horizontal sides, and `Cv` and `Ch` the depths of their border
cells in columns and rows. Each is 0 for a side that is not enabled.

### 5.1 Corner kinds

Each corner is one of:

- **bordered**: both adjacent sides are enabled;
- **straight**: one adjacent side is enabled. The corner is square, and the side
  continues to the element's end;
- **unbordered**: neither adjacent side is enabled.

A **rounded corner** is a bordered corner, or an unbordered corner of an element
with a fill, whose radius after §5.2 is greater than 0 and whose `k` is not
`Infinity`.

### 5.2 Radius clamping

The radius of a straight corner is 0. When the radii along one side of the
border box would overlap, every radius of the element scales by the same factor,
as in CSS. For a side of length `L` whose corners have radii `Ra` and `Rb`, the
factor is `f = min(1, L / (Ra + Rb))`, taken over the sides with `Ra + Rb > 0`.

### 5.3 The curve

Let `n = 2^|k|`. A curve has a center and semi-axes `(sx, sy)`. A point at
offset `(dx, dy) ≥ 0` from the center toward the corner, normalized to
`(u, v) = (dx / sx, dy / sy)`, is **inside** the curve when:

- `k > 0` (convex): `u^n + v^n ≤ 1`
- `k < 0` (concave): `u ≤ 1`, `v ≤ 1`, and `(1 − u)^n + (1 − v)^n ≥ 1`
- `k = 0` (bevel): `u + v ≤ 1`
- `k = Infinity` (square): `u ≤ 1` and `v ≤ 1`
- `k = -Infinity` (notch): `u ≤ 1`, `v ≤ 1`, and `u = 0` or `v = 0`

Offsets are clamped at zero, so points past the curve's center along an axis
fall on the straight edge. A semi-axis of 0 makes a square corner at the center.

### 5.4 Areas

- **Outer area.** Inside the element's edge: the curve with center `(R, R)` and
  semi-axes `(R, R)`.
- **Stroke.** For a bordered corner, the outer area less its erosion by an
  ellipse with semi-axes `(Tv, Th)`. The stroke is flush with the element's edge
  and keeps its width along any curve and at the steps of a notch. An
  implementation MAY approximate the ellipse with at least eight directions.
- **Padding area.** For a bordered corner, inside the inner edge of the border
  cells: the curve with semi-axes
  `(sx, sy) = (max(0, R − Cv · cw), max(0, R − Ch · ch))` and center
  `(Cv · cw + sx, Ch · ch + sy)`.
- **Band.** The outer area outside the padding area. The stroke covers part of
  it.

### 5.5 Colors

Colors composite source-over, from back to front:

1. The fill, over the outer area.
2. The side's border background, over the band.
3. The side's border color, over the stroke.

A corner takes the colors of its horizontal side (renderer-spec §12.2). The
border background of a thin side has no effect (renderer-spec §7.15). Outside
the outer area, whatever is beneath the element shows.

### 5.6 Corner regions

A corner region is `max(Cv, ⌈Ex / cw⌉)` columns by `max(Ch, ⌈Ey / ch⌉)` rows. A
bordered corner with `k ≤ 0` has `Ex = R + Tv` and `Ey = R + Th`, because the
inner edge of its stroke reaches past `R`. Every other corner has `Ex = Ey = R`.

Where two corner regions along a side of length `L` overlap, they meet at
`Ea + (L − Ea − Eb) / 2` from the first corner, `Ea` and `Eb` being their
extents along the side.

## 6. Pixel tier

_This section is normative._

### 6.1 When it applies

An element draws at the pixel tier when all of these hold, and at the cell tier
otherwise:

1. It has a rounded corner, or a side heavier than `light` (§7.1).
2. Graphics are available (graphics-spec §3) and the render is not in line mode.
3. The renderer knows the RGB value of every color it draws. A terminal default
   or palette color is known once the theme reports it (renderer-spec §7.16).
   When one of the colors is translucent, the terminal's default background is
   known too.
4. Its bitmap is within the size limit of §6.3, and its pieces fit in the frame
   (graphics-spec §9). An element that fails this one also reports
   `GRAPHICS_CAPACITY`.

An element draws at one tier as a whole, so pixel edges never meet glyph edges.
A square border of thin and `light` sides, such as `"1px"` on every side, is
always glyphs, so it joins its neighbors' borders (§7.6).

### 6.2 What it draws

In order, before the element's children:

1. The fill, on the cells of the border box outside the corner regions of its
   rounded corners. It ends on whole cells, like the background of any bordered
   element (renderer-spec §7.11).
2. The border background of each side that is not thin, on the border cells of
   that side outside those regions.
3. A graphic holding the stroke of every side and corner, and, in the corner
   region of each rounded corner, the fill and border background of §5.5.

The graphic draws as `graphic()` with `slice` and `repeat` does in a box of the
size and position of the border box (graphics-spec §6.2): each corner once at
its own size, and each edge repeated along its run. The terminal never scales
it. Pixels are anti-aliased, each averaging at least 16 samples on a regular
grid.

Clipping, paint order, holes for later content, output order and cleanup are
those of any graphic. In particular:

- Text over a stroke stays visible, with the stroke around its glyphs. This is
  how a thin top or bottom side shares a row with content.
- A child's background hides the parent's corner or stroke by whole cells.
- A child's translucent background over a corner region composites over the cell
  beneath the element, not over the fill in the graphic.

### 6.3 Bitmaps

The renderer produces an element's bitmap from its **key**, which is every input
that affects the pixels: per corner, its kind, `k`, radius and region; per side,
its width, border cells and colors; the fill; and `cellSize`. The size and
position of the element are not in the key unless they change a radius (§5.2).

- Elements with equal keys share one image, so moving or resizing an element
  sends placements and no pixels.
- A new color is a new key. A color transition uploads one image per frame.
- The images take ids from the Term's numbering and count toward its limit in
  the terminal (graphics-spec §5.1). They do not count toward `assetBytes`,
  because the renderer keeps no copy and draws the bitmap again if it needs to
  upload it again.
- The renderer remembers the 256 keys drawn most recently, and deletes the image
  of a key it forgets. A frame with more keys draws the rest at the cell tier.
- A bitmap is at most 4 MiB decoded.

The arrangement of pieces in a bitmap is implementation-defined.

## 7. Cell tier

_This section is normative._

An element at the cell tier draws its border and corners with glyphs. Each cell
holds one glyph, a foreground, and a background, so the tier approximates the
geometry of §5 one cell at a time. It draws by one of two methods (§7.3): the
line method traces the border with box-drawing glyphs, and the coverage method
matches each cell's share of the shape to a glyph's ink.

It works in CSS px, with `cw = 8`, `ch = 16`, `R = r` and `T = w`, whatever
`cellSize` reports. The same element draws the same glyphs in every terminal.

The element's fill skips the corner regions of its rounded corners, so those
cells keep the background drawn beneath the element. That background is the
corner's **outside**. A translucent color composites over the outside before it
is drawn or matched, by the rules of renderer-spec §7.16.

### 7.1 Weight classes

A side that is not thin draws in a weight class. Each class has a nominal
thickness, with `c` the size of a cell across the side (8 for left and right
sides, 16 for top and bottom sides):

| Class   | Nominal thickness |
| ------- | ----------------- |
| `light` | 1                 |
| `bold`  | 2                 |
| `block` | `c / 2`           |
| `cell`  | `c`               |

A side takes the class whose nominal thickness is nearest its width `T` by
ratio, `max(T, nominal) / min(T, nominal)`. A tie takes the thinner class. A
side wider than one cell is `cell`.

A thin side draws the line of renderer-spec §7.15, at the edge of its cell and
with square ends. A corner next to it has radius 0 and no corner glyph. The
exception is a thin left or right side that meets a top or bottom side with
border cells: it is `light`, so that it joins the corner.

### 7.2 Glyph sets

The **basic** set is the box-drawing block (U+2500–U+257F) and the block
elements (U+2580–U+259F) other than the full block `█` and the shades `░▒▓`.

The **mosaic** set adds glyphs that fonts often lack:

- the triangles `◢◣◤◥` (U+25E2–U+25E5);
- the sextants, smooth-mosaic wedges, triangular blocks, and one-eighth blocks
  of Symbols for Legacy Computing (U+1FB00–U+1FB8B);
- the diagonal line connectors `🮠🮡🮢🮣` (U+1FBA0–U+1FBA3).

The renderer uses the mosaic set when `mosaicGlyphs` is true (terminfo-spec
§6.1), and the basic set otherwise.

A glyph's **mask** is the part of the unit cell its ink covers, as its Unicode
character name describes it: half, quarter, and eighth blocks as bands;
quadrants and sextants as cells of a 2×2 or 2×3 grid; wedges and triangles as
polygons whose vertices are the cell's corners, the midpoints of its top and
bottom edges, and the points one and two thirds down its left and right edges. A
glyph is **diagonal** when its mask has a diagonal edge: the wedges and
triangles. The space's mask is empty. Box-drawing glyphs have no mask and take
part only in the line method.

### 7.3 Method

An element draws with the **coverage method** (§7.5) when:

- an enabled side is `block` or `cell`;
- the mosaic set is in use, an enabled side is `bold`, and a corner is rounded;
  or
- no side is enabled and a corner of its fill is rounded.

Otherwise it draws with the **line method** (§7.4). A corner is **rounded** when
its radius after clamping (§5.2) is greater than 0 and `k` is not `Infinity`.
Fitting, below, may then make a coverage corner square.

**Fitting.** Along each side of `n` cells, the cells a rounded corner takes and
the cells the side's other corner takes must fit in `n`. A rounded corner takes
its region: the traced block of §7.4 step 1 in the line method, its corner
region (§5.6) in the coverage method. A corner that is not rounded takes one
cell in the line method and its corner region in the coverage method. When the
two do not fit, the rounded corner keeps at most `q` cells along that side:
`⌊n / 2⌋` when the other corner is also rounded, and `n − m` when it is not,
with `m` the cells the other corner takes. `q` is never less than 1. The
corner's radius `R` then becomes the smaller of `R` and, with `c` the cell size
along the side:

- in the line method, `(q − ½) · c − 1/1024`, so the corner stays rounded in at
  least one cell;
- in the coverage method, `q · c − E`, where `E` is the width of the corner's
  other side when the corner is bordered and `k ≤ 0` (§5.6), and 0 otherwise.

A corner keeps one radius for both axes, so fitting shrinks its curve without
changing its shape. A coverage corner whose radius falls to 0 draws square. The
pixel tier does not fit radii: corner regions that overlap meet partway (§5.6).

### 7.4 Line method

Sides draw `─` and `│` when `light`, and `━` and `┃` when `bold`, in the
outermost border cell. Border cells a side does not draw take its border
background.

A corner that is not rounded draws one glyph from the classes of its adjacent
horizontal and vertical sides:

| Horizontal, vertical | Top-left | Top-right | Bottom-left | Bottom-right |
| -------------------- | -------- | --------- | ----------- | ------------ |
| `light`, `light`     | `┌`      | `┐`       | `└`         | `┘`          |
| `bold`, `bold`       | `┏`      | `┓`       | `┗`         | `┛`          |
| `bold`, `light`      | `┍`      | `┑`       | `┕`         | `┙`          |
| `light`, `bold`      | `┎`      | `┒`       | `┖`         | `┚`          |

A rounded corner traces its curve through a block of cells. Working with the
corner as top-left, in cell units, with `R` after fitting (§7.3), `ρx = R / cw`,
and `ρy = R / ch`:

1. **Region.** The corner region is `⌊ρx + ½⌋ + 1` columns by `⌊ρy + ½⌋ + 1`
   rows.
2. **Centerline.** The centerline is the polyline that comes up the left side at
   `x = ½`, follows the curve from `(½, ½ + ρy)` to `(½ + ρx, ½)`, and leaves
   along the top side at `y = ½`. The curve has 601 points at
   `t = (i / 600) ·
   π/2`, `i = 0 … 600`, with `n = 2^|k|` and `e = 2 / n`:
   - `k ≥ 0`, finite: `(½ + ρx − ρx · cos(t)^e, ½ + ρy − ρy · sin(t)^e)`;
   - `k < 0`, finite: `(½ + ρx · sin(t)^e, ½ + ρy · cos(t)^e)`;
   - `k = -Infinity`: the three points `(½, ½ + ρy)`, `(½ + ρx, ½ + ρy)`,
     `(½ + ρx, ½)`.
3. **Walk.** The centerline enters the region's bottom-left cell from below.
   Each time it crosses a cell's top edge it leaves that cell north and enters
   the cell above from the south; each time it crosses a right edge it leaves
   east and enters the cell to the right from the west. Each cell on the walk
   has an entry side and an exit side. Its **turns** are the angles between
   consecutive segments at the centerline's points inside it, measured in CSS
   px.
4. **Glyphs.** A cell entered and left on opposite sides is straight: `│` or
   `─`, heavy when the side is `bold`. Any other cell is a turn cell, drawn as
   **sharp** when a turn in it is at least 60°, or when it is the turn cell
   nearest, earlier then later along the walk, to a straight cell with such a
   turn. With the mosaic set, a turn cell of a corner with `k ≤ 0` that is not
   sharp is **diagonal** when its turns above 10° sum to at least 30°, or when
   the chord from its entry point to its exit point, in CSS px, lies strictly
   between 25° and 65° from horizontal. Every other turn cell is an **arc**, so
   a corner with `k > 0` draws only arcs and sharp turns, whatever its exponent.

   | Entry, exit | Arc | Sharp, `light` | Sharp, `bold` | Diagonal |
   | ----------- | --- | -------------- | ------------- | -------- |
   | south, east | `╭` | `┌`            | `┏`           | `🮣`      |
   | west, north | `╯` | `┘`            | `┛`           | `🮠`      |

   Unicode has no heavy arcs or diagonals, so a `bold` corner draws them light.
5. **Ornament.** A corner with `k ≤ 0` whose walk has fewer than three turn
   cells is too small to show its shape, except a bevel with the mosaic set. Its
   corner cell draws one ornament in place of its traced glyph: `╱` for a bevel,
   `┘` for a notch, and `╯` for a scoop or any other concave corner.
6. **Backgrounds.** Straight cells, south-east turn cells, and ornaments take
   the border background when it is set, and the outside otherwise. Other turn
   cells take the fill. A region cell off the walk takes the fill when its
   center lies inside the centerline's curve (§5.3), and keeps the outside
   otherwise.

The other corners mirror the top-left one: a top-right corner swaps east and
west, so south-west draws `╮ ┐ ┓ 🮢` and east-north draws `╰ └ ┗ 🮡`; a
bottom-left corner swaps north and south; a bottom-right corner swaps both.
Ornaments mirror the same way: `╲` for a top-right bevel, `└` for a top-right
notch, `╰` for a top-right scoop.

On an element with a rounded corner, edge-run cells take the same background as
straight cells. On an element with none, they take the border background, or
keep the cell's background when it is omitted (renderer-spec §12.2).

### 7.5 Coverage method

The coverage method draws every cell of the element's corner regions (§5.6, with
`R` after fitting) and of its edge runs. Cells inside them take the fill. Each
drawn cell is matched on its own:

1. **Classes.** Every point of the cell is one of four classes, by §5.4 and
   §5.5: outside, stroke, band, or fill. The band takes the border background,
   or the fill when that is omitted; when the two are the same color they are
   one class.
2. **Snapping.** With the mosaic set, each boundary between classes in a cell of
   a corner region (outside and stroke, stroke and band, band and fill) is found
   where it crosses the cell's edges, at 17 evenly spaced points along each
   edge, scanned left to right or top to bottom, the first change refined by 16
   bisections. The boundary is **straight** in the cell when the chord between
   two such crossings has no length or, at each of its seven inner eighths, the
   ends of the segment through that point perpendicular to the chord, a quarter
   of the chord's length to either side, lie on opposite sides of the boundary.
   It **turns** in the cell when it crosses the cell's edges exactly twice, once
   per edge, and is not straight. Unless the shape is `square` or `notch`, the
   boundary is then drawn through the points the wedge masks share (§7.2): a
   crossing moves to the nearest half along a top or bottom edge, or the nearest
   third along a left or right edge, when that point is more than 0.01 px away
   and lies between the crossing and the boundary's crossings of the parallel
   grid lines one cell to either side, each searched within two cells of the
   crossing and ignored unless found once. When the boundary crosses the cell's
   edges exactly twice, once per edge, is straight, and either crossing moved,
   the cell takes it as the straight segment between the two, the cell corner
   farthest from the segment keeping its class. When it does not cross them, or
   both its crossings move to one point, the whole cell takes the class of its
   center. Otherwise the cell keeps the exact boundary.
3. **Samples.** The cell is split into 8 × 8 subcells, each sampled at 4 × 4
   evenly spaced points, at the centers of their own 1/32-cell squares. Each
   subcell `i` has the fraction `f[i][c]` of its samples in each class `c`.
4. **Target.** The stroke's fraction is dilated so thin strokes survive:
   `f'[i][stroke] = min(1, 1.5 · f[i][stroke])`, and the other classes scale by
   one factor so each subcell's fractions still sum to 1.
5. **Pairs.** A cell with one class draws a space in that class's color. When
   the stroke covers at least 3% of the cell's samples and three or more classes
   are present, the cell draws the stroke and the other class with the most
   samples, earlier in the order band, fill, outside on a tie. Otherwise every
   ordered pair of present classes is a candidate `(ink, paper)`. A class whose
   color is the terminal default foreground is never paper, and one whose color
   is the terminal default background is never ink.
6. **Candidates.** The candidates are the space and every glyph of the glyph set
   with a mask, other than the diagonal glyphs in a cell where a boundary turns.
   Each candidate has, per subcell, the fraction `m[i]` of the 4 × 4 samples its
   mask covers.
7. **Match.** The error of a candidate glyph with a pair `(a, b)` is the sum
   over subcells and classes of
   `(m[i] · [a = c] + (1 − m[i]) · [b = c] −
   f'[i][c])²`, where `[x = c]` is
   1 when `x` is `c` and 0 otherwise. The cell draws the glyph with the lowest
   error, its ink in `a`'s color and its paper in `b`'s. Ties go to the earlier
   pair, ink ordered stroke, band, fill, outside, then the earlier glyph, the
   space first and then by code point.

Every cell of an edge run matches the same, so a run matches once. Matching is a
pure function of the element's key (§6.3) and the cell's place in its region, so
an implementation MAY cache it.

### 7.6 Junctions

Border junction resolution (renderer-spec §13) applies to `light` sides of
corners that are not rounded. Other sides and corners draw as given and are not
merged.

## 8. Testing

Tests live in `test/corners.test.ts`. They MUST cover:

1. Validation of radii, border widths and shapes, including
   `superellipse(±Infinity)` and the clamp of finite `k`.
2. Layout space for `"thin"`, for lengths below 1px, and for lengths at and
   around one cell, on both axes; insets with padding smaller than, equal to and
   larger than the rest of the border's cell; and that it does not change with
   `cellSize` or between tiers.
3. Elements with numeric widths or radii drawing as renderer-spec §12.2.
4. Each condition of §6.1 failing alone, which puts the whole element at the
   cell tier.
5. The scale of §4.4 at cell sizes that are not `8 × 16`, and the limit on a
   side whose cell is narrower than `ch / 2`.
6. Stroke geometry: flush with the edge and `Tv` and `Th` wide on straight
   edges, along a round curve and at the steps of a notch, with unequal sides.
7. Composition of a translucent fill, border background and border color.
8. Paint order: text on a thin side's row, and a child's background over a
   corner.
9. One upload for elements that share a key, including different sizes; none for
   a move, a resize or an unchanged frame; and one for a new color.
10. Forgetting keys, and redrawing a bitmap that is needed again.
11. Clamped radii, and corner regions that overlap on a small element.
12. Weight classes, thin sides that join a corner, and the method each element
    draws with (§7.3) for each class, glyph set, and rounded or square corner.
13. The line method, as pictures of the grid: square corners for each class
    pair; each shape at radii below one cell and of several cells, with the
    basic and the mosaic set; ornaments; mirroring to all four corners; the
    backgrounds of straight, turn, and off-walk cells; and fitting on short
    boxes.
14. The coverage method, as pictures of the grid: thick borders and borderless
    fills for each shape with both glyph sets, the stroke-first pair, the
    default-color role limits, edge runs drawn alike along their length,
    snapping, so a curve's wedges meet along shared cell edges, no diagonal
    glyph where a boundary turns, and fitting on narrow boxes, so no corner
    draws over another.
15. Glyph masks for each mask rule of §7.2.

## 9. Changes to other specifications

- Renderer spec §7.15: a thin left or right side joins any top or bottom side
  that takes a row.
- Renderer spec §12.2: border widths and corner radii accept lengths, and a
  border's effect on layout refers to §4.3. This needs layout to carry
  fractional padding.
- Terminfo spec §6.1 and Input spec: the `mosaicGlyphs` capability and the
  XTVERSION reply it comes from.
