# @bomb.sh/tty

## 0.16.1

### Patch Changes

- [#212](https://github.com/bombshell-dev/tty/pull/212) [`52d079e`](https://github.com/bombshell-dev/tty/commit/52d079e2826458e482afca1e72897192e26dae1e) Thanks [@rauhryan](https://github.com/rauhryan)! - Draw fractional edges and corners of opaque RGB rectangles, at rest and in motion, on truecolor terminals. When boxes share a cell, ordinary block glyphs show the visible colors in paint order and preserve gaps between boxes.
  
  Keep the same colors and boundary in either paint order when translucent boxes touch along a fractional edge.
  
  Keep a label from covering a box's left or right edge when it fits one column inward.

- [#211](https://github.com/bombshell-dev/tty/pull/211) [`95c1e70`](https://github.com/bombshell-dev/tty/commit/95c1e70213d00c6bf53cb956e6b193bce6b63fa1) Thanks [@rauhryan](https://github.com/rauhryan)! - Keep a visible gap between rectangles whose edges share a terminal cell, in either paint order. When one edge covers another, keep the original background outside both rectangles.

- [#225](https://github.com/bombshell-dev/tty/pull/225) [`66549d3`](https://github.com/bombshell-dev/tty/commit/66549d349336fba689ef0158c2981df333504dce) Thanks [@rauhryan](https://github.com/rauhryan)! - Fixes one-pixel gaps and overlaps between adjacent Kitty graphics at fractional cell boundaries. Floating elements drawn behind their parents now follow the current frame’s position and clip.

## 0.16.0

### Minor Changes

- [#235](https://github.com/bombshell-dev/tty/pull/235) [`636c9dd`](https://github.com/bombshell-dev/tty/commit/636c9dd4f8c8c1a5568849c9c0fca9dc4317d7dc) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds `clip.offset` to `open()`, which scrolls a clip's content by whole cells. The renderer clamps it to the content's overflow and moves it the least distance that keeps the frame's caret inside, and `info.get(id).offset` reports the offset it applied, so a text field can keep its caret in view by passing that back on the next frame

- [#230](https://github.com/bombshell-dev/tty/pull/230) [`b468265`](https://github.com/bombshell-dev/tty/commit/b4682654e0e15021d417e87030f40e709171e934) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds the terminal's 16 ANSI palette colors to the terminal probe. Replies surface as `palette-color` capability events, and `term.capabilities.theme.palette` holds each reported color. Once the terminal has reported them, `bg` transitions to or from an `-ansi-*` color or the terminal's default background fade smoothly instead of switching halfway through, and translucent colors blend over `-ansi-*` colors instead of either covering them or having no effect.

### Patch Changes

- [#231](https://github.com/bombshell-dev/tty/pull/231) [`ad0dad0`](https://github.com/bombshell-dev/tty/commit/ad0dad0e8d6a13e9464ddc6d07e5a8d4a2800d66) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes `borderColor` transitions, which jumped straight to the new color; each border side now fades between its own colors

- [#229](https://github.com/bombshell-dev/tty/pull/229) [`2ed2353`](https://github.com/bombshell-dev/tty/commit/2ed2353bf4180f0de00088aa552d2228900f3cc2) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes elements without children losing their `border` and `padding` space across their layout `direction`. An empty bordered box now draws all of its sides, and the next sibling no longer lands on its border.

## 0.15.0

### Minor Changes

- [#205](https://github.com/bombshell-dev/tty/pull/205) [`ee5169f`](https://github.com/bombshell-dev/tty/commit/ee5169f123bac3e5bb1f8852733791136b9c7803) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds text area and cell size queries to the terminal probe. Replies surface as `text-area-size` and `cell-size` capability events, and `term.capabilities.cellSize` holds the size of one cell in pixels once the terminal answers.

- [#227](https://github.com/bombshell-dev/tty/pull/227) [`5cee387`](https://github.com/bombshell-dev/tty/commit/5cee387750a934d12884e8b2f7bb70a67c9c7716) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds color compositing: every color's alpha is now meaningful. Translucent backgrounds tint what is beneath them, including text and underlines, and translucent text, border and underline colors blend over the cell background. Blends over a terminal default color use the color the terminal reported (OSC 10/11); over a palette color or an unreported default, a background at least 50% opaque paints solid and a fainter one leaves the cell alone, and text in a color that is not known keeps it. Background transitions between alpha values now fade. A translucent box at a fractional position gets smooth edges over empty cells and leaves text beneath its edges readable.
  
  **Breaking:** a raw `0xRRGGBB` number now has alpha 0 and is fully transparent in every color field. Element backgrounds already treated it that way; text and border colors given as raw numbers stop drawing, and so does the `transparent` keyword in a text color. Use `rgba()` or a color string for opaque colors.
  
  ```diff
  - text("hi", { color: 0xff8800 });
  + text("hi", { color: rgba(255, 136, 0) });
  + text("hi", { color: "#ff8800" });
  ```

- [#221](https://github.com/bombshell-dev/tty/pull/221) [`f6bab0e`](https://github.com/bombshell-dev/tty/commit/f6bab0e7cc04fc23959ff18cc93ae0823037d0a1) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds `graphic()`, `term.addAsset()` and `term.removeAsset()` for drawing bitmaps at device pixel precision in terminals that support the Kitty graphics protocol. Graphics can be cropped, repeated or cut into nine slices, which makes it possible to draw rounded, dashed and pixel-wide borders that stretch with their element.
  
  ```ts
  let asset = term.addAsset({ width: 32, height: 32, pixels });
  
  term.render([
    open("card", { layout: { width: grow(), height: fixed(5) } }),
    graphic({ asset, slice: 12 }),
    text("Hello"),
    close(),
  ]);
  ```
  
  The new `assetBytes` option of `createTerm()` limits the memory assets may take. Output from `render()` is now only valid until the next `render()`, `update()` or `addAsset()` call.

- [#216](https://github.com/bombshell-dev/tty/pull/216) [`0672337`](https://github.com/bombshell-dev/tty/commit/06723370dad45f5e575d2e6a25275257dd5397ad) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Changes `clip` to clip only the axes it selects. Before, setting one axis clipped both. `clip: { vertical: true }` now lets content overflow horizontally, and `clip: { horizontal: true }` vertically, for drawing, pointer events, and `info.at(x, y)`.
  
  #### Migration
  
  If you set one axis and relied on both being clipped, set both:
  
  ```diff
  - clip: { vertical: true }
  + clip: { vertical: true, horizontal: true }
  ```

- [#147](https://github.com/bombshell-dev/tty/pull/147) [`7670bc3`](https://github.com/bombshell-dev/tty/commit/7670bc3a34d440d698f8c7a9df668788b0ce41a8) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Renders fractional rectangle background edges as eighth-block glyphs (▏▎▍▌▋▊▉ horizontally, ▁▂▃▄▅▆▇ vertically) instead of snapping to cell boundaries, so rectangles at fractional positions show their true extent and animated ones slide smoothly through the shallow ends of an ease curve. Edge glyphs composite over whatever they slide across, and boxes that share a fractional edge show both of their colors there. Over the terminal's default background, which has no foreground form, edges round to the one-eighth and half blocks that can show the fill as the foreground. Corner cells stay blank where a horizontal and vertical edge meet mid-cell; a single block glyph can't express an L-corner and finer mosaic glyphs aren't reliable across terminal fonts. A rectangle that covers no whole cell or has a border, and borders, text and pointer hit testing, still follow cell coverage (renderer-spec §7.11). Text on a fractional edge keeps its box's background.
  
  Also fixes position transitions not animating when an element moves between layout containers while keeping the same position relative to its new parent (e.g. a box swapped between two rows of a grid): such moves now slide instead of teleporting.

- [#228](https://github.com/bombshell-dev/tty/pull/228) [`70df6e6`](https://github.com/bombshell-dev/tty/commit/70df6e6cde9d4e9550c49e90b8689c504ad26d4d) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Draws `"thin"` left and right border sides as `▏` and `▕`, at the outer edge of their cell, instead of `│`. With thin top and bottom sides they close a one-row box. Next to a one-cell top or bottom side they stay `│`, so corners still join.
  
  A `bg` on a thin left or right side, or shared by the border, no longer fills its cell. The element's own background shows through.

## 0.14.2

### Patch Changes

- [#215](https://github.com/bombshell-dev/tty/pull/215) [`f5a00f9`](https://github.com/bombshell-dev/tty/commit/f5a00f90b92a524f86296bd6a31fd8ca94f993b4) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes children of an off-screen `clip` element drawing unclipped where they overflow back on screen. Drawing now matches pointer events and `info.at(x, y)`.

## 0.14.1

### Patch Changes

- [#203](https://github.com/bombshell-dev/tty/pull/203) [`089e173`](https://github.com/bombshell-dev/tty/commit/089e1735d5664fe6e6cde0f3617fff95b0fd94a3) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes `render()` throwing `unreachable` when a frame has too many elements. The frame renders blank and reports `ELEMENTS_CAPACITY_EXCEEDED` in `errors`, as it did before 0.14.0.

- [#206](https://github.com/bombshell-dev/tty/pull/206) [`d94e51f`](https://github.com/bombshell-dev/tty/commit/d94e51f0d6e66e2b36d474b1ad0b00f610228a06) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes elements after a `floating` element with `clip` being clipped to the wrong region. Pointer events, pointer shapes, and `info.at(x, y)` now match what is drawn, and a later floating element with `clipTo: "attached-parent"` is no longer hidden.

- [#207](https://github.com/bombshell-dev/tty/pull/207) [`2cdb3af`](https://github.com/bombshell-dev/tty/commit/2cdb3af71d792e0159e8cf4cdbba66a42628bc1d) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes floating elements with `clipTo: "attached-parent"` drawing outside an
  outer clip. A menu inside nested clips, such as a list in a scroll container, is
  now bounded by all of them, including when the nearest clip is scrolled off
  screen. Pointer events and `info.at(x, y)` match what is drawn.

- [#204](https://github.com/bombshell-dev/tty/pull/204) [`396777d`](https://github.com/bombshell-dev/tty/commit/396777d1a851c1d31e5d8a751c610fa314f02265) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes pointer events, pointer shapes, and `info.at(x, y)` finding elements that an outer clip hides. With nested clips, such as a list inside a scroll container, rows scrolled out of view no longer receive the pointer.

- [#210](https://github.com/bombshell-dev/tty/pull/210) [`6af6b99`](https://github.com/bombshell-dev/tty/commit/6af6b994fe9f6ca00b002f2387ccea89aef849f5) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes hit testing going dead until the next resize: pointer events, pointer shapes and `info.at()` found no elements once enough distinct element ids had been rendered (about a hundred frames of fresh ids on a small grid), or in the frame after one that exceeded the element capacity. Ids that the previous frame didn't declare are now forgotten.

## 0.14.0

### Minor Changes

- [#187](https://github.com/bombshell-dev/tty/pull/187) [`ac77b02`](https://github.com/bombshell-dev/tty/commit/ac77b02e708611fcc3fa3d8ca28cbb3cecd44e24) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds a `color-scheme` capability event that reports whether the terminal is in dark or light mode, and a `colorSchemeTracking()` setting that keeps it current.
  
  `TerminalInfo.probe` now asks for the current scheme (`CSI ? 996 n`). `input.scan()` turns each `CSI ? 997 ; Ps n` reply into `{ type: "capability", key: "color-scheme", value: "dark" | "light" }`, and `term.update()` folds it into `term.capabilities.theme.scheme`. To hear about later switches, apply `colorSchemeTracking()` (mode 2031); its `revert` unsubscribes, so the terminal stops sending notices once your app exits.
  
  ```ts
  import { colorSchemeTracking, settings } from "@bomb.sh/tty";
  
  const tty = settings(colorSchemeTracking());
  process.stdout.write(tty.apply);
  process.stdout.write(terminfo.probe);
  // ...on exit
  process.stdout.write(tty.revert);
  ```

- [#190](https://github.com/bombshell-dev/tty/pull/190) [`003563c`](https://github.com/bombshell-dev/tty/commit/003563c205249306e2c2a3a31f08aac8c509b095) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Specify the Kitty keyboard flags report and the probe fence. A `CSI ? flags u` reply now also emits a `kitty-keyboard-flags` capability event that lists the progressive-enhancement flags in effect, folded into `term.capabilities.kittyKeyboardFlags`. The DA1 reply that ends a probe batch emits a `probe-complete` event, so a host can tell when no more probe replies will arrive.

- [#191](https://github.com/bombshell-dev/tty/pull/191) [`5429561`](https://github.com/bombshell-dev/tty/commit/542956153620055ffd566f36785adc17d0628776) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds `info.at(x, y)` to render results. It returns the ids of the elements at a cell in the last frame, topmost first, using the same hit test as pointer events (clip, floating `zIndex`, and `pointerCaptureMode`), without rendering again.

- [#186](https://github.com/bombshell-dev/tty/pull/186) [`97749f8`](https://github.com/bombshell-dev/tty/commit/97749f8e5696e523f1e66704aceda448f12d9377) Thanks [@taras](https://github.com/taras)! - Adds an `href` option to `text()` that turns the text into a terminal hyperlink (OSC 8).
  
  The link covers exactly the text's glyph cells, including every line of wrapped text, and takes no width. Changing only `href` redraws those cells, and anything drawn over part of a link stops linking there. No link stays open after a render's output, and line mode closes links at the end of each row.
  
  A target must be printable ASCII, so percent-encode anything else. A target with any other character renders as plain text and reports an `INVALID_HREF` render error.
  
  ```ts
  text("docs", { href: "https://example.com" });
  ```

- [#194](https://github.com/bombshell-dev/tty/pull/194) [`8ef1c8b`](https://github.com/bombshell-dev/tty/commit/8ef1c8b8a2c23f54a8be9e028544adb28a0758cb) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Border sides accept `"thin"`, a line thinner than a cell. A thin bottom side draws as an underline across the element's bottom row (with an optional `style`), a thin top side as an overline across its top row, and neither takes layout space. A thin left or right side takes one cell.

- [#193](https://github.com/bombshell-dev/tty/pull/193) [`97bfda9`](https://github.com/bombshell-dev/tty/commit/97bfda91be0d5492668060e96996e7e7c8198bbe) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Add underline styles and underline colors to text. `text()` accepts `underline` (`"solid"`, `"double"`, `"dotted"`, `"dashed"`, or `"wavy"`) and `underlineColor`, which takes the same color values as `color`. Styles beyond solid and the underline color are emitted only when the terminal reports `styledUnderline`; otherwise every style renders as a plain underline.

### Patch Changes

- [#173](https://github.com/bombshell-dev/tty/pull/173) [`4c6712e`](https://github.com/bombshell-dev/tty/commit/4c6712e0582ff3463aa7e956ed455922e0aa7f03) Thanks [@taras](https://github.com/taras)! - Fix incorrect text widths and wrapping caused by cache collisions. The renderer now reuses a cached measurement only when the 128-bit xxHash fingerprint, text length, font ID, font size, and letter spacing all match.

- [#192](https://github.com/bombshell-dev/tty/pull/192) [`778fc93`](https://github.com/bombshell-dev/tty/commit/778fc932a67a0b953db0f7c45d4625e8f43e175e) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes pointer events reporting Clay's internal `Clay__RootContainer` id. `pointerenter`, `pointerleave`, and `pointerclick` now carry only ids from `open()` directives.

## 0.13.0

### Minor Changes

- [#182](https://github.com/bombshell-dev/tty/pull/182) [`1eef809`](https://github.com/bombshell-dev/tty/commit/1eef809bac460bfed4b4fe0b5974cad28f7bdc75) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds a `title` render option that sets the terminal window title.
  
  The Term emits only when the title changes, and saves the terminal's own title on the title stack the first time a title appears. Rendering without `title`, or with an empty one, restores it. To restore the terminal's title before exit, render one frame without `title` and write its `output`. Titles longer than 4096 bytes are cut at the last whole character and reported as a `TITLE_TOO_LONG` render error.
  
  ```ts
  term.render(ops, { title: "my app" });
  ```

## 0.12.0

### Minor Changes

- [#148](https://github.com/bombshell-dev/tty/pull/148) [`6cbbaf4`](https://github.com/bombshell-dev/tty/commit/6cbbaf44423c818caddb8755f522096c2250faa0) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds capability-aware SGR color encoding to the renderer.
  
  The renderer now derives its color encoding from terminal capability evidence instead of always emitting 24-bit truecolor. Terminals with truecolor evidence (`RGB`/`Tc`, `COLORTERM`, direct-color `max_colors`, or a `colordepth` probe folded through `term.update()`) continue to receive byte-identical truecolor output. Without truecolor evidence, cells emit 256-color SGR (`\x1b[38;5;Nm`) when `colors > 16`, or 4-bit SGR (`\x1b[31m`) at or below 16. Colors are downmapped deterministically. In 256-color output, RGB colors map onto the 6×6×6 cube and grayscale ramp (`rgba(255, 0, 0)` → `\x1b[38;5;196m`), never onto indices 0–15, which follow the terminal's theme. In 16-color output, they map to the nearest standard palette entry. Use the `-ansi-*` keywords when you want the terminal's own palette colors. A tier change between frames forces a complete redraw.
  
  The baseline — no capability evidence — now resolves to 256-color rather than truecolor. Pass `detectTerminal()` output to `createTerm` to restore truecolor output on terminals that support it.
  
  #### Migration
  
  ```diff
    import { createTerm } from "@bomb.sh/tty";
  + import { detectTerminal } from "@bomb.sh/tty";
  
  - const term = await createTerm({ width, height });
  + const terminfo = await detectTerminal();
  + const term = await createTerm({ width, height, terminfo });
  ```

- [#158](https://github.com/bombshell-dev/tty/pull/158) [`836f8e0`](https://github.com/bombshell-dev/tty/commit/836f8e0bfd99be253a35a9543ecdcfd1e233f4b3) Thanks [@natemoo-re](https://github.com/natemoo-re)! - `open()` accepts a `color` field: the element's own foreground color, inherited
  by every descendant that doesn't set its own. `currentcolor` is now a valid
  color string everywhere, including `color` itself, where it means "inherit"
  (the same as omitting the field). Used in any other color field —
  `open({ bg })`, `text({ bg })`, `border.color`, `border.bg`, or a structured
  border side's `color`/`bg` — it resolves to the directive's own resolved
  color (its explicit `color`, or the color it inherits), then follows the same
  field resolution as any other color, so it probes the terminal theme and
  transitions normally when that resolved color is an sRGB value. `border.color`
  is now optional and defaults to `currentcolor`, matching CSS; a border with no
  `color` set anywhere picks up the element's own foreground, same as before
  this feature existed.
  
  Inheritance, `currentcolor`, and system colors resolve where the element sits
  in the frame being rendered, so a replayed element inherits from wherever its
  replay appears, and system colors in it pick up a theme report on the next
  render.

- [#157](https://github.com/bombshell-dev/tty/pull/157) [`d9b19c2`](https://github.com/bombshell-dev/tty/commit/d9b19c21f8f49c549046071c30ddaced70748d9c) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Color fields accept colors that follow the user's terminal theme instead of a
  fixed RGB value, so output matches their light or dark theme.
  
  The sixteen ANSI palette entries are named with `-ansi-` keywords:
  `-ansi-black`, `-ansi-red`, `-ansi-green`, `-ansi-yellow`, `-ansi-blue`,
  `-ansi-magenta`, `-ansi-cyan`, and `-ansi-white` for entries 0–7, and
  `-ansi-bright-black` through `-ansi-bright-white` for entries 8–15. They render
  as SGR 30–37/90–97 (or 40–47/100–107 as a background) and match
  case-insensitively. CSS named colors are unchanged: `red` is still `#ff0000`,
  while `-ansi-red` is whatever red the terminal's theme uses.
  
  The CSS system colors `Canvas` and `CanvasText` name the terminal's default
  background and foreground. `text({ bg: "Canvas" })` paints the terminal default
  background over any enclosing element background, while an omitted `bg` still
  keeps it. Named in the other field, they paint the terminal's actual default
  color once it's known: `text({ bg: "CanvasText" })` renders the terminal's real
  default foreground color as an opaque truecolor background, learned from the
  terminal's OSC 10/11 theme report, falling back to the default background until
  that report arrives. Other CSS system colors are not supported. Packed `rgba()`
  colors and other color strings render exactly as before.

### Patch Changes

- [#84](https://github.com/bombshell-dev/tty/pull/84) [`9c2354f`](https://github.com/bombshell-dev/tty/commit/9c2354fa7c591f0a718f01b0f1a2a9b8e5e486f1) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes width measurement and rendering of emoji with variation selector-16 (`U+FE0F`)

- [#86](https://github.com/bombshell-dev/tty/pull/86) [`43c8915`](https://github.com/bombshell-dev/tty/commit/43c89157f2577d09883ddc14283269263b724127) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes rendering when `floating` elements overlap the trailing column of wide characters

- [#179](https://github.com/bombshell-dev/tty/pull/179) [`1585d55`](https://github.com/bombshell-dev/tty/commit/1585d55250a521b50104302fa2866d18979b6f88) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Improves `term.render()` and `result.info.get()` memory use by encoding element ids and text directly into the transfer buffer instead of allocating per string

- [#168](https://github.com/bombshell-dev/tty/pull/168) [`0813fa4`](https://github.com/bombshell-dev/tty/commit/0813fa480c864dc1a08366342e25c61fef9bca03) Thanks [@dreyfus92](https://github.com/dreyfus92)! - Fixes how elements at fractional positions map to cells. An element now draws on, and receives the pointer for, exactly the cells whose centers its bounding box covers. Elements sliding in past the top edge no longer pile onto row 0, and two elements that meet halfway through a cell no longer both receive the pointer there.

## 0.11.0

### Minor Changes

- [#146](https://github.com/bombshell-dev/tty/pull/146) [`3a7eab2`](https://github.com/bombshell-dev/tty/commit/3a7eab2bc004dcd9f4bc8c49e9c64adbf48b26a3) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds CSS color string support to every color field in `@bomb.sh/tty`.
  
  `open(id, { bg })`, `border.color`, `border.bg`, per-side `color`/`bg`, and
  `text(content, { color, bg })` now accept CSS Color 4 strings in addition to
  packed ARGB numbers from `rgba()`.
  
  #### Accepted forms
  
  - **Hex** — `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`
  - **Named colors** — `rebeccapurple`, `transparent`, all CSS named color
    keywords
  - **Functions** — `rgb()`, `rgba()`, `hsl()`, `hsla()`, `hwb()`, `lab()`,
    `lch()`, `oklab()`, `oklch()`
  
  Colors are resolved to packed sRGB ARGB values when directives are encoded for
  the renderer. Out-of-gamut colors (common with `lab()`/`oklch()`) clip per
  channel. Invalid strings are rejected by `validate()` and cause `render()` to
  throw a `TypeError` before returning output.
  
  String literals assigned to color fields are also checked at compile time in
  TypeScript: invalid hex digit counts, misspelled named colors, and unsupported
  function names are type errors.
  
  #### Migration
  
  Color fields were previously typed `number`; they are now typed
  `number | string`. Existing `rgba()` calls and numeric color values are
  unaffected.
  
  ```diff
  -open("box", { bg: rgba(255, 136, 0) });
  +open("box", { bg: "#ff8800" });          // CSS string — new
  +open("box", { bg: rgba(255, 136, 0) }); // packed number — still valid
  ```

- [#171](https://github.com/bombshell-dev/tty/pull/171) [`869521b`](https://github.com/bombshell-dev/tty/commit/869521bfe6988c40aef35c296c821ce45bed24bb) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds `result.info.get(id).replay` to reuse an entire rendered element, including
  its descendants, in the next `render()` call without rebuilding or repacking its
  directives. Layout, pointer handling, caret placement, and transitions use the
  new render's context and options.
  
  **Breaking:** removes `snapshot()`. Give the reusable subtree a named root,
  render its directives once, then obtain its replay from the result:
  
  ```ts
  let result = term.render([
    open("sidebar"),
    text("Navigation"),
    close(),
  ]);
  
  result = term.render([result.info.get("sidebar")!.replay]);
  ```
  
  Each completed render expires previous replays, even if it emits no output.
  Obtain a fresh replay from each new result. `update()` calls, including resizes
  and capability changes, and renders that throw preserve existing replays. An
  older result's `info.get()` returns `undefined` after another render completes.
  
  `validate()` and `assert()` now reject unbalanced `open()`/`close()` directives.
  The optional `validated(term)` wrapper also rejects expired replays obtained
  through the wrapper.

- [#166](https://github.com/bombshell-dev/tty/pull/166) [`5c61c14`](https://github.com/bombshell-dev/tty/commit/5c61c14a4bb82075c467ea4c63a96dc5416a496f) Thanks [@cowboyd](https://github.com/cowboyd)! - **Breaking:** `term.update(events)` returns `void` instead of a `Uint8Array`.
  Dimension and capability changes apply synchronously; call `term.render()` and
  write its `output` to display them. Multiple updates accumulate in call order
  for the next render.
  
  Replace writes of the return value from `update()` with a render in your
  application's render loop:
  
  ```diff
  -let output = term.update(events);
  -if (output.length) stdout.write(output);
  +term.update(events);
  +let { output } = term.render(ops);
  +stdout.write(output);
  ```
  
  Disabling pointer shape support no longer resets the terminal's pointer shape.
  While support is disabled, renders emit no pointer shape changes and retain the
  last emitted shape for comparison when support is re-enabled. To reset the
  pointer to default, render without a `pointer` option while support is enabled
  and write the result's `output`.

### Patch Changes

- [#161](https://github.com/bombshell-dev/tty/pull/161) [`cc738ed`](https://github.com/bombshell-dev/tty/commit/cc738ed11ea5842a71bf30c909819b58bd55f5ca) Thanks [@dreyfus92](https://github.com/dreyfus92)! - Fixes pointer events and pointer shape on a cell where two elements meet. The pointer at that cell is now over only the element that draws it, so clicking a row in a list no longer also clicks the row above it.

- [#169](https://github.com/bombshell-dev/tty/pull/169) [`326f86e`](https://github.com/bombshell-dev/tty/commit/326f86e7d025fcc87de4c732f26c649e7e9529b6) Thanks [@cowboyd](https://github.com/cowboyd)! - Fixes `result.info.get(id)` returning stale bounds for elements omitted from the
  latest render, including an empty render. These lookups return `undefined`.
  
  Fixes a visible caret remaining on screen after a resize when the next render in
  the default mode has no `text()` directive declaring a `caret`.

## 0.10.0

### Minor Changes

- [#132](https://github.com/bombshell-dev/tty/pull/132) [`d8f2a24`](https://github.com/bombshell-dev/tty/commit/d8f2a247b2607f783d8d00790725ff954b3d7410) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds `CapabilityEvent` to `InputEvent` and changes `InputOptions.terminfo` to accept a `TerminalInfo`.
  
  `scan()` now parses terminal probe responses — OSC 10/11/12 theme colors, OSC 21 kitty color protocol, OSC 22 pointer shape, XTGETTCAP (`DCS`), kitty graphics (`APC`), kitty keyboard (`CSI ?…u`), synchronized output (`DECRPM`), and DA1 — and surfaces them as typed `CapabilityEvent` objects with keys `foreground-color`, `background-color`, `cursor-color`, `colordepth`, `sync-output`, `kitty-keyboard`, `kitty-graphics`, and `pointer-shape`.
  
  **Breaking:** `InputOptions.terminfo` now takes the `TerminalInfo` returned by `detectTerminal()` instead of raw compiled terminfo bytes. It seeds the key-sequence trie from `terminfo.keys` and uses `terminfo.capabilities.colors` to resolve colordepth denial events to the correct tier (`"16"` vs `"256"`). Raw bytes now go to `detectTerminal({ entry })`.
  
  #### Migration
  
  ```diff
  - import { createInput } from "@bomb.sh/tty";
  + import { createInput, detectTerminal } from "@bomb.sh/tty";
  
  - const input = await createInput({ terminfo: myTerminfoBinary });
  + const terminfo = await detectTerminal({ env: process.env, entry: myTerminfoBinary });
  + const input = await createInput({ terminfo });
  ```
  
  Omit `terminfo` entirely to keep the xterm default key sequences.

- [#137](https://github.com/bombshell-dev/tty/pull/137) [`628196c`](https://github.com/bombshell-dev/tty/commit/628196c018756c41fc645db1881a7228b72b66b3) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds a `cursor` property to `open()`, so the mouse pointer changes shape (OSC 22) as it moves over elements
  
  When the terminal confirms support through the probe (`term.capabilities.pointerShape`), `render()` appends the shape change to `output`, so writing `output` keeps the pointer in sync. The shape resets to `default` when the pointer leaves, when a frame renders without `pointer`, or when `update()` withdraws the capability. `detectTerminal()` also seeds the capability from a known-support table for terminals that set shapes without answering the query (ghostty, kitty, foot, xterm ≥ 367), so those work out of the box. For anything the table misses, assert support with `term.update([{ type: "capability", key: "pointer-shape", value: true }])`.
  
  ```ts
  term.render([open("link", { cursor: "pointer" }), text("Docs"), close()], { pointer });
  ```

- [#139](https://github.com/bombshell-dev/tty/pull/139) [`acb51e1`](https://github.com/bombshell-dev/tty/commit/acb51e1aeb161f1b04ea3311d7aeaa0ee8d48e07) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds synchronized output (DEC mode 2026) driven by the `sync-output` capability.
  
  When `RuntimeCapabilities.syncOutput` is true, every full-screen render is wrapped in Begin/End Synchronized Update (`CSI ? 2026 h` / `CSI ? 2026 l`) so the terminal presents the frame as one atomic repaint without tearing. The capability is raised only on positive evidence, resolved from three channels — a DECRPM 2026 probe reply (`CSI ? 2026 $ p`), an XTGETTCAP `Sync` reply (the terminal's own terminfo-declared synchronization sequence, value discarded in favor of the 2026 form), and detection-time seeding from the `Sync` extended capability in the parsed terminfo entry or the `TMUX` environment variable (tmux consumes mode 2026 from inner applications). Probe replies outrank detection-time evidence in both directions, so a DECRPM 0 or 4 reply turns the capability off even when detection seeded it. Frames render unwrapped when the capability is false or unknown. Zero-diff frames emit nothing whether or not wrapping is active, and line mode is never wrapped.
  
  #### Migration
  
  `Capabilities` gains a required `syncOutput` field. An object literal passed to `createTerm` as `terminfo.capabilities` must include it:
  
  ```diff
    terminfo: {
      capabilities: {
        colors: 256,
        trueColor: false,
        bce: true,
        autoMargin: true,
        xenl: true,
        altScreen: true,
        styledUnderline: false,
  +     syncOutput: false,
      },
    }
  ```

- [#133](https://github.com/bombshell-dev/tty/pull/133) [`2c6215c`](https://github.com/bombshell-dev/tty/commit/2c6215cf2d255ccf06b609327c0d89c0e2bfab09) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds `detectTerminal()`, `TerminalInfo`, `Capabilities`, `DetectOptions`, `KeyTable`, and `MAX_TERMINFO_ENTRY` to the public API, and a `terminfo` option to `createTerm`.
  
  `detectTerminal()` reads the compiled terminfo entry for the current terminal (from the ncurses search path, or from bytes passed as `entry`), applies environment evidence (`COLORTERM`), and resolves a frozen `TerminalInfo` carrying static `capabilities`, a `probe` query batch to write to stdout, and opaque `keys` for the input parser.
  
  Pass the returned `TerminalInfo` as `terminfo` to `createTerm` and `createInput`. `term.capabilities` exposes the renderer's current capability snapshot, seeded from `terminfo.capabilities` (or the 256-color baseline when omitted).
  
  Changes `term.update()` to accept an array of `InputEvent` values instead of `{ events }` or `{ width, height }`. Resizes are now `ResizeEvent`s tagged `type: "resize"`; capability events from `scan()` are folded into `term.capabilities`; all other input events are no-ops, so the full `events` array from `scan()` can be passed straight through. `update()` now returns a `Uint8Array` of bytes to write immediately (empty when there are none).
  
  #### Migration
  
  ```diff
  -term.update({ events });
  +const out = term.update(events);
  +if (out.length) process.stdout.write(out);
  ```
  
  ```diff
  -term.update({ width, height });
  +term.update([{ type: "resize", width, height }]);
  ```
  
  To opt in to terminfo-based capability detection:
  
  ```diff
  +const terminfo = await detectTerminal({ env: process.env });
   const term = await createTerm({ width, height, terminfo });
   const input = await createInput({ terminfo });
  +process.stdout.write(terminfo.probe);
  ```

### Patch Changes

- [#114](https://github.com/bombshell-dev/tty/pull/114) [`666546e`](https://github.com/bombshell-dev/tty/commit/666546e88a54885eb18c5fd5d288f3844483c58b) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes combining marks (accents, ZWJ, variation selectors, kitty-graphics placeholder diacritics) being silently dropped from rendered output instead of attaching to their base character's cell. Cells that overflow the 8-mark-per-cell limit now also surface a `COMBINING_MARKS_EXCEEDED` render error instead of truncating silently.

## 0.9.0

### Minor Changes

- [#116](https://github.com/bombshell-dev/tty/pull/116) [`31fc1ae`](https://github.com/bombshell-dev/tty/commit/31fc1aeface2fb9bd986f7afbcfd66b8ff063a56) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Changes `border` sides to reserve layout space instead of drawing as an overlay. Each border width is now added to the padding on its side, so content and children are laid out inside the border rather than collapsing behind the border glyphs.
  
  This is a breaking change for callers who compensated for the old behavior by setting `layout.padding` equal to the border width — that padding is now additive and double-counts. Remove the workaround:
  
  ```diff
    {
      border: { color, left: 1, right: 1, top: 1, bottom: 1 },
  -   layout: { padding: { left: 1, right: 1, top: 1, bottom: 1 } },
    }
  ```
  
  A `border` of 1 with no padding now reserves one cell per bordered side; `border` of 1 plus `padding` of 1 reserves two, measured inward from the border edge.

- [#113](https://github.com/bombshell-dev/tty/pull/113) [`6efecfb`](https://github.com/bombshell-dev/tty/commit/6efecfb699e717ab24fd5ffb4736042612cd3e75) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Adds a new `term.update()` method to resize the terminal without reinitializing the WebAssembly module.
  
  If you previously ran `createTerm({ width, height })` on resize events, you should replace that with an explicit `term.update({ width, height })` call.

- [#103](https://github.com/bombshell-dev/tty/pull/103) [`b9c10b3`](https://github.com/bombshell-dev/tty/commit/b9c10b3863593bd3efdd89fd4160b0d6bd2e7e39) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds a `caret` property to text elements that positions the terminal's hardware cursor at a code-point offset within the text, resolved through wrapping and wide-character widths. The cursor shows only while a caret is declared; an offset at or past the content length places it one cell past the last character, giving text inputs a real, movable cursor.

### Patch Changes

- [#89](https://github.com/bombshell-dev/tty/pull/89) [`2ebc906`](https://github.com/bombshell-dev/tty/commit/2ebc906f5f05b07efa07aed1967b11e0338b29ea) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Shrinks the bundled WASM ~35% (156 kB → 101 kB raw) by compiling out Clay's unused debug-inspector UI.

- [#120](https://github.com/bombshell-dev/tty/pull/120) [`b371922`](https://github.com/bombshell-dev/tty/commit/b371922d5b872eaa945aa66ecc0c50289d61580e) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Scales the renderer's memory arena to the terminal grid instead of a fixed default, cutting the reservation for an 80×24 grid ~51% (4.85 MB → 2.39 MB) with no change to render performance.

- [#49](https://github.com/bombshell-dev/tty/pull/49) [`d4bc79b`](https://github.com/bombshell-dev/tty/commit/d4bc79b55e33e07d9c227626367404e11d4804f0) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes width measurement for non-printable, control, and surrogate code points, which now measure as one `U+FFFD` cell to match what the renderer draws (width data regenerated against Unicode 17).

## 0.8.0

### Minor Changes

- [#27](https://github.com/bombshell-dev/tty/pull/27) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds frame-to-frame transitions. Visual properties now interpolate between renders, covering the subset of animations Clay supports today.

- [#96](https://github.com/bombshell-dev/tty/pull/96) Thanks [@rauhryan](https://github.com/rauhryan)! - Adds per-side border support, so each edge of an element can be styled independently.

### Patch Changes

- [#85](https://github.com/bombshell-dev/tty/pull/85) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Fixes nested clipping so a nested clip restores its parent's region instead of disabling clipping entirely.

## 0.7.0

### Minor Changes

- [#99](https://github.com/bombshell-dev/tty/pull/99) Thanks [@cowboyd](https://github.com/cowboyd)! - Renames the published package to `@bomb.sh/tty`. The internal `clayterm.wasm` binary name is unchanged.

- [#93](https://github.com/bombshell-dev/tty/pull/93) Thanks [@rauhryan](https://github.com/rauhryan)! - Adds glyph-cell text backgrounds, so text can carry a per-glyph background color.

- [#94](https://github.com/bombshell-dev/tty/pull/94) Thanks [@rauhryan](https://github.com/rauhryan)! - Adds border-cell backgrounds, so border cells can carry their own background color.

- [#29](https://github.com/bombshell-dev/tty/pull/29) Thanks [@rauhryan](https://github.com/rauhryan)! - Expands the floating parameters on `open()` to cover more Clay options: `expand`, `attachPoints`, `pointerCaptureMode`, `clipTo`, and `zIndex`, exposed as string-literal enums.

- [#42](https://github.com/bombshell-dev/tty/pull/42) Thanks [@dreyfus92](https://github.com/dreyfus92)! - Switches alignment properties to string literals instead of numeric magic values.

- [#17](https://github.com/bombshell-dev/tty/pull/17) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds `snapshot()` to pre-pack a directive subtree into its binary transfer encoding, so unchanged subtrees are not re-encoded every frame.

- [#22](https://github.com/bombshell-dev/tty/pull/22) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds `RenderResult.info.get(id)` for lazy, computed element bounding-box lookup.

- [#23](https://github.com/bombshell-dev/tty/pull/23) Thanks [@cowboyd](https://github.com/cowboyd)! - Surfaces Clay layout errors per render as `errors: ClayError[]` on `RenderResult`.

- [#14](https://github.com/bombshell-dev/tty/pull/14) Thanks [@cowboyd](https://github.com/cowboyd)! - Decouples alternate-buffer switching from clearing. `alternateBuffer()` accepts `{ clear }`; `clear: false` uses xterm mode 47 to preserve alt-buffer contents.

- [#35](https://github.com/bombshell-dev/tty/pull/35) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Cuts npm install size ~63% (723 kB → 268 kB). Minimum Node is now v22.

- [#50](https://github.com/bombshell-dev/tty/pull/50) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Encodes the bundled WASM with brotli + Z85 instead of base64, cutting install size a further ~57% (270 kB → ~115 kB).

### Patch Changes

- [#20](https://github.com/bombshell-dev/tty/pull/20) Thanks [@cowboyd](https://github.com/cowboyd)! - **Breaking:** Renames the numeric `Op` discriminant to `directive` and `open()`'s `name` argument to `id`. Element IDs are hashed with a constant seed, so ensuring uniqueness is now the caller's responsibility.

- [#33](https://github.com/bombshell-dev/tty/pull/33) Thanks [@rauhryan](https://github.com/rauhryan)! - Improves packed-string overflow errors. Oversized text and element-id payloads now throw a descriptive `RangeError` instead of corrupting the buffer.

- [#87](https://github.com/bombshell-dev/tty/pull/87) Thanks [@natemoo-re](https://github.com/natemoo-re)! - Leaves the terminal default foreground for uncolored text, so uncolored glyphs no longer emit concrete white — fixing appearance on light-background terminals.

- [#24](https://github.com/bombshell-dev/tty/pull/24) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds the MIT `LICENSE` file to match the declared license.

## 0.6.0

### Minor Changes

- [#4](https://github.com/bombshell-dev/tty/pull/4) Thanks [@cowboyd](https://github.com/cowboyd)! - Adds a line rendering mode (`render(ops, { mode: "line" })`) for newline-separated, pipe-friendly output. The `row` option becomes a 1-based render-time option matching DSR/CPR.

- [#9](https://github.com/bombshell-dev/tty/pull/9) Thanks [@cowboyd](https://github.com/cowboyd)! - Inlines the WASM binary into the generated TypeScript module. This drops the `node:fs/promises` read and `--allow-read`, so the module imports from non-`file://` URLs.

- Adds a `termcodes` module and makes `CursorEvent` values 1-based to match the terminal's native DSR/CPR format.

### Patch Changes

- [#7](https://github.com/bombshell-dev/tty/pull/7) Thanks [@cowboyd](https://github.com/cowboyd)! - Accepts signed int32 colors in the validator, so full-alpha `rgba()` colors (which serialize to a negative int32) no longer fail validation.

- Allows cell fill across different initialization types.

## 0.5.0

### Minor Changes

- Parses DSR cursor-position reports and renames the row-offset render option to `top`.

## 0.4.0

### Minor Changes

- Adds a `top` (row offset) option to `createTerm()` for region-mode rendering.

- Adds composable terminal settings that automatically revert when disposed.

## 0.3.0

### Minor Changes

- Adds pointer events and interactive hover to the Clay render pipeline, including the ability to capture mouse events.

- Adds progressive Kitty keyboard protocol support, with `"0"` to reset all progressive enhancements and numpad Enter/Add handling.

## 0.2.0

### Minor Changes

- Adds a Kitty keyboard protocol (CSI u) input parser.

## 0.1.3

### Patch Changes

- Preserves the parent background when a text background is set to default.

## 0.1.2

### Patch Changes

- Fixes WASM memory allocation and adds an ops-buffer overflow check.

## 0.1.1

### Patch Changes

- Exports the `input` module from `mod.ts`.

## 0.1.0

### Minor Changes

- Adds a terminal input parser.

- Adds ops validation backed by TypeBox schemas.

## 0.0.2

### Patch Changes

- Loads the WASM file with `node:fs/promises`.

## 0.0.1

### Patch Changes

- Fixes JSR publish by using token auth for scope authorization.

## 0.0.0

### Initial Release

- Initial release of the terminal rendering backend for Clay, compiled to WebAssembly. `render()` returns a `Uint8Array` of terminal output. Thanks [@cowboyd](https://github.com/cowboyd)!
