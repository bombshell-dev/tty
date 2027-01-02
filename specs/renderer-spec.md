# Clayterm Renderer Specification

**Version:** 0.1 (draft) **Status:** Current-state specification. Normative for
the rendering contract. Descriptive for settling surfaces.

---

## 1. Purpose

Clayterm is a terminal rendering engine. It accepts a declarative description of
a terminal UI layout, performs layout computation and cell-level diffing
internally, and returns ANSI escape byte sequences suitable for direct write to
a terminal output stream.

This specification defines Clayterm's current-state rendering contract: its
architectural model, its invariants, its stable public API surface, and its
intentional boundaries. It is written to allow future feature work to extend the
project without destabilizing the core.

This specification does not attempt to define areas of Clayterm that are still
settling. Where the project has working but evolving surfaces — including the
pointer event model and certain wrapper types — those are described in Section
12 as current implementation rather than normative contract.

Input parsing is specified separately in the
[Clayterm Input Specification](input-spec.md).

Transitions are specified separately in the
[Clayterm Transitions Specification](transitions-spec.md).

---

## 2. Scope

### In scope (normative)

- The rendering pipeline and its architectural commitments
- The frame-snapshot rendering model
- The stable public rendering API
- The directive model and core helpers
- Element identity and frame semantics
- Boundary responsibilities (what Clayterm owns and what it does not)
- Capability-gated emission (Section 7.6; the capability layer itself is
  specified in the [Terminfo Specification](terminfo-spec.md))

### In scope (non-normative, descriptive)

- Current implementation surfaces that are settling but not yet stable enough to
  freeze (Section 12)
- Implementation notes that aid understanding but do not define contract
  (Section 13)

### Out of scope

- Internal C code organization, function names, or file structure
- WASM memory layout or compilation details beyond behavioral requirements
- Performance targets or benchmark methodology
- Packaging, CI, or distribution workflow details
- Higher-level UI framework concerns (e.g., component lifecycle, reconciliation)
- Demo applications
- The crankterm project or any specific framework built on Clayterm
- Input parsing (see [Clayterm Input Specification](input-spec.md))
- Terminfo parsing and capability probing (see
  [Terminfo Specification](terminfo-spec.md)); this specification consumes the
  capability struct, it does not define it

---

## 3. Terminology

**Frame.** A single, complete rendering pass. Each frame begins with the caller
providing directives and ends with the renderer returning ANSI bytes. Frames are
independent; the renderer carries no UI tree state between them.

**Directive (op).** A plain object that declares one element of the UI tree for
a single frame. Directives are typed by an identifier field and carry layout,
styling, and content properties. The set of directives for a frame is ordered
and forms an implicit tree via open/close pairing.

**Directive array.** An ordered array of directives constituting a complete
frame description. The array is the input to the rendering transaction.

**Render transaction.** The process of accepting a directive array, performing
layout, walking render commands, diffing against the previous frame's cell
buffer, and producing ANSI byte output. A render transaction is a single,
synchronous operation from the caller's perspective.

**ANSI bytes.** A byte sequence of UTF-8–encoded ANSI escape codes and text
content that, when written to a terminal file descriptor, produces the visual
output described by the frame's directives. ANSI bytes include
cursor-positioning sequences, SGR (Select Graphic Rendition) attribute
sequences, and UTF-8 text.

**Renderer core.** The WASM module and its TS entry points that together
implement the render transaction. The renderer core owns layout computation,
render-command walking, cell-buffer diffing, and ANSI byte generation.

**Caller.** Any code that invokes Clayterm's public API to produce terminal
output. The caller owns terminal setup, IO, input handling, and application
lifecycle.

**Higher-level framework.** A component model, reconciler, or application
framework built on top of Clayterm. Examples include crankterm. Clayterm has no
dependency on any higher-level framework, and this specification does not
constrain their design.

**Term.** An instance of the Clayterm renderer, bound to specific terminal
dimensions. A Term is the object through which the caller performs render
transactions.

---

## 4. Architectural Model

_This section is normative._

### 4.1 Pipeline

Clayterm implements a rendering pipeline with the following stages:

1. **Directive acceptance.** The caller provides a complete directive array
   representing the desired UI state for a single frame.

2. **Transfer.** The renderer transfers the frame description into the WASM
   module. The transfer mechanism is an implementation detail. The normative
   requirement is that the transfer occurs as part of a single render
   transaction; the caller does not interact with the transfer mechanism
   directly.

3. **Render transaction.** The WASM module processes the frame description.
   Internally, it drives a layout engine to compute element positions and sizes,
   walks the resulting render commands to populate a cell buffer, and diffs the
   cell buffer against the previous frame.

4. **Output generation.** For each cell that differs from the previous frame,
   the renderer emits ANSI escape sequences (cursor positioning, color
   attributes, and text) into an output buffer.

5. **Output retrieval.** The caller reads the ANSI byte output.

### 4.2 Single-transaction rendering

A frame MUST be rendered in a single transaction that crosses the TS→WASM
boundary once. The caller provides the complete directive array, invokes the
render transaction, and reads the output. There are no intermediate callbacks,
yields, or partial results.

### 4.3 Frame-snapshot model

Each render transaction operates on a complete, self-contained snapshot of the
UI. The renderer MUST NOT maintain an internal component tree or UI state across
frames. Elements from the previous render MAY be supplied through their replay
directives (§8.3.4). The caller still supplies the complete frame on every
render. What the renderer does keep is its record of the terminal: the previous
frame's cells and graphic placements, and the assets the caller added
([Graphics Specification](graphics-spec.md) §5).

### 4.4 Double-buffered diffing

The renderer maintains two cell buffers: a front buffer (the previously rendered
frame) and a back buffer (the frame being rendered). After populating the back
buffer from the current frame's render commands, the renderer compares it
against the front buffer and emits ANSI bytes only for cells that differ. The
completed frame becomes the comparison baseline for the next render. This
mechanism is internal to the renderer and not directly observable to the caller.

---

## 5. Contract Layer Boundary

_This section is normative._

This specification defines the **architectural rendering contract**: the
commitments that make Clayterm what it is and that callers and framework authors
can depend on.

This specification **does not** define the following as normative:

- **The internal transfer encoding.** The mechanism by which directives are
  serialized for the WASM module — its byte format, opcode structure, and field
  encoding — is an implementation detail. The normative commitment is that the
  transfer happens within a single render transaction; the encoding is described
  in Section 12.1 as current implementation surface.

- **Validation or error semantics.** How the renderer responds to invalid input
  (malformed directive arrays, unbalanced open/close pairs) is not yet specified
  as contract. Section 9.1 defines what constitutes valid input. Behavior for
  invalid input is currently unspecified.

- **The complete set of directive properties.** The existence of the core
  directive constructors (`open`, `close`, `text`) and the core sizing helpers
  (`grow`, `fixed`, `fit`) is normative. The full set of properties accepted by
  these constructors — which layout fields, which styling options, which
  configuration groups are available — is current implementation surface
  described in Section 12.2. New property groups have been added over time and
  more may follow.

- **The return type wrapper of `render()`.** The commitment that `render()`
  produces ANSI bytes accessible as a `Uint8Array` is normative. The wrapper
  type around those bytes is current implementation surface described in Section
  12.3.

Future readers should not treat current implementation surface as identical to
the contract boundary.

---

## 6. Core Invariants

_This section is normative._

**INV-1. Zero IO.** The renderer MUST NOT perform any terminal input or output.
It MUST NOT write to stdout, read from stdin, open file descriptors, or interact
with the terminal device. The renderer produces bytes; the caller writes them.

**INV-2. Single transaction per frame.** Each frame MUST be rendered in a single
transaction that crosses the TS→WASM boundary once. The caller provides the
complete frame as a directive array and receives ANSI bytes in return.

**INV-3. Frame-snapshot independence.** The renderer MUST NOT require the caller
to maintain or provide state across frames beyond calling `render()` on the same
Term instance. Each directive array fully describes its frame, directly or
through valid element replay directives.

**INV-4. ANSI byte output.** The output of a render transaction MUST be a byte
sequence of valid UTF-8–encoded ANSI escape codes that is directly writable to a
terminal output stream without further transformation or encoding.

**INV-5. Layout/render/diff ownership.** The renderer owns the layout
computation, render-command walk, cell-buffer diffing, and ANSI byte generation
stages. The caller MUST NOT need to perform any of these operations.

**INV-6. Internal lifecycle symmetry.** The renderer's internal layout lifecycle
(begin-layout and end-layout calls to the underlying layout engine) MUST be
symmetric: both calls occur within the same render transaction, in the same
function scope.

**INV-7. Separation of concerns.** The rendering concern and the input-parsing
concern MUST remain independent. Neither MUST depend on the other's state,
types, or API surface. They MAY share a compiled WASM binary for loading
efficiency, but this is an implementation convenience, not an architectural
coupling. Both MAY consume the shared capability layer defined in the
[Terminfo Specification](terminfo-spec.md); the renderer reads capabilities and
the input parser surfaces probe responses as `CapabilityEvent` values, but
neither observes the other beyond the capability facts it carries.

---

## 7. Rendering Contract

_This section is normative._

### 7.1 Inputs

The rendering transaction accepts:

- A **directive array**: an ordered array of directive objects constituting a
  complete frame. The array MUST contain balanced open/close pairs forming a
  valid tree structure.

The directive array is the sole required input to a render transaction.

### 7.2 Rendering transaction

When the caller invokes a render transaction:

1. The renderer accepts the directive array and transfers the frame description
   into the WASM module.
2. The WASM module processes the frame: it computes layout, walks render
   commands, populates the cell buffer, diffs against the previous frame, and
   writes ANSI bytes for changed cells.
3. Control returns to the caller with the ANSI byte output available.

The render transaction is synchronous from the caller's perspective once
invoked. It MUST NOT yield, suspend, or require callbacks during execution.

### 7.3 Output

The render transaction produces ANSI bytes as a `Uint8Array`. These bytes:

- MUST be valid UTF-8
- MUST consist of ANSI escape sequences (CSI, SGR) and text content
- MUST be directly writable to a terminal file descriptor to produce the
  described visual output
- In cursor update mode, MUST represent only the cells that changed since the
  previous frame (on a Term instance that has rendered at least one prior frame)
- In line mode, MUST represent all cells in the frame as newline-separated rows

The output reflects the complete visual state of the frame. The caller SHOULD
write the output to the terminal without modification.

The output `Uint8Array` is a view over renderer-owned memory. It is valid until
the next `render()`, `update()` or `addAsset()` call on the same Term instance,
at which point the buffer may be reused or detached (§7.7, §8.7). Callers who
need to retain the output beyond that point MUST copy it.

### 7.4 Lifecycle

A Term instance is created for specific terminal dimensions. The caller provides
width and height at creation time.

Creation of a Term is asynchronous because it may involve WASM module
preparation. A Term instance MAY be used for any number of render transactions.
The Term retains its cell buffers across frames for diffing purposes.

A Term instance's dimensions MAY be changed after creation through the update
transaction (§7.7). A resized Term remains valid: it continues to accept render
transactions at the new dimensions. Creating a new Term is NOT required to
handle terminal resize.

### 7.5 Clip semantics

An element whose `props` include a `clip` group declares a **clip region**: a
rectangular bound on the cells its descendants are permitted to write. Cells
produced by descendants that fall outside this region MUST be suppressed from
the output. The clip region is determined by the element's computed layout box
and the axes selected by the `clip` group (`horizontal`, `vertical`, or both).

Clip regions stack. When clip elements nest:

- The effective clip region of an element MUST be the intersection of its own
  declared region with the effective clip region of its nearest clipping
  ancestor, if any.
- When the renderer finishes processing a clip element's subtree, it MUST
  restore the effective clip region of that element's clipping ancestor. Later
  siblings drawn within an ancestor clip MUST therefore remain bounded by that
  ancestor.
- A `clip` element whose declared region is fully outside its ancestor's
  effective region produces an empty effective region; descendants of that
  element MUST NOT contribute any cells to the output.
- A floating element with `clipTo: "attached-parent"` MUST be bounded by every
  clip region around the element it is attached to, on or off screen. With
  `attachTo: "parent"`, that includes a region the parent itself declares. With
  `clipTo: "none"`, no clip region around the floating element applies to it.

The renderer MAY impose an implementation-defined limit on the depth of clip
regions it can track. The limit itself is not normatively bounded. When a frame
nests clip regions more deeply than the renderer can track:

- All clip regions whose entry the renderer successfully tracked MUST continue
  to be honored for the remainder of the frame, including for siblings drawn
  after the over-deep subtree closes. The renderer MUST maintain push/pop
  symmetry so that exiting an untracked clip does not disturb any ancestor's
  effective region.
- Content drawn inside an untracked clip region MUST remain bounded by the
  deepest successfully-tracked ancestor clip region. The untracked region's own
  additional restriction MAY be lost.
- The renderer MUST surface the condition via the render result's error channel
  (see §12.3) before returning, so the caller can detect that some clipping was
  not applied.

#### 7.5.1 Clip offset

A `clip` group MAY declare an `offset: { x?: number, y?: number }`, a distance
in cells by which the element's content is scrolled. An element that declares
one is a **scrolled clip**. Its descendants are laid out as they would be
without the offset, then drawn, hit-tested (§12.4) and reported in `info`
(§12.3) shifted left by `x` and up by `y`. An axis that the `clip` group does
not select ignores its offset; an omitted axis is `0`.

Floating descendants (`floating`, §12.2) and their content, whatever they attach
to, are not shifted: they keep the position they would have without the offset,
and they do not count toward the content's overflow.

The offset is not animated. Descendants are shifted after transitions
(Transitions Specification) have run, so a change of offset moves them at once,
even when they declare a `position` transition.

The renderer resolves each scrolled clip's **applied offset** while rendering
the frame, on each axis the clip selects:

1. The declared offset is rounded down to a whole cell, then clamped to the
   range from `0` to the content's overflow: how far the cells its descendants
   occupy, laid out without the offset, extend past the element's content box
   (its layout box less padding and border). Content that fits gives a range of
   `0` only. When the frame's caret (§7.6) is a descendant of the clip, the
   caret's cell counts as occupied, so a caret one position past the end of the
   text can be scrolled into view.
2. When the frame's caret is a descendant of the clip, the offset then changes
   by the least distance that puts the caret's cell inside the content box. A
   caret that already sits inside leaves the offset as clamped.

When scrolled clips nest around the caret, the innermost resolves first, and
each outer clip sees the caret where the inner offsets moved it.

The applied offset is a property of this frame only. The renderer keeps no
scroll position between frames (§4.3): a caller that wants the content to stay
where the last frame left it passes the applied offset, which `info` reports
(§12.3), as the next frame's declared offset. A caller that declares `0` every
frame still sees the caret kept in view, with the content scrolled no further
than the caret needs.

### 7.6 Hardware cursor visibility and positioning

A `text()` directive MAY declare a `caret` property whose value is a
non-negative integer code-point offset into the directive's `content`. `0` means
"before the first code point"; `[...content].length` means "after the last."
Offsets in between sit immediately before the cell where the corresponding code
point would render.

The cell where a declared caret sits is the cell at which the code point at the
caret's offset would be drawn given the layout engine's text wrapping. For an
offset `N`:

- If `N < [...content].length`, the caret's cell is the display position of the
  `N`-th code point (zero-indexed) within the rendered text.
- If `N == [...content].length`, the caret's cell is one display position past
  the last rendered code point: on the same wrapped line if there is room, or at
  the start of the next line if the layout wraps at the end.
- If `N > [...content].length` or `N < 0`, behavior is unspecified; callers must
  keep offsets within bounds.

When the layout engine consumes whitespace at a wrap boundary — dropping it from
the rendered text so that neither wrapped line contains a display cell for those
code points — the caret has no display position of its own for any offset that
falls in that dropped run. In that case the caret's cell is the origin of the
following wrapped line (the display position of the first code point on that
line). This rule keeps the caret on-screen at the point where subsequent input
will land, rather than orphaning it past the end of the previous line.

When `content` is empty, the only in-range offset is `0`. In that case the
caret's cell is the text element's origin — the cell at which the first code
point of `content` would be drawn if `content` were a single space. This is a
rendering commitment implied by the presence of a `caret` declaration, and the
renderer must synthesize whatever minimal geometry is required to honor it. How
this outcome is achieved is implementation-defined.

Display position accounts for code points wider than one cell (CJK, fullwidth
forms, some emoji): such code points occupy two cells, and the caret sits at the
first cell of the pair. Cell widths are determined by the same measurement the
renderer uses to lay out the text itself.

The renderer manages the terminal's hardware cursor based on the presence of
`caret:` declarations:

- When the current frame contains one or more `caret:` declarations, the
  rendered `output` MUST, when written to the terminal, leave the hardware
  cursor visible at the cell where the first declared caret (in directive order)
  sits.

- When the current frame contains no `caret:` declarations:
  - If the previous frame contained one, the rendered `output` MUST leave the
    hardware cursor hidden.
  - Otherwise, the rendered `output` MUST NOT include cursor-visibility bytes,
    nor cursor-positioning bytes other than those that place changed cells or
    graphics ([Graphics Specification](graphics-spec.md)).

The byte-level path the renderer takes to satisfy these outcomes is
implementation-defined. The renderer MAY hide the cursor before cell writes to
prevent flicker, MAY omit such a hide for in-place edits where flicker is
acceptable, MAY emit only a CUP when the caret has moved within an
already-visible state, MAY use whatever escape-sequence path it judges
appropriate. Only the post-frame cursor state above is normative.

If more than one `caret:` declaration is present in a frame, the renderer SHOULD
use the first in directive order for the hardware cursor. Behavior for
additional declarations is intentionally unspecified, leaving room for a future
multi-cursor extension without breaking this contract.

A caret inside a scrolled clip (§7.5.1) sits at its cell after the clip's
applied offset, so it stays inside the clip's content box.

This responsibility is limited to the hardware cursor's position and visibility.
Cursor shape and blink rate remain caller-managed.

### 7.7 Update transaction

The update transaction changes a Term instance's dimensions or capability state
in place. Like the render transaction (§7.2), it is synchronous: it MUST NOT
yield, suspend, or require callbacks during execution.

**Inputs.** The update transaction accepts an ordered array of `InputEvent`
values (see [Input Specification](input-spec.md) §5), discriminated by `type`:

- A `ResizeEvent` (`{ type: "resize"; width: number; height: number }`) — a
  resize to the given character-cell dimensions. Both MUST be positive integers;
  the transaction MUST throw otherwise.
- A `CapabilityEvent` (see [Terminfo Specification](terminfo-spec.md) §6.3) — a
  capability value delivered by the input parser from a probe response.
- Any other `InputEvent` — a no-op step. It changes no state.

The Term folds each event in array order. An empty array is a no-op.

Multiple `update()` calls before the next `render()` accumulate state changes in
call order. That render MUST use the state resulting from all those calls.

A resize event whose target dimensions equal the Term's current dimensions MUST
be a no-op for that step.

**Resize semantics.** A non-no-op resize step:

1. Reallocates renderer state for the new dimensions within the Term's existing
   WASM instance and linear memory, growing the memory if required. The renderer
   MUST NOT create a new WASM module or instance.
2. Discards all diff state. The next render transaction MUST emit the frame as a
   complete redraw, so that no cell laid out at the previous dimensions can
   linger on screen.
3. Discards pointer interaction state (hover and press tracking), since cell
   coordinates under the pointer have changed. No synthetic pointer events are
   emitted.

**Capability semantics.** A `CapabilityEvent` step folds the event's `key` and
`value` into the Term's private `RuntimeCapabilities`. The updated capabilities
are observable through `term.capabilities` when the call returns. Their effects
on subsequent render transactions are defined by the capability sections of this
specification (§7.8–§7.10).

**Return value.** `update()` returns `void`. The caller must invoke `render()`
to see the effects (TINV-5).

**Memory.** WASM linear memory can only grow. An update to smaller dimensions
retains the high-water-mark allocation; memory is not reclaimed until the Term
itself is discarded. This is accepted behavior, not a defect.

**Output invalidation.** Growing linear memory detaches existing buffer views.
Output `Uint8Array`s returned by render transactions prior to a resize update
MUST NOT be used after it (this strengthens the validity window in §7.3: output
is valid until the next `render()` **or** `update()` call).

### 7.8 Capability consumption

The renderer consumes the read-only capability snapshot maintained by
`Term.update()`. A protocol that changes emitted bytes MUST define its gating
capability, output, and invalidation rules in its own section of this
specification or a companion specification: synchronized output (§7.9), pointer
shape (§7.10), window title (§7.12), hyperlinks (§7.13), underline style and
color (§7.14), thin border sides (§7.15), color compositing (§7.16), group
opacity (§7.17), color encoding
([Color Encoding Specification](color-encoding-spec.md)), and Kitty graphics
([Graphics Specification](graphics-spec.md)).

### 7.9 Synchronized output (DEC mode 2026)

When the `syncOutput` runtime capability is true, each full-screen frame
(§8.2.1) is wrapped in Synchronized Output mode 2026 — Begin Synchronized Update
(`CSI ? 2026 h`) before the frame's first emitted byte and End Synchronized
Update (`CSI ? 2026 l`) after its last. The terminal buffers everything between
the pair and presents it as one atomic repaint, so a frame never tears
mid-update.

**Capability evidence.** `syncOutput` is raised only on positive evidence. Two
runtime channels feed the `sync-output` `CapabilityEvent` (input-spec §5,
terminfo-spec §6.3): a DECRPM 2026 reply to the probe (`CSI ? 2026 $ p`) —
values 1, 2, and 3 (set, reset, permanently set) report support, 0 and 4 report
none — and an XTGETTCAP `Sync` reply, whose sequence value is discarded in favor
of the mode 2026 form (terminfo-spec §6.3). Detection may also seed the field
positively: static `Capabilities` carry `syncOutput`, raised by the `Sync`
extended capability in the parsed terminfo entry and by the `TMUX` environment
variable (terminfo-spec §7.1, §7.2). Evidence follows TINV-3 precedence: probe
replies outrank detect-time seeding in both directions, so a DECRPM 0 or 4 reply
turns the capability off even when detection seeded it. Without positive
evidence the field stays false and no frame is wrapped.

**Invalidation and timing.** The renderer reads the capability snapshot at each
render transaction, so a capability flip takes effect on the next rendered
frame. No invalidation signal exists, and none is required: a flip between
frames changes only whether the next frame is wrapped.

**Normative rules:**

- When `syncOutput` is false, the renderer MUST NOT emit `?2026h` or `?2026l`.
- When `syncOutput` is true, the renderer MUST wrap each full-screen frame in
  the BSU/ESU pair. Line mode (§8.2.2) is never wrapped: inline output may be
  interleaved with foreign content, and an unterminated synchronized block would
  suppress it.
- A full-screen render whose diff produces no cell changes and no caret
  transition MUST emit no cell bytes and no BSU/ESU pair, even when `syncOutput`
  is true. The renderer decides after the diff, so no-op frames carry neither
  the wrap prefix nor the suffix. Sequences appended after the frame (§7.10,
  §7.12) are emitted as their own sections define.
- Terminals that receive the sequences without supporting the mode ignore it by
  design; the probe still refines behavior for terminals that report mode 0
  or 4.

This section discharges the synchronized-output deferral recorded in §7.8.

### 7.10 Pointer shape

An `open()` directive MAY declare a `cursor` property naming the mouse pointer
shape to show while the pointer is over the element. Values are the kitty
pointer shape names (the CSS `cursor` keywords): `default`, `none`,
`context-menu`, `help`, `pointer`, `progress`, `wait`, `cell`, `crosshair`,
`text`, `vertical-text`, `alias`, `copy`, `move`, `no-drop`, `not-allowed`,
`grab`, `grabbing`, `e-resize`, `n-resize`, `ne-resize`, `nw-resize`,
`s-resize`, `se-resize`, `sw-resize`, `w-resize`, `ew-resize`, `ns-resize`,
`nesw-resize`, `nwse-resize`, `zoom-in`, `zoom-out`. Any other value MUST be
treated as absent and MUST NOT reach the output. The property does not affect
layout or cell output.

The gate is `RuntimeCapabilities.pointerShape` (see
[Terminfo Specification](terminfo-spec.md) §6.3). While it is `false`, the
renderer MUST NOT emit OSC 22.

**Resolved shape.** While the capability is `true`, each render resolves one
shape:

- `default` when the render options carry no `pointer`.
- Otherwise, the `cursor` of the last declaring element in hit-test order (the
  order behind `pointerenter` events, §12.4), or `default` when none declares
  one. Ancestors precede descendants, so the innermost element wins. A floating
  element in `"capture"` mode hides the elements beneath it; one in
  `"passthrough"` mode lets them decide.

Replayed elements participate as direct directives would. Resolution and output
are identical in line mode (§8.2.2).

**Output.** The Term tracks the shape it last emitted, starting at `default`.
When the resolved shape differs, the render MUST append `ESC ] 22 ; <shape> ST`
to `output` after the frame's cell bytes and record the new shape. Otherwise it
MUST NOT emit OSC 22.

**Updates.** Capability changes and resize MUST leave the recorded last emitted
shape unchanged. While `pointerShape` is `false`, renders MUST NOT emit a shape
change, including a reset to `default`. If the capability becomes `true` again,
the next render compares its resolved shape with the recorded last emitted shape
as defined by **Output** above.

**Reset to default.** OSC 22 set cannot pop, so the Term resets the pointer by
setting `default`. While the capability is `true`, a render that resolves
`default` emits it per **Output** above. To reset before exit, the caller
renders a frame without `pointer` while the capability is `true` and writes the
result's `output`.

### 7.11 Cell coverage

Layout positions and sizes may be fractional. An element covers a cell when the
cell's center lies inside the element's bounding box, counting its top and left
edges and not its bottom and right edges. The renderer draws an element, and
applies its clip rect, on exactly the cells it covers, and the pointer is over
an element when its cell is covered.

**Rectangle edges.** A rectangle background (`bg`) that fully covers at least
one cell also draws on partially covered cells. The renderer fills every cell
the box fully covers, and draws each cell the box covers only part of along one
edge, beside a fully covered cell, as an edge cell. An edge cell shows the
fraction the box covers, rounded to the nearest eighth of the cell, as a block
element glyph whose two colors are the background color and the cell's
background before the rectangle drew (the paper). A cell rounded to no coverage
is left as it was, and one rounded to full coverage is filled.

- The renderer prefers the left eighth blocks (U+258F–U+2589) for left and right
  edges and the lower eighth blocks (U+2581–U+2587) for top and bottom edges.
  Coverage on the right or top of a cell uses the complementary glyph with the
  colors swapped.
- The terminal's default background has no foreground form. When the color that
  would be the glyph's foreground is the default background, the cell uses the
  other color as foreground with a right or upper block (U+2595 one eighth,
  U+2590 half, U+2594 one eighth, U+2580 half), and the coverage rounds to none,
  one eighth, half or full. When both colors are the default background, the
  cell is filled when the box covers at least half of it and left as it was
  otherwise.
- When the cell already shows an edge of another box on the opposite side, and
  the two rounded portions together span the cell, the paper is that box's
  background color. Boxes that meet inside a cell show both of their colors, in
  either paint order.
- When two edges cover the same side of a cell and the later edge covers at
  least as much as the earlier one, draw the later edge against the paper
  beneath both edges. The uncovered part retains that paper.
- When two opposite edges share a cell and their rounded coverage leaves a gap,
  draw the larger portion against the paper beneath both edges. On a tie, draw
  the portion at the top or left of the cell. If a right or upper block would
  round that portion to a full cell, use a half block to keep the gap visible.
  Overlapping edges paint in order.
- A cell the box covers only part of along both axes (a corner) is left as it
  was, except for the fractional fill rules below.
- An edge cell clears the cell's character, combining marks, underline and link
  like any other background fill. Clip rects still apply by covered cells.

**Fractional fills.** Identical geometry and paint produce the same result
whether or not the element declares a transition. A rectangle whose four edges
fall on cell boundaries uses whole cells without fitting blocks.

On a truecolor terminal, fit the fractional edges and corners of a named opaque
RGB rectangle over plain RGB paper. The rectangle must fit within the viewport,
cover at least one whole cell and have no clipping, border or rounded corners.
Over text, links, marks, rules or existing edge cells, use the ordinary edge
rules above and leave corners alone.

For consecutive rectangles that meet these conditions, fit each shared cell
once. Intervening text interrupts the fit only in the cells it paints. A label
inside a box leaves the fit at a distant edge unchanged. Later paint hides
earlier paint wherever they overlap. A fully hidden fill has no effect on glyph
choice or color. A rectangle that fills the whole cell becomes the paper for
subsequent fills. When a single fitted edge shares a gap with an ordinary edge,
apply the ordinary gap rule to the original colors before blending. A
translucent background over the edge tints those colors too.

- Show a single straight edge with the nearest block between one and seven
  eighths, even when the actual coverage rounds to zero or eight eighths. When
  the fill covers the right half after rounding, use ▐ (U+2590) with the fill on
  the foreground side. This keeps the edge aligned with the right quadrants on
  terminals that round half blocks outward. Use the rounded coverage for the
  ordinary gap rule.
- When two solid fills cover a cell and meet along one straight seam, use their
  original colors. Round the left or lower portion to the nearest eighth,
  rounding ties up and keeping at least one eighth on each side. A letter with
  an inherited background that the later edge erases leaves the same seam as an
  empty label.
- For a corner or other combination of visible fills, fit the closest eighth
  block or quadrant. Each side takes the average visible color on that side,
  weighted by area.
- Keep a band of paper visible between separated fills. Use a block parallel to
  the gap and leave the side containing the gap's midpoint on paper. If the
  midpoint falls exactly on a block boundary, either side may show the paper.
  Choose the closer fit, preferring ink above or to the left on a tie. Prefer a
  horizontal gap when both orientations occur.

**Labels.** When such a rectangle contains a single text label as its only
layout child, keep the label off the fractional left and right edges. If a line
would replace an edge, move the entire label one column inward only if every
line then fits in whole cells of the rectangle. Otherwise leave every line in
its covered-cell position. This changes only where the label and its caret are
drawn. Layout and pointer hit testing still use the original bounds.

A rectangle that fully covers no cell, such as one smaller than a cell, draws on
its covered cells. So does the background of an element that declares a border
side (§12.2), including a thin one (§7.15), so the fill and the border end on
the same cells.

**Translucent edges.** A translucent background (`0 < α < 255`) keeps the glyphs
beneath it (§7.16), and an edge glyph would replace them. Its edge cells
therefore depend on what the cell holds before the rectangle draws:

- An empty cell, one that shows a blank no text drew, with no underline or
  overline, becomes an edge cell. The spaces in a text are part of it, so a line
  of text is never broken up by edge glyphs. The glyph's two colors are the
  paper and the source composited over the paper. Where the paper is unknown and
  `α < 128`, the cell is left as it was.
- When opposite edges meet inside a cell, composite each box over the paper
  beneath both. For two rectangles that meet the fractional fill conditions
  above except for opacity, use their unrounded bounds to determine whether they
  touch. Ignore floating-point roundoff between a box's end and its neighbor's
  start. Use the start of the right or lower box as the shared boundary. Round
  the left or lower portion once, as for solid fills. Keep at least one eighth
  of each color in either paint order.
- Any other cell, corners included, is tinted when the box covers it and left as
  it was otherwise. Over another rectangle's edge cell the tint applies to both
  of the glyph's colors.

Except for the label adjustment above, borders, text, and pointer hit testing
follow covered cells. Text or a border side without a `bg` that draws on an edge
or corner cell replaces its glyph and takes the background of the topmost
rectangle that covers the cell, as if every rectangle had drawn on its covered
cells. A label at the fractional edge of its box is therefore always on the
box's background.

### 7.12 Window title

The render options MAY carry a `title` string naming the terminal window title.
The property does not affect layout or cell output.

Each Term uses at most one entry on the terminal's title stack. It pushes that
entry when a title first appears and pops it when the title goes away, so the
stack returns to its prior depth whenever the Term shows no title.

**Cleaned title.** The renderer removes C0 controls (U+0000–U+001F), DEL
(U+007F), and C1 controls (U+0080–U+009F) from `title`. These characters could
end the OSC string early and inject other sequences. A render resolves no title
when `title` is absent or its cleaned value is empty, and otherwise resolves the
cleaned value. With no title, the terminal shows its own title.

**Length cap.** A resolved title holds at most 4096 bytes of UTF-8. When the
cleaned value is longer, the renderer truncates it to the longest prefix of
whole code points that fits in 4096 bytes, and the truncated value is the
resolved title. A render that appends `ESC ] 2 ; <title> ST` with a truncated
title MUST report a `"TITLE_TOO_LONG"` error (§12.3). A render that emits no
title sequence MUST NOT report it, so an unchanged long title reports once, on
the render that first emits it.

**Output.** The Term tracks the title it last emitted, starting at no title.
Each render compares its resolved title with the recorded title:

- From no title to a title, the render MUST append `CSI 22 ; 2 t` followed by
  `ESC ] 2 ; <title> ST` to `output` and record the title. The push saves the
  terminal's own title on its title stack.
- From one title to a different title, the render MUST append
  `ESC ] 2 ; <title> ST` to `output` and record the title.
- From a title to no title, the render MUST append `CSI 23 ; 2 t` to `output`
  and record no title. The pop restores the title the push saved.
- Otherwise the render MUST NOT emit a title sequence.

A title sequence follows the frame's cell bytes and any pointer shape sequence
(§7.10), outside the synchronized-output wrap (§7.9). Resolution and output are
identical in line mode (§8.2.2). Capability changes and resize MUST leave the
recorded title unchanged.

**Reset before exit.** To restore the terminal's own title before exit, the
caller renders a frame without `title` and writes the result's `output`.

**No capability gate.** Terminals that do not implement OSC 2 or the title stack
ignore the sequences, so no capability gates them.

### 7.13 Hyperlinks

A `text()` directive MAY declare an `href` string. The visible cells of that
text link to the target, including spaces within the text and text on each
wrapped row. Surrounding padding and borders are outside the link. Adding a link
leaves layout, text measurement, and pointer events unchanged.

An absent or empty `href` creates no link. A target MUST be printable ASCII
(U+0020 through U+007E), and the caller percent-encodes anything else, so
`https://example.com/café` is passed as `https://example.com/caf%C3%A9`. The
renderer emits a valid target unchanged. A target with any other character
renders the text unlinked, and the renderer reports `"INVALID_HREF"` (§12.3).

Changing a cell's resolved target counts as a cell change under §7.3. The
renderer emits hyperlinks using
[OSC 8](https://gist.github.com/egmontkob/eb114294efbcd5adb1944c9f3cb5feda)
without a capability gate. In line mode (§8.2.2), each row stands on its own,
with no hyperlink active at a row-separating newline. No hyperlink remains
active after a frame.

### 7.14 Underline style and color

A `text()` directive MAY declare an `underline` style and an `underlineColor`.
Values of `underline` are the CSS `text-decoration-style` keywords: `"solid"`,
`"double"`, `"dotted"`, `"dashed"`, and `"wavy"`; any other value is invalid
directive input (§9.1), which `validate()` reports and the packer rejects with a
`TypeError`. `underlineColor` accepts the color values of §8.5. Neither property
affects layout, text measurement, or pointer events.

The underline covers the glyph cells emitted by that text directive, including
spaces within the text and text on each wrapped row, the same cells that
`props.bg` paints (§8.3.3). An absent `underline` draws no underline, unless the
directive sets the underline attribute flag (§12.2), which draws `"solid"`. When
both are present, `underline` decides the style. An `underlineColor` without an
underline has no effect.

**Color resolution.** `underlineColor` resolves like a foreground field (§8.5),
with the terminal's own underline color as its default: the terminal draws an
underline in the cell's foreground color unless told otherwise. So:

- An absent `underlineColor`, or `currentcolor`, resolves to that default. The
  underline follows the text's resolved foreground, and the renderer emits no
  underline color.
- A palette keyword resolves to that palette entry.
- `CanvasText` and `Canvas` resolve to the probed theme foreground and
  background (terminfo-spec §6.4) as opaque sRGB colors, using the theme in
  effect when the frame renders. When the theme has not reported that color,
  they resolve to the default.
- A color with alpha 0, such as `transparent`, draws no underline. The
  directive's cells are not underlined, whatever its `underline` style or
  underline attribute flag says, because a terminal cannot draw a transparent
  underline and would draw it opaque.
- Any other color resolves to sRGB and composites over the cell's background
  (§7.16).

**Gate.** The gate is the static `styledUnderline` capability (terminfo-spec
§6.1). While it is `false`, every underline style renders as `"solid"` and the
renderer MUST NOT emit SGR `58` or `59`. A terminal without styled underlines
may read the parameters of SGR `4:N` or `58` as other attributes, so nothing
beyond SGR `4` reaches it.

**Output.** Underline attributes are part of a cell's SGR attributes and follow
the SGR reset that precedes them (§7.3). For each cell:

| Resolved underline | Emitted                                       |
| ------------------ | --------------------------------------------- |
| none               | nothing                                       |
| `"solid"`          | `CSI 4 m`                                     |
| `"double"`         | `CSI 4:2 m` (`CSI 4 m` while the gate is off) |
| `"wavy"`           | `CSI 4:3 m` (`CSI 4 m` while the gate is off) |
| `"dotted"`         | `CSI 4:4 m` (`CSI 4 m` while the gate is off) |
| `"dashed"`         | `CSI 4:5 m` (`CSI 4 m` while the gate is off) |

While the gate is on, an underlined cell whose underline color resolves to a
palette entry or an sRGB color also carries that color, encoded as SGR `58` for
the active color tier ([Color Encoding Specification](color-encoding-spec.md)
§6). A cell whose underline color resolves to the default carries no SGR `58`;
the preceding reset leaves the default in effect.

Changing a cell's resolved underline style or underline color counts as a cell
change under §7.3. Resolution and output are identical in line mode (§8.2.2).

### 7.15 Thin border sides

A border side (§12.2) MAY declare the width `"thin"`: a line thinner than a
cell, like CSS `border-width: thin`. A thin side is enabled. It takes the side's
resolved foreground color (§12.2), and its `bg` has no effect.

- A thin `left` or `right` side takes one cell, as a side of width 1 does. It
  draws at the outer edge of that cell: `▏` (U+258F) on the left and `▕`
  (U+2595) on the right. When the element also has a `top` or `bottom` side of
  nonzero numeric width, it draws `│` instead, so that it meets the corner
  glyphs (§12.2) at the center of the cell.
- A thin `bottom` side reserves no layout space. It draws as an underline across
  every cell of the element's bottom row, in the side's resolved color, as the
  output of §7.14. A structured bottom side MAY declare a `style`, one of the
  §7.14 underline styles, defaulting to `"solid"`; any other value is invalid
  directive input (§9.1). The underline is subject to the §7.14 gate. While the
  gate is off, the terminal draws the underline in each cell's foreground, so
  the renderer gives the side's resolved color to the bottom row's blank cells,
  as for a thin top side.
- A thin `top` side reserves no layout space. It draws as an overline (SGR `53`)
  across every cell of the element's top row. A terminal draws an overline in
  each cell's foreground, solid, and has no way to set either, so the renderer
  gives the side's resolved color to the top row's blank cells and leaves the
  foreground of cells holding glyphs alone. A `style` on a thin top side has no
  effect. Terminals that do not support SGR `53` ignore it, so it is not gated.

A thin line's color composites over each cell's background (§7.16).

A thin side whose resolved color has alpha 0, such as `transparent`, draws
nothing, and a thin left or right side in such a color takes no cell. Thin sides
affect neither layout nor pointer events, and no corner glyph joins them (a
corner needs both adjacent sides to take a cell).

A thin top or bottom line covers its row from the element's left edge to its
right edge, including padding and border cells, after clipping (§7.5). It is
painted with the element's background, before the element's children, so:

- A child's background fill on that row replaces the line in the cells it fills,
  as it replaces any background.
- A text directive with its own underline (§7.14) replaces a thin bottom line in
  its glyph cells. A text directive without one keeps a thin bottom line already
  in its glyph cells, but not another text's underline, the way an omitted `bg`
  keeps the cell background, so text on that row reads as underlined or
  overlined edge to edge.
- An element without a background still draws its lines over whatever the cells
  already hold, keeping their characters and attributes.

An element whose height is zero has no rows and draws no thin top or bottom
line. When an element is one row tall, both lines fall on that row.

### 7.16 Color compositing

Every sRGB color carries an alpha channel (§8.5). The renderer composites each
color onto the cell buffer in draw order: the layout engine's render-command
order for the frame (painter's order). A cell's colors after the frame is drawn
are its colors after every directive that covers it has been composited.

**Source and destination.** The source is the directive's resolved color, after
the field resolution of §8.5 (foreground inheritance, `currentcolor`, and system
colors). An inherited or `currentcolor` color keeps the alpha of the color it
resolves to. A terminal-themed color is opaque (§8.5), and so is a cross-field
`Canvas` or `CanvasText` resolved to a probed theme color. The destination is
the cell's current background, for a background source and for a glyph's
foreground alike: a new glyph is drawn over the cell's background, not over the
glyph it replaces. The one exception is the tint a translucent element
background applies to the content beneath it (see **Backgrounds**), whose
destinations are the glyph's foreground and underline color.

**Blending.** When the destination's RGB is known, compositing is source-over,
per R, G and B channel, with `α` in 0–255:

```
out = round((src × α + dst × (255 − α)) / 255)
```

The result is an opaque sRGB color. Compositing operates on 24-bit RGB and
happens before color encoding: the renderer encodes the composited result for
the active color tier ([Color Encoding Specification](color-encoding-spec.md)
§7.4).

A destination's RGB is known when it is an sRGB color, or a terminal-themed
color that the theme has reported: `theme.background` for the default
background, `theme.foreground` for the default foreground, and
`theme.palette[n]` for palette entry `n`, from the theme in effect when the
frame renders (terminfo-spec §6.4).

**Unknown destinations.** A palette entry or terminal default color the theme
has not reported has no RGB value the renderer can blend with, and the renderer
never guesses one (§8.5). Over such a destination, the result is whichever of
the two colors the source is nearer to:

- `α ≥ 128`: the source color, opaque.
- `α < 128`: the destination, unchanged. It stays terminal-themed and emits as
  §8.5 specifies.

This is the same rule unreported terminal-themed colors follow in transitions
(Transitions Specification §7.4).

A glyph's foreground or a line over an unknown background is the exception: it
takes the source color, opaque, at any `α > 0`. Its nearer endpoint below
`α = 128` would be the background's own color, which a terminal cannot show as a
foreground without knowing its RGB value.

The tint a translucent element applies to a glyph's foreground or underline
color (see **Backgrounds**) leaves an unknown color unchanged at any `α`. Taking
the source color would hide the glyph on a background that also takes it. The
colors of a rectangle's edge cell (§7.11) are backgrounds and follow the rule
above.

**Backgrounds.** For each cell covered by a background (`open({ bg })`,
`text({ bg })`, or a border side's `bg`):

- `α = 255` replaces the cell's background. For an element background, it also
  replaces the cell's glyph with a space.
- `α = 0` leaves the cell unchanged. This is equivalent to omitting `bg`.
- `0 < α < 255` composites the source over the cell's background. For an element
  background, the cell keeps its glyph and the glyph's text attributes, and the
  source also composites over the glyph's foreground and over its underline
  color. A translucent element tints the content beneath it. An underline in the
  default underline color stays so, and follows the tinted foreground.

Where opposite sides of one border share a cell, because the element is one row
tall or one column wide, one `bg` applies: the bottom side's over the top's and
the right side's over the left's, unless that side's has `α = 0`.

**Foregrounds.** A glyph's foreground (`text({ color })`, or a border side's
`color`) composites over the cell's background, after any background from the
same directive has been applied. The result is the glyph's foreground. A cell
holds one glyph, so glyphs never blend with each other: a new glyph replaces the
old one, and only its color is composited. A glyph whose source foreground has
`α = 0` is not drawn: the cell keeps its existing glyph, foreground, and text
attributes.

**Lines.** An `underlineColor` (§7.14) and the color of a thin top or bottom
side (§7.15) composite over the cell's background like a glyph's foreground,
after any background from the same directive has been applied.

**Terminal-themed colors in output.** A cell whose color is still a terminal
default or a palette entry (nothing was drawn over it, or only colors with
`α = 0`, or colors with `α < 128` over an unreported color) MUST be emitted as
that default or entry, so the terminal's own color shows. A cell whose color
results from blending MUST be emitted as an explicit color.

**Theme changes.** Compositing reads the theme at render time. A `term.update()`
that changes `theme.foreground`, `theme.background`, or `theme.palette` (§7.7)
takes effect on the next `render()`, and cells whose composited color changes
are re-emitted by normal diffing (§4.4).

**Line mode.** Compositing is identical in line mode (§8.2.2).

### 7.17 Group opacity

An element with `opacity` (§12.2) below 1 draws as a group: the element and
every directive nested inside it are drawn first, and the result is then
composited over what the cells held before, at the element's opacity. Content
inside the group composites with other content of the group (§7.16) as it would
at full opacity, so a box in the group that covers another box in the group
hides it, and neither shows the content beneath the group through the other.

`opacity` is a number from 0 to 1. Values outside that range are clamped to it.
The renderer works at 8 bits: the group's alpha is `α = round(opacity × 255)`.
At `α = 255` the element draws as if it declared no `opacity`. At `α = 0` the
group changes no cell, though the element still lays out, takes its space, and
is hit tested (§12.4) and reported in render info (§12.3).

**Flattening.** The renderer draws the group's directives in painter's order, as
it draws any others. When the group's last directive has been drawn, each cell
the group changed is flattened: with `B` the cell as it was before the group's
first directive and `A` the cell after its last, the cell becomes a mix of the
two. A cell the group did not change stays as it is. Mixing two colors `b` (from
`B`) and `a` (from `A`) is

```
out = round((a × α + b × (255 − α)) / 255)
```

per R, G and B channel, when the RGB of both is known (§7.16). The result is an
opaque sRGB color. Otherwise the nearer color wins, as over an unknown
destination in §7.16: `a` at `α ≥ 128` and `b` below. The exceptions are noted
below. A color that is the same in `B` and `A` stays as it is.

A cell holds one glyph (§7.16), so flattening chooses whose glyph the cell
shows:

- **The group drew a glyph.** `A` shows a glyph other than `B`'s, and not a
  blank space where `B` showed a glyph. The cell shows `A`'s glyph, with its
  text attributes, underline style and hyperlink. Its foreground is a mix of
  `B`'s background and `A`'s foreground, as a glyph drawn at `α` over what was
  beneath, and its underline color is mixed the same way. Over a background
  whose RGB is unknown, the glyph takes `A`'s foreground at any `α > 0`, as a
  glyph does over an unknown background in §7.16.
- **The group covered a glyph.** `B` showed a glyph and `A` shows a blank space
  in its place, because an opaque background in the group replaced it. Where the
  RGB of `B`'s foreground and of `A`'s background are both known, the cell keeps
  `B`'s glyph, text attributes, underline style and hyperlink, with its
  foreground a mix of `B`'s foreground and `A`'s background: the glyph shows
  through the group at `1 − α`. The underline color is mixed the same way. Where
  either is unknown, the cell is `A` at `α ≥ 128` and keeps `B`'s glyph and
  foreground below.
- **Otherwise** `A` and `B` show the same glyph, one the group tinted (§7.16) or
  left alone. The cell keeps it, with its foreground a mix of `B`'s and `A`'s,
  and its underline color mixed the same way. An unknown color stays as it is at
  any `α`, as a tint leaves it (§7.16).

In every case the cell's background is a mix of `B`'s and `A`'s. A wide glyph
the cell shows keeps the cell after it blank, whichever glyph that cell would
otherwise show. Flattening reads the theme at render time, as compositing does
(§7.16).

**Nesting.** A group inside a group flattens when its own last directive has
been drawn, into the enclosing group, which flattens in turn. Opacities
therefore multiply: a group at 0.5 inside a group at 0.5 draws its content at
0.25 over what is beneath both.

**Floating elements.** A floating element (§12.2) inside a group draws with the
other floating elements of its `zIndex`, after the tree it is declared in, so it
cannot join the group's flattening. It forms a group of its own instead, whose
opacity is the product of its own and that of every enclosing group. Where it
overlaps the rest of the group, the rest of the group shows through it.

**Graphics.** A graphic ([Graphics Specification](graphics-spec.md)) inside a
group draws at full opacity. The cells around it flatten as above.

**Capacity.** The renderer holds the cells of unflattened groups in a fixed
amount of storage, at least two full grids of cells across all groups open at
once, and tracks at least 16 nested groups. A group that does not fit draws at
full opacity, as part of the enclosing group if any, and the render reports an
`"OPACITY_CAPACITY_EXCEEDED"` error (§12.3).

**Line mode.** Group opacity is identical in line mode (§8.2.2).

---

## 8. Public Rendering API

_This section is normative. Only items with high confidence of stability are
included. See Section 5 for what this section does and does not freeze._

### 8.1 Term creation

```
createTerm(options: {
  width: number;
  height: number;
  terminfo?: TerminalInfo;
  assetBytes?: number;
}): Promise<Term>
```

Creates a new Term instance bound to the specified terminal dimensions. The
returned promise resolves when the renderer is ready. The `width` and `height`
parameters specify the terminal dimensions in character cells.

The optional `terminfo` value (from `detectTerminal()`; see
[Terminfo Specification](terminfo-spec.md) §10.1) initializes the Term's private
`RuntimeCapabilities` from the static `Capabilities` it carries. When omitted,
the Term uses the §7.1 baseline. The renderer resolves its color encoding from
this capability snapshot; the derivation rule and downmapping behavior are
specified in the [Color Encoding Specification](color-encoding-spec.md).

The optional `assetBytes` limits the bytes of assets the Term stores
([Graphics Specification](graphics-spec.md) §5.1).

### 8.2 Render invocation

```
term.render(ops: Op[], options?: RenderOptions): <result containing ANSI bytes as Uint8Array>
```

Accepts an ordered array of directive objects and performs a render transaction
as defined in Section 7. Returns the ANSI byte output as a `Uint8Array`.

The optional `options` parameter controls the rendering mode. See Section 8.2.1
and 8.2.2 for the two available modes. Its optional `title` sets the window
title (§7.12).

The return type is specified here only to the extent that the ANSI bytes MUST be
accessible as a `Uint8Array`. The precise shape of the return value — whether it
is a bare `Uint8Array`, a wrapper object, or a structure carrying additional
data — is part of the current implementation surface described in Section 12.3
and is not locked down by this specification.

#### 8.2.1 Cursor update mode (default)

When `mode` is omitted, the renderer operates in cursor update mode. Output
consists of ANSI bytes with absolute CUP (`\x1b[row;colH`) cursor positioning
for each changed cell. Only cells that differ from the previous frame are
emitted, making this efficient for full-screen UIs where most of the screen is
static between frames.

The optional `row` parameter specifies a 1-based row offset for CUP positioning.
This allows the caller to render into a region of the terminal starting at a row
other than the top. The offset is applied to all emitted cursor positions. When
omitted, it defaults to 1.

#### 8.2.2 Line mode

When `mode` is `"line"`, the renderer emits all cells as newline-separated rows
without CUP positioning. Every cell is written regardless of whether it changed
since the previous frame. The front buffer is updated so that a subsequent
cursor update mode render can diff efficiently.

Line mode is intended for inline region rendering where the caller manages
cursor positioning externally and the output must work in pipes or non-alternate
screen contexts.

### 8.3 Directive constructors

Directives are created using constructor functions that return plain objects.
The caller assembles these into an array. This pattern — functions returning
plain directives, composed into arrays — is normative. A builder, fluent, or
mutation-based API is explicitly rejected.

#### 8.3.1 open

```
open(id: string, props?): OpenElement
```

Creates an element-open directive. The `id` parameter provides an identity for
the element within the frame, used by the underlying layout engine for element
tracking and hit-testing. IDs MUST be unique within a frame; passing duplicate
IDs is undefined behavior. The optional `props` parameter carries configuration
for layout, styling, and behavior.

Elements opened with `open()` MUST be closed with a corresponding `close()`
directive later in the same directive array.

The set of properties accepted by `props` is part of the current implementation
surface described in Section 12.2. This specification defines the existence and
signature of `open()` normatively but does not freeze the complete property
surface, which has been extended incrementally and may continue to grow.

#### 8.3.2 close

```
close(): CloseElement
```

Creates an element-close directive. Each `close()` MUST correspond to a
preceding `open()`.

#### 8.3.3 text

```
text(content: string, props?): Text
```

Creates a text directive. The `content` parameter provides the text string to
render. The optional `props` parameter carries text styling configuration.

Text directives MUST appear between a matching open/close pair.

When `props.bg` is provided, the renderer MUST apply that background color only
to cells occupied by glyphs emitted by that text directive. It MUST NOT fill
trailing cells or other cells in the text element's bounding rectangle that are
not occupied by emitted glyphs. When `props.bg` is omitted, text rendering MUST
NOT override the background already present in each glyph cell; element
backgrounds established by `open({ bg })` remain in effect, and the terminal
default remains in effect where no element background applies.

When `props.href` is provided, the glyph cells emitted by that text directive
link to it (§7.13).

When `props.underline` is provided, the glyph cells emitted by that text
directive are underlined in that style, in `props.underlineColor` when it is
provided (§7.14).

**Grapheme cluster preservation.** When `content` contains grapheme clusters — a
base codepoint followed by one or more combining marks (Unicode codepoints with
`wcwidth` ≤ 0) — the renderer MUST preserve and emit the full cluster. Combining
marks MUST NOT be silently dropped. Combining marks do not advance the cursor
position; they are attached to the preceding base codepoint's cell and emitted
immediately after the base codepoint's bytes in the output stream. A cell
occupied by a grapheme cluster with combining marks MUST be treated as changed
(and thus emitted) when any mark in the cluster changes between frames.

The set of styling properties accepted by `props` is part of the current
implementation surface and may be extended.

#### 8.3.4 Element replay

```ts
let sidebar = previous.info.get("sidebar")!;
let next = term.render([
  open("root", rootProps),
  sidebar.replay,
  close(),
]);
```

Each `ElementInfo` MUST contain a `replay` field whose value is an `Op`. It can
be placed directly in a directive array as a substitute for that entire element,
from its `open()` through its matching `close()`, including all descendants. Its
representation is opaque. Callers can reuse unchanged elements without
rebuilding their directives or packing their contents into the transfer buffer.

A replay is equivalent to supplying the element's original directives in that
position. Layout, pointer handling, caret placement, and transitions use the new
render's context and options. Replayed elements and their descendants provide
fresh `ElementInfo` in the result.

A replay is valid until the next render completes. `update()` and renders that
throw do not expire it. To reuse the element again, obtain its replay from the
new result. Using an expired replay is invalid input (§9.1).

#### 8.3.5 graphic

```
graphic(props: GraphicProps): Graphic
```

Creates a directive that draws part of an asset in the element that contains it.
Its properties and behavior are defined in the
[Graphics Specification](graphics-spec.md) §6.

### 8.4 Sizing helpers

These functions produce sizing-axis values for use in element layout
configuration:

```
grow(): SizingAxis
```

The element expands to fill available space in the parent along this axis.

```
fixed(value: number): SizingAxis
```

The element has a fixed size of `value` cells along this axis.

```
fit(min?: number, max?: number): SizingAxis
```

The element sizes to fit its content, optionally constrained by minimum and
maximum bounds.

### 8.5 Color values

```
rgba(r: number, g: number, b: number, a?: number): number
```

Packs color channel values (each 0–255) into a single 32-bit integer in ARGB
format. Alpha defaults to 255 (fully opaque). The returned value is used
wherever the directive model expects a color.

The top byte of a packed number is its alpha, in every color field. A raw
`0xRRGGBB` number therefore has alpha 0 and is fully transparent; use `rgba()`
or a color string to write an opaque color. Colors with alpha below 255
composite as defined in §7.16.

**Color values.** A color value is either a packed ARGB `number`, as produced by
`rgba()`, or a CSS color `string`. Every directive field described as a color —
`open({ bg })`, `border.color`, `border.bg`, the `color` and `bg` fields of
structured border sides, and `text({ color, bg })` — accepts both forms. Each
color string is parsed at the transfer-encoding boundary (§9.2), so color
strings MUST NOT appear in the transfer encoding. Every color string except a
system color or `currentcolor` resolves to packed sRGB ARGB, and its wire,
retained directive, and cell encoding is bit-identical to the equivalent
`rgba()` value. System colors and `currentcolor` depend on where the directive
sits in the rendered frame and on the terminal's theme, so the renderer resolves
them when the frame renders, not when the directive is packed (see **Render-time
resolution** below).

**Color string grammar.** A color string is one of the following CSS Color
Module Level 4 forms. Function names and keywords are case-insensitive. Leading
or trailing whitespace is not permitted.

- **Hex.** `#` followed by exactly 3, 4, 6, or 8 hexadecimal digits. The 3- and
  4-digit forms expand by doubling each digit: `#f80` is `#ff8800`, and `#f80a`
  is `#ff8800aa`. The 4- and 8-digit forms supply alpha as their final digit
  pair (or digit, doubled).
- **Named colors.** The CSS named color keywords (`red`, `rebeccapurple`, ...),
  and `transparent`, which is black with alpha 0.
- **System colors.** `Canvas`, `CanvasText`, and the `-ansi-` palette keywords
  listed under **System colors** below.
- **`rgb()` / `rgba()`.** Modern space-separated syntax with optional `/ alpha`,
  and the legacy comma-separated syntax.
- **`hsl()` / `hsla()`.** Modern and legacy syntax.
- **`hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`.** Modern syntax.

Channel and alpha arguments follow CSS Color 4: numbers, percentages where the
channel permits them, angles (`deg`, `rad`, `grad`, `turn`) for hues, and the
`none` keyword, which resolves to 0. The `color()` function, `color-mix()`,
relative color syntax, and `device-cmyk()` are not supported and are invalid
color strings, as are the CSS Color 4 system color keywords other than `Canvas`
and `CanvasText` (`ButtonFace`, `LinkText`, `Highlight`, ...).

**`currentcolor`.** The keyword `currentcolor` means "the directive's own
resolved foreground color" (see **Foreground inheritance and `currentcolor`**
below). It is accepted at every color field, including `open({ color })` and
`text({ color })`, where it means "inherit" — the same as omitting the field.

**System colors.** System colors resolve to colors the terminal's theme controls
rather than to sRGB values: either the terminal's default foreground or
background color, or an entry of the terminal's ANSI 16-color palette. The
renderer emits the reference, and the terminal applies its own theme when it
draws the cell.

A terminal can report the RGB values behind these references
(`RuntimeCapabilities.theme`, terminfo-spec §6.4). The renderer uses a reported
value only to compute a color the terminal cannot name: a translucent color
blended over the reference (§7.16), or an intermediate color of a transition
(Transitions Specification §7.4). A field that resolves to a palette entry is
always emitted as that entry, whether or not its RGB value is known. The
renderer never guesses the value of an entry the terminal has not reported.

Two system colors are CSS Color 4 keywords: `Canvas` resolves to the terminal
default background and `CanvasText` to the terminal default foreground. The
sixteen palette keywords are extensions to CSS. They carry an `-ansi-` prefix,
following the CSS convention for non-standard keywords, so that none can collide
with a standard keyword. A CSS named color is unaffected: `red` resolves to sRGB
`#ff0000`, while `-ansi-red` resolves to the terminal's palette 1.

| Color   | Palette 0–7         | Palette 8–15                |
| ------- | ------------------- | --------------------------- |
| black   | `-ansi-black` (0)   | `-ansi-bright-black` (8)    |
| red     | `-ansi-red` (1)     | `-ansi-bright-red` (9)      |
| green   | `-ansi-green` (2)   | `-ansi-bright-green` (10)   |
| yellow  | `-ansi-yellow` (3)  | `-ansi-bright-yellow` (11)  |
| blue    | `-ansi-blue` (4)    | `-ansi-bright-blue` (12)    |
| magenta | `-ansi-magenta` (5) | `-ansi-bright-magenta` (13) |
| cyan    | `-ansi-cyan` (6)    | `-ansi-bright-cyan` (14)    |
| white   | `-ansi-white` (7)   | `-ansi-bright-white` (15)   |

The color names follow the conventional ANSI names for each palette index; the
terminal's theme decides what each entry actually looks like.

`Canvas` and `CanvasText` each name the terminal default color of one specific
attribute: `Canvas` the default background, `CanvasText` the default foreground.
**Used in its own field** — `Canvas` in a background field (`open({ bg })`,
`text({ bg })`, `border.bg`, a border side's `bg`), or `CanvasText` in a
foreground field (`text({ color })`, `border.color`, a border side's `color`) —
it resolves to that field's terminal default.

**Used in the other field** — `CanvasText` in a background field, or `Canvas` in
a foreground field, including a border side's `color` — it resolves to the
terminal's probed color for the attribute it names, not to that field's default.
The renderer reads this from the OSC 10/11 theme probe, surfaced as
`RuntimeCapabilities.theme.foreground` / `.background` (terminfo-spec §6.4),
using the theme in effect when the frame renders. The result is an ordinary
opaque sRGB color (alpha 255): it renders exactly like the equivalent `rgba()`
value, encoded for the active color tier
([Color Encoding Specification](color-encoding-spec.md) §5). When the theme has
not yet reported that color, the keyword falls back to its field's own terminal
default instead (the same-field behavior above). A theme report that `update()`
folds in after a frame renders takes effect starting with the next render.

For example, once the terminal has reported its default foreground color,
`text({ bg: "CanvasText" })` paints that color as an opaque background. Until
then it falls back to the default background: a terminal offers no way to paint
its default foreground color as a cell background without knowing its RGB value,
and the renderer never guesses one.

A terminal-themed color (a same-field default, or a palette entry) is opaque. A
palette color in a foreground field is emitted as SGR `30`–`37` for palette 0–7
and `90`–`97` for palette 8–15; in a background field, as SGR `40`–`47` and
`100`–`107`. A terminal default color is emitted as SGR `39` (foreground) or
`49` (background), or by omitting the foreground or background SGR after an SGR
reset, which leaves the same default in effect.

A terminal default background is a color, not the absence of one. An explicit
`Canvas` background MUST overwrite cells with the terminal default background,
including cells an enclosing element painted. This is distinct from an omitted
`bg`, which keeps the background already present in each cell (§12.2).

Cell diffing treats terminal-themed colors like any other attribute: a cell
whose color changes between a palette color, a terminal default, and an sRGB
color in consecutive frames MUST be re-emitted, and an unchanged cell MUST NOT
be, except after a color tier change
([Color Encoding Specification](color-encoding-spec.md) CI-5). The renderer does
not resolve a palette color to RGB to compare it with an sRGB color.

Transitions have special considerations for terminal-themed colors; see
Transitions Specification §7.4.

**Resolution.** A color string resolves to sRGB, then to a packed ARGB value:
each of R, G, B is clamped to [0, 255] and rounded to the nearest integer; alpha
is clamped to [0, 1], multiplied by 255, and rounded. Colors outside the sRGB
gamut (common for `lab()`, `lch()`, `oklab()`, and `oklch()`) are therefore
clipped per channel; no perceptual gamut mapping is performed. Alpha defaults to
255 when a form does not supply it. A hex string and the equivalent `rgba()`
call produce bit-identical packed values.

**Foreground inheritance and `currentcolor`.** `open()` accepts a `color` field:
the element's own foreground color. `color` is inherited: an element with no
explicit `color` (or with `color: "currentcolor"`) uses the nearest ancestor
`open()`'s resolved color; an explicit `color` other than `currentcolor`
overrides it for that element and, by the same inheritance rule, every
descendant that does not itself override it. `text()` resolves its own `color`
field (and, when absent, inherits) the same way; a `text()` has no descendants,
so its resolved color only affects itself. With no `color` anywhere in the
enclosing chain, the inherited color is the terminal default foreground.

`currentcolor` used in any field other than `color` — `open({ bg })`,
`text({ bg })`, `border.color`, `border.bg`, or a structured border side's
`color` or `bg` — resolves to that directive's own resolved color (its explicit
`color`, or the color it inherits). That resolved color is then subject to the
same field resolution as any other color value: a same-field default keyword or
palette entry stays terminal-themed, a cross-field default keyword resolves
against the probed theme (falling back to the field's own default when
unprobed), and an sRGB color passes through unchanged. For example, an element
with no `color` set anywhere above it has an inherited color of the terminal
default foreground; `bg: "currentcolor"` on that element resolves exactly like
`bg: "CanvasText"` — the probed foreground when available, the default
background otherwise — while `border.color` left at its default resolves like
`border.color: "CanvasText"` used in a foreground field, which stays
terminal-themed (SGR `39`).

`border.color` is optional and defaults to `currentcolor`, matching CSS. A
structured border side without its own `color` falls back to the shared
`border.color` as before, and so, transitively, to the inherited color when
`border.color` is omitted.

**Render-time resolution.** Foreground inheritance, `currentcolor`, and the
field resolution of system colors follow the element tree of the frame being
rendered. An element's inherited color comes from its ancestors in that frame —
a sibling that follows a closed element does not see that element's color — and
a cross-field default keyword resolves against the theme in effect for that
render. No inheritance state carries across frames (§6, §10.4).

A replayed element (§8.3.4) resolves by the same rule. Its directives inherit
from the ancestors at the position where the replay appears in the frame, and
resolve against the theme of the render that contains it, exactly as if its
directives were spliced there (§9.1). The inherited color and theme of the
render that produced the replay have no effect. For example, an element
`open("label")` holding `text("hi")`, first rendered at the root in the terminal
default foreground, renders in red when its replay appears inside
`open("a", { color: "red" })`.

**Invalid color strings.** A string that does not match the color string grammar
is invalid directive input (§9.1). `validate()` reports it as an invalid field
value. The packer MUST reject a directive array containing an invalid color
string by throwing a `TypeError` before producing any bytes, rather than
emitting a partially decoded or garbage color value.

**Static checking.** In TypeScript, color fields are typed `number | string`.
The directive constructors check string literals at compile time: a literal
beginning with `#` must match the hex form (the type-level equivalent of
`#${string{3,4,6,8}}`); a literal containing `(` must begin with a supported
function name; any other literal must be a named color keyword, `transparent`,
`currentcolor`, or a system color keyword. Function arguments are not checked
statically. Strings whose value is only known at runtime (colors read from a
theme or configuration, for example) pass the type check as `string` and are
checked by `validate()` and the packer at render time.

### 8.6 Term update

```
term.update(events: readonly InputEvent[]): void
```

Performs an update transaction as defined in §7.7. `update()` is the universal
sink for both resize and capability change.

**Events.** A resize step is a `ResizeEvent`
(`{ type: "resize", width, height }`). A capability step is any
`CapabilityEvent` value (see [Terminfo Specification](terminfo-spec.md) §6.3).
Every other `InputEvent` is accepted and ignored, so the full `events` array
from `input.scan()` can be passed without filtering. Events are folded in array
order.

**Return value.** `update()` returns `void`. The caller must invoke `render()`
to see the effects.

**Host usage.** Events from `input.scan()` pass through directly. Resizes
observed outside the input stream (e.g. `SIGWINCH`) are passed as a constructed
`ResizeEvent`:

```
const { events } = input.scan(bytes);
term.update(events);
requestRender();

// on SIGWINCH
term.update([{ type: "resize", width: cols(), height: rows() }]);
requestRender();
```

Here `requestRender()` is the application's scheduling hook. Its render pass
supplies directives to `term.render()` and writes the result's `output`.

A resize to the Term's current dimensions is a no-op for that step.

### 8.7 Assets

```
term.addAsset(bitmap: Bitmap): Asset
term.removeAsset(asset: Asset): void
```

Add and release the bitmaps that `graphic()` draws, as defined in the
[Graphics Specification](graphics-spec.md) §5. `addAsset()` may grow linear
memory, so it ends the validity of earlier output (§7.3).

---

## 9. Directive Model

_This section is normative._

### 9.1 Directive-array pattern

The rendering input is an ordered array of directive objects. Each directive is
a plain JavaScript/TypeScript object created by a constructor function or
returned as an element's replay (Section 8.3). Directives are not classes, do
not carry methods, and do not participate in a prototype chain. They MAY be
spread, composed, stored, or inspected as ordinary objects.

The array is processed in order. Open and close directives form an implicit
tree. The renderer processes them sequentially.

A directive array with unbalanced open/close pairs, or with close directives
that do not match a preceding open, is invalid input. Callers SHOULD validate
directive arrays before rendering. The renderer's behavior when given an invalid
directive array is unspecified by this specification.

A replay is semantically equivalent to splicing the referenced element's
directives into the array at the replay's position. The renderer MUST produce
identical layout and output for direct and replayed directives given the same
rendering history and options.

### 9.2 Transfer to the WASM module

As part of the render transaction, the directive array is transferred into a
form that the WASM module can process. This transfer is handled internally by
the renderer and is not an operation the caller performs or observes. The
transfer mechanism is an implementation detail described in Section 12.1.

If a frame exceeds transfer-buffer capacity while packing string content, the
renderer MUST throw a descriptive `RangeError` that identifies the condition as
a transfer-buffer, frame-capacity, or packing overflow. The renderer MUST NOT
expose only the raw host-level TypedArray message `"offset is out of bounds"`
for this condition. The error message SHOULD direct callers to render a smaller
visible slice or reduce frame content.

The same capacity policy applies when replayed content makes the frame exceed
renderer capacity, even if its transfer data fits.

### 9.3 Directive identity

Each element directive carries an `id` provided by the caller via `open()`.
Element IDs MUST be unique within a frame. The renderer uses the ID directly as
the element's identity for the layout engine. Passing duplicate IDs within a
single frame is undefined behavior.

---

## 10. Identity and Frame Semantics

_This section is normative._

### 10.1 Frame completeness

A directive array provided to `render()` MUST represent a complete frame. The
renderer does not support incremental updates, partial frames, or delta
descriptions. Every frame fully specifies the desired UI state.

### 10.2 Directive ordering

Directives MUST be provided in depth-first tree order. An `open()` directive
begins an element; its children (including nested open/close pairs and text
directives) follow in order; a `close()` directive ends the element. The
renderer processes directives in the order they appear in the array.

### 10.3 Element identity within a frame

Within a single frame, each element MUST have a unique identity for the layout
engine. As specified in Section 9.3, element IDs MUST be unique within a frame.
Passing duplicate IDs is undefined behavior.

### 10.4 No cross-frame identity

The renderer does not track element identity across frames. An element with id
"sidebar" in frame N and an element with id "sidebar" in frame N+1 are not
related from the renderer's perspective. Cross-frame identity, if needed, is the
responsibility of a higher-level framework.

---

## 11. Boundaries and Non-Responsibilities

_This section is normative._

### 11.1 The renderer does not perform IO

The renderer MUST NOT write to any output stream. The renderer MUST NOT read
from any input stream. The renderer produces bytes; the caller decides when and
how to write them. This enables the renderer to operate in any environment where
WebAssembly is available, including browsers, server-side runtimes, and embedded
contexts.

### 11.2 The renderer does not manage terminal state

The renderer MUST NOT emit escape sequences for any of the following
terminal-management operations:

- Entering or leaving the alternate screen buffer
- Setting the cursor shape or blink state
- Enabling or disabling mouse reporting
- Enabling or disabling keyboard protocol modes (e.g., Kitty progressive
  enhancement)
- Enabling or disabling raw mode or similar terminal disciplines

These are the caller's responsibility. The renderer's output contains only the
escape sequences needed to render the frame content (cursor positioning for cell
writes, SGR attributes for styling, OSC 8 for linked text (§7.13), Kitty
graphics commands for graphics (§7.6), and UTF-8 text) and, when a `caret`
declaration is present, the cursor-positioning and cursor-visibility sequences
specified in §7.6.

Capability-specific output modes are not terminal-state management owned by the
foundation renderer. Each capability section of §7 defines its own state
boundary. The mouse pointer shape (§7.10) is distinct from the cursor shape
above, which remains caller-managed. The window title (§7.12) pushes one entry
onto the terminal's title stack and pops only that entry.

### 11.3 The renderer does not own application lifecycle

The renderer MUST NOT maintain a run loop, event loop, timer, or subscription
mechanism. It does not schedule frames. It does not manage component state. It
renders when asked and returns. The decision of when to render is entirely the
caller's.

### 11.4 The renderer does not own input parsing

Input parsing (keyboard events, mouse events, escape sequence decoding) is an
independent concern specified separately in the
[Clayterm Input Specification](input-spec.md). The renderer MUST NOT depend on
input-parsing state, types, or API.

However, pointer hit detection does require the render loop to participate. The
caller may pass the current pointer position as part of render options, and the
renderer returns the ids of every element the pointer is over. This is how the
`PointerEvent[]` array in the render result is populated. See Section 12.4 for
the current pointer event surface.

### 11.5 The renderer does not own higher-level framework concerns

The renderer MUST NOT implement or depend on:

- Component models or component lifecycles
- Reconciliation or diffing of directive trees (the renderer diffs _cells_, not
  _trees_)
- State management or reactivity
- Event propagation through a component hierarchy

These are the domain of higher-level frameworks built on Clayterm.

---

## 12. Current Surface That Remains Elastic

_This entire section is non-normative. It describes the current implementation
surface to aid consumers and future spec authors. The shapes described here are
real, working, and in many cases deliberately designed, but they do not yet meet
the stability threshold for normative specification. They MAY change in future
versions without constituting a breaking change to the normative core defined
above._

### 12.1 Transfer encoding (command protocol)

The renderer currently serializes directives into a flat byte buffer using a
command protocol based on fixed-width `Uint32` words. Each directive is encoded
as an opcode word followed by directive-specific data. Element-open directives
use a property mask to indicate which optional field groups (layout, border,
corner radius, clip, floating, and so on) are present, followed by the data for
each indicated group. Strings are encoded as length-prefixed UTF-8 byte
sequences within the word stream. Floats are stored as bit-reinterpreted
`Uint32` values.

This encoding has been extended incrementally (floating and clip groups were
added after the initial protocol) but has never been restructured. It is likely
to remain stable in structure while continuing to grow. However, specific opcode
values, mask definitions, and field layouts are implementation details and are
not locked down by this specification.

**Color words.** Every color field travels as one 32-bit word, read by its alpha
byte (bits 24–31):

- **Nonzero alpha.** The word is an sRGB color in packed ARGB (`0xAARRGGBB`),
  composited per §7.16.
- **`0`.** The word is transparent. The packer folds every sRGB color with alpha
  0 to this word, whatever its RGB channels, and an omitted `bg` packs as it.
- **Zero alpha, nonzero low bits.** The word is symbolic, and the renderer
  resolves it while rendering the frame (§8.5): `0x00000100 | n` is ANSI palette
  entry `n` (0–15), `0x00000200` and `0x00000400` are the foreground- and
  background-default keywords, and `0x00000800` is `currentcolor`. Symbolic
  colors are opaque (§8.5), so they need no alpha byte.

An omitted text `color` packs as `currentcolor`.

A text directive's `underline` style travels as one more word, a small integer
where 0 means absent, followed by its `underlineColor` as a color word, where an
omitted `underlineColor` packs as `currentcolor`. An `underlineColor` with alpha
0 packs as an absent style, with the underline attribute flag cleared (§7.14). A
thin bottom border side (§7.15) travels as the same two words, and a thin top
side as one color word, each present when its own property-mask bit is set;
their width in the border width word is 0, and a thin left or right side's is 1.

Packing depends on neither the enclosing directives nor the theme, so a
directive packs to the same words wherever it appears; that is what lets a
replayed element resolve at its new position (§8.5). Cells hold only resolved,
opaque colors: sRGB, `0x80000000` for the terminal default of the cell's
foreground or background, or `0x80000100 | n` for a palette entry. Alpha,
keyword, `currentcolor`, and transparent words never appear in a cell.

### 12.2 Directive property groups

The `open()` constructor currently accepts the following property groups in its
`props` parameter:

- **`color`** — the element's own foreground color, inherited by descendants
  that do not override it (see **Foreground inheritance and `currentcolor`**,
  §8.5). Accepts the color values of §8.5, including `currentcolor` (meaning
  "inherit", same as omitting the field).
- **`layout`** — sizing (width and height, specified via sizing helpers),
  padding (per-side), alignment (`alignX`: `"left"` | `"center"` | `"right"`;
  `alignY`: `"top"` | `"center"` | `"bottom"`, defaulting to left/top when
  omitted), direction (top-to-bottom or left-to-right), and gap
- **`border`** — per-side border configuration. Each side field (`top`, `right`,
  `bottom`, `left`) accepts either a scalar width or a structured object
  `{ width, color?, bg?, style? }`, where a width is a cell count or `"thin"`
  (§7.15). The shared `color` field is optional, defaulting to `currentcolor`
  (§8.5), and is the fallback foreground for every side; the optional shared
  `bg` field is the fallback border-cell background for every side. Color fields
  accept the color values of §8.5 (packed ARGB number or CSS color string)
- **`cornerRadius`** — per-corner radius values, producing rounded box-drawing
  characters
- **`clip`** — Declares the element as a clip region (see §7.5). Currently
  accepts `horizontal: boolean` and `vertical: boolean` axis selectors, and an
  `offset: { x?: number, y?: number }` that scrolls its content (§7.5.1).
  Originally added for scroll containers; nesting and standalone use are
  supported.
- **`floating`** — floating-element configuration (offset, expansion, parent
  reference, attach target, structured attach points, pointer capture mode, clip
  target, z-index)
- **`cursor`** — mouse pointer shape while hovered (§7.10)
- **`opacity`** — a number from 0 to 1 that draws the element and everything
  inside it as one group at that opacity (§7.17). Omitted, it is 1. It travels
  as one word holding the 8-bit `α` of §7.17.

The `floating` object shape is:

```ts
floating?: {
  x?: number;
  y?: number;
  expand?: { width?: number; height?: number };
  parent?: number;
  attachTo?: "none" | "parent" | "element" | "root";
  attachPoints?: {
    element?:
      | "left-top"
      | "left-center"
      | "left-bottom"
      | "center-top"
      | "center-center"
      | "center-bottom"
      | "right-top"
      | "right-center"
      | "right-bottom";
    parent?:
      | "left-top"
      | "left-center"
      | "left-bottom"
      | "center-top"
      | "center-center"
      | "center-bottom"
      | "right-top"
      | "right-center"
      | "right-bottom";
  };
  pointerCaptureMode?: "capture" | "passthrough";
  clipTo?: "none" | "attached-parent";
  /** signed 16-bit integer */
  zIndex?: number;
}
```

The `floating` object configures Clay floating layout behavior. `x` and `y`
provide the floating offset. `expand` expands the floating bounds. `parent`
identifies the target element when `attachTo` is `"element"`. `attachTo` selects
whether the element is attached to no target, its parent, an element, or the
layout root. `attachPoints.element` describes the anchor on the floating
element, and `attachPoints.parent` describes the anchor on the attached target.
`pointerCaptureMode` controls whether the floating element captures pointer
input or lets it pass through, `clipTo` controls inherited clipping, and
`zIndex` controls floating order and is transferred as a signed 16-bit integer.

The `text()` constructor accepts: `color`, `bg`, `fontSize`, `letterSpacing`,
`lineHeight`, and attribute flags (`bold`, `italic`, `underline`,
`strikethrough`), `href` (§7.13), and the `underline` style and `underlineColor`
(§7.14). The `color`, `bg`, and `underlineColor` fields accept the color values
of §8.5 (packed ARGB number or CSS color string).

These property groups represent the current implementation surface. New groups
and fields have been added incrementally and more may follow.

**Border sides.** Each border side is declared independently as either a scalar
width (`top: 1`) or a structured object (`top: { width: 1, color?, bg? }`). The
two forms are equivalent when the object form provides only `width`. A width of
`"thin"` follows §7.15, and `style` applies only to a thin bottom side. A side
is enabled when its resolved width is `"thin"` or greater than zero; an omitted
side or a side with width `0` MUST NOT be drawn. Scalar side declarations MUST
keep their pre-existing behavior.

**Border side colors (fallback resolution).** Side attributes resolve in a
CSS-like shorthand/longhand fashion before rendering:

- A structured side with `color` MUST render with that foreground color. A
  scalar side, or a structured side that omits `color`, MUST fall back to the
  shared `border.color`, which itself defaults to `currentcolor` (§8.5) when
  omitted.
- A structured side with `bg` MUST render border cells of that side with that
  background color. A scalar side, or a structured side that omits `bg`, MUST
  fall back to the shared `border.bg` when it is provided.
- When neither the side nor the shared border provides `bg`, border rendering
  MUST NOT override the background already present in each border cell of that
  side; element backgrounds established by `open({ bg })` remain in effect, and
  the terminal default remains in effect where no element background applies.

Fallback resolution is performed on the TypeScript side before the frame is
transferred; the WASM renderer consumes explicit per-side attributes and does
not implement the public fallback rules.

**Independent sides and corners.** Each enabled side renders as a straight edge
(`─` for horizontal sides, `│` for vertical sides, except as §7.15 specifies for
thin sides). A corner glyph MUST be rendered only when both adjacent sides for
that corner are enabled; when either adjacent side is absent, the present side
continues straight through the endpoint with no corner glyph. A left-only border
is therefore a plain vertical line, and a top-plus-bottom border is two plain
horizontal rules.

**Corner styling approximation.** A terminal cell carries a single glyph,
foreground, and background, so CSS-style diagonally split corners cannot be
represented. When corners are rendered: top corners (`┌`, `┐`, and their rounded
variants) MUST use the resolved attributes of the `top` side, and bottom corners
(`└`, `┘`, and their rounded variants) MUST use the resolved attributes of the
`bottom` side. Left and right side attributes apply to vertical edge cells
excluding joined corner cells. Per-side attributes affect only the styling of
corner cells; corner glyph shape selection (including rounded corners via
`cornerRadius`) is unchanged.

**Border width and layout interaction.** The renderer automatically reserves
space for each enabled border side. For each side, the effective padding passed
to the layout engine is `userPadding + borderWidth`; the WASM renderer applies
this adjustment when decoding the element declaration. Border glyphs are drawn
at the same positions as before; the change is purely in how much layout space
Clay allocates for the element.

Semantics of the additive rule:

- **No explicit padding.** The border width itself becomes the effective
  padding, so content is placed immediately inside the border.
- **Explicit user padding.** Adds breathing room _beyond_ the border edge.
  `padding: 1` with `border: 1` places content 2 cells from the element edge — 1
  for the border glyph, 1 for the padding inset.
- **Prior workaround pattern (`padding == borderWidth`).** These callers now
  receive double-reservation (effective = 2 × borderWidth). This is a breaking
  change: remove the workaround padding to restore the original visual.

### 12.3 Render return type

The `render()` method currently returns a `RenderResult` object shaped as
`{ output: Uint8Array, events: PointerEvent[], info: RenderInfo, errors: ClayError[] }`.

The `output` field is the ANSI byte output specified normatively in Section 7.3
and Section 8.2.

The `events` field contains pointer events (enter, leave, click) derived from
the underlying layout engine's element hit-testing. This field was added during
a pointer-events feature implementation. The pointer event model is functional
but has acknowledged gaps (no modifier keys on click events) and its interaction
protocol (passing pointer state via render options, then reading events from the
return value) was arrived at through iteration rather than upfront design.

The `info` field implements `RenderInfo`, a read-only lookup keyed by element id
(the `id` parameter passed to `open()`):

```
interface RenderInfo {
  get(id: string): ElementInfo | undefined;
  at(x: number, y: number): string[];
}

interface ElementInfo {
  bounds: BoundingBox;
  replay: Op;
  offset?: { x: number; y: number };
}

interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
```

Each `ElementInfo` provides post-layout metadata. The `bounds` field is the
element's computed bounding box in character cells, as determined by the layout
engine after the render transaction completes. `x` and `y` are zero-indexed from
the top-left corner of the layout root.

Descendants of a scrolled clip (§7.5.1) report their bounds at their scrolled
position, which may lie partly or wholly outside the clip.

The `offset` field is present only for a scrolled clip, and holds its applied
offset for the frame (§7.5.1), with `0` on any axis the clip does not select.

The `replay` field substitutes for the entire element as defined in §8.3.4. A
result's `info` MUST NOT return metadata belonging to a later render.

Querying an element with an empty-string id or an id not present in the frame
returns `undefined`.

`at(x, y)` returns the ids of the elements the pointer would be over at cell
`(x, y)` in this result's frame, using the hit test behind pointer events
(§12.4): cell coverage (§7.11), clip (§7.5), floating `zIndex`, and
`pointerCaptureMode`. Replayed elements and their descendants are reported as
direct directives would be. Elements without an id are omitted. The array is
ordered topmost first: floating layers from highest to lowest, and within a
layer, descendants before their ancestors and later siblings before earlier
ones. A layer in `"capture"` mode that covers the cell hides the layers beneath
it; one in `"passthrough"` mode does not.

`at()` performs no layout, produces no output, and does not affect any render:
the next render's pointer events and pointer shape (§7.10) are the same whether
or not `at()` was called. `at()` returns `[]` when no element covers the cell,
when `(x, y)` lies outside the viewport, after the next render completes, and
after an `update()` that resizes the Term.

The `errors` field contains any errors reported by the Clay layout engine during
the most recent `render()` call. Each error is a `ClayError` object with:

- `type`: a string identifying the error category. The following types are
  defined. Most mirror Clay's error taxonomy; `"CLIP_DEPTH_EXCEEDED"`,
  `"COMBINING_MARKS_EXCEEDED"`, `"TITLE_TOO_LONG"`, `"INVALID_HREF"`,
  `"GRAPHICS_CAPACITY"`, `"GRAPHICS_ASSET"`, and `"OPACITY_CAPACITY_EXCEEDED"`
  are Clayterm-specific.
  - `"TEXT_MEASUREMENT_FUNCTION_NOT_PROVIDED"`
  - `"ARENA_CAPACITY_EXCEEDED"`
  - `"ELEMENTS_CAPACITY_EXCEEDED"`
  - `"TEXT_MEASUREMENT_CAPACITY_EXCEEDED"`
  - `"DUPLICATE_ID"`
  - `"FLOATING_CONTAINER_PARENT_NOT_FOUND"`
  - `"PERCENTAGE_OVER_1"`
  - `"INTERNAL_ERROR"`
  - `"UNBALANCED_OPEN_CLOSE"`
  - `"CLIP_DEPTH_EXCEEDED"` — A frame nested clip regions more deeply than the
    renderer could track. See §7.5 for the guarantees that still hold in this
    case. The `message` SHOULD identify the renderer's tracking limit.
  - `"COMBINING_MARKS_EXCEEDED"` — A frame attached more combining marks to a
    single cell than the cell can store. The excess marks are truncated (see
    §13, Cell representation). Reported at most once per frame, on the first
    truncation. The `message` SHOULD identify the per-cell limit.
  - `"TITLE_TOO_LONG"` — A render emitted a window title truncated to the
    renderer's length cap (see §7.12). Reported only by renders that emit a
    title sequence. The `message` SHOULD identify the cap.
  - `"INVALID_HREF"` — A text directive supplied a target with a character
    outside printable ASCII (§7.13).
  - `"GRAPHICS_CAPACITY"` — A graphic was not drawn because the frame reached a
    limit on placements or image memory
    ([Graphics Specification](graphics-spec.md) §9).
  - `"GRAPHICS_ASSET"` — A graphic uses an asset that was removed
    ([Graphics Specification](graphics-spec.md) §9).
  - `"OPACITY_CAPACITY_EXCEEDED"` — A group with `opacity` drew at full opacity
    because the renderer could not hold its cells or track its nesting (§7.17).
    Reported at most once per frame. The `message` SHOULD identify the limit.
- `message`: a human-readable string describing the error in detail.

Errors are collected per-render; each call to `render()` returns only the errors
from that invocation. The array is empty when no errors occurred.

The return type of `render()` has changed twice since the project's inception
(string, then `Uint8Array`, then `RenderResult`). While the ANSI bytes
commitment (Section 7.3) is stable, the wrapper shape around those bytes is not.
Future versions may restructure the return type.

### 12.4 Pointer event model

Clayterm currently supports pointer hit-testing via the underlying layout
engine's element-identification mechanism. The caller passes pointer state
(`{ x, y, down }`) as part of render options, and the renderer returns pointer
events as part of the render result:

- `pointerenter` — the pointer has entered an element's bounding box
- `pointerleave` — the pointer has left an element's bounding box
- `pointerclick` — a pointer-up occurred over an element that was also under the
  pointer at pointer-down

Pointer coordinates are cell coordinates. The pointer is over an element when
the element covers its cell (§7.11), so a cell on an edge two elements share
belongs only to the element that draws it.

This surface is functional but should not be treated as stable contract. The
calling convention was discovered through iteration, the event model has
acknowledged gaps, and the approach may evolve.

### 12.5 Validation and packing

**`validate(ops)`** — A public API function that checks a directive array for
structural errors (unbalanced open/close pairs, invalid field types — including
color fields, which must be a packed ARGB number or a §8.5 CSS color string, and
`href`, which must be a string). Exported and used in tests.

**`validated(term)`** — An optional wrapper that validates directives before
rendering, including rejecting expired replay directives. These diagnostics are
not required when calling the unwrapped Term.

**`pack(ops, mem, offset, limit?)`** — An internal function that serializes a
directive array into the transfer encoding described in Section 12.1. Currently
exported but not public API; its exposure is incidental to the module structure.
`pack()` parses color strings but resolves neither `color` inheritance,
`currentcolor`, nor system color fields (§8.5); those stay symbolic in the
transfer encoding. The renderer holds the probed theme colors
(`RuntimeCapabilities.theme`, terminfo-spec §6.4) in native state: `update()`
passes them across when a theme report changes them, and `render()` does not
transfer them.

---

## 13. Implementation Notes

_This section is non-normative. These notes describe current implementation
details that aid understanding but do not define contract. They may change
without notice._

**WASM module structure.** The renderer is implemented in C and compiled to
WebAssembly as a single module. The module contains both rendering and
input-parsing functionality; they share a binary but maintain independent state.

**WASM loading.** The WASM binary is inlined as a base64-encoded string in a
generated module and instantiated per Term or Input with fresh memory.

**Memory layout.** WASM linear memory is initialized with 256 pages (16MB). The
renderer state struct and the transfer buffer are allocated in WASM linear
memory. The specific layout is an implementation detail.

**Capability state.** `RuntimeCapabilities` is currently held in TypeScript and
folded by `update()`; the WASM renderer state carries no capability fields
because no renderer output depends on them yet (§7.8). When a
capability-consuming feature lands, the authoritative state is expected to move
into WASM linear memory alongside the renderer state, so that `render()` reads
it without per-frame transfer; `term.capabilities` remains a frozen snapshot
decoded on access.

**Layout engine.** The underlying layout engine is Clay, included as a
dependency. Clay provides flexbox-like layout computation with support for
fixed, grow, and fit sizing; padding; alignment; direction; gap; floating
elements; clip regions; and scroll containers.

**Text measurement.** Text width measurement uses `wcwidth`-based character
width computation, supporting ASCII, CJK wide characters, and other Unicode
codepoints. Combining marks (codepoints with `wcwidth` ≤ 0) contribute zero to
measured width; they attach to the preceding base codepoint's cell and are not
counted as separate cells in layout. Measurement and rendering MUST agree: if
the measurer ignores a combining mark for width purposes, the renderer MUST
still attach and emit it.

**Cell representation.** Each cell in the buffer stores a grapheme cluster — a
base Unicode codepoint plus up to 8 combining-mark codepoints — together with a
foreground color (packed ARGB with attribute flags in the high byte) and a
background color. The combining-mark slots are zero-terminated; a cell with no
combining marks stores zero in every slot. When a text string produces more than
8 combining marks for a single base codepoint, the excess marks are truncated
from the end (marks 1–8 are kept, marks 9+ are discarded), ensuring that the
first and most semantically significant marks always survive. The first
truncation in a frame is reported as a `"COMBINING_MARKS_EXCEEDED"` error
(§12.3); later truncations in the same frame are not reported again. Cell
comparison for diffing considers combining marks: a cell is considered changed
when any combining mark differs from the front buffer, not only when the base
codepoint or color attributes differ. A glyph two columns wide replaces whatever
earlier content its second cell held.

**Border junction resolution.** When bordered elements share edges, the renderer
accumulates per-cell direction bitmasks and resolves them to correct box-drawing
junction glyphs in a post-render pass.

**Clip stack.** Section 7.5 requires the effective clip region of a nested
`clip` element to be the intersection of its declared region with its clipping
ancestor's effective region. The underlying layout engine (Clay) emits
per-clip-element bounding boxes that are not pre-intersected with any ancestor's
clip, so the renderer maintains an internal stack of effective clip rectangles:
it pushes the intersected rect on each clip-region entry and pops on exit. A
floating element with `clipTo: "attached-parent"` is drawn outside its clipping
ancestors' entries, so its single entry carries a box already intersected with
all of them. The stack capacity is a small fixed value sufficient for realistic
UIs; depth beyond that is handled per §7.5 (prior clips honored, the over-deep
level coalesced into its deepest tracked ancestor, and a `"CLIP_DEPTH_EXCEEDED"`
error surfaced).

Upstream Clay may eventually flatten nested clip emission so renderers only need
single-rect handling; see
[nicbarker/clay#466](https://github.com/nicbarker/clay/issues/466) (the
underlying issue),
[nicbarker/clay#485](https://github.com/nicbarker/clay/pull/485) (in-flight
Clay-side fix), and
[nicbarker/clay#87](https://github.com/nicbarker/clay/issues/87) (renderer
guidance). When upgrading Clay, check whether a single clip element now produces
multiple `SCISSOR_START`/`SCISSOR_END` pairs across its lifetime (one per
nesting transition rather than just an outer pair); if so, the renderer-side
stack can be removed and replaced with a single rect storing Clay's bounding box
directly.

---

## 14. Deferred / Future Areas

_This section is non-normative. These topics are explicitly excluded from this
specification. Their omission is intentional, not an oversight._

**Scroll container API.** The underlying layout engine supports scroll
containers with momentum and wheel handling. The renderer exposes only a clip
offset the caller declares (§7.5.1); it does not track or animate scroll state.

**CSI helper for terminal setup.** No helper exists for generating paired
apply/rollback byte arrays for terminal mode configuration.

**Browser-specific adapter.** The renderer's zero-IO architecture makes browser
portability possible. No adapter exists.

**`betweenChildren` border support.** The underlying layout engine supports
this. It is not exposed in the directive model.

---

## Open Decisions Intentionally Left Out of This Spec

The following decisions are open. This specification omits them deliberately.
Future readers should not interpret their absence as oversight or implicit
resolution.

1. **What is the normative return type of `render()`?** This specification
   commits to ANSI bytes as `Uint8Array` but does not lock down the wrapper
   type. The current `RenderResult` shape may evolve.

2. **Is pointer event detection part of the rendering contract?** The current
   implementation returns pointer events from `render()`. This specification
   does not include pointer events in the normative core. Whether pointer
   detection is intrinsic to the renderer or should be a separate concern is
   unresolved.

3. **Is `pack()` public API?** `pack()` is currently exported but is an internal
   implementation detail, not public API. `validate()` is public API.

4. **What are the specific transfer encoding details?** The encoding structure
   is described in Section 12.1 as current implementation surface. Locking down
   opcode values would constrain future extensions unnecessarily.

5. **What is the complete set of directive properties?** The property groups
   available in `open()` and `text()` are described in Section 12.2 as current
   implementation surface. They have been extended incrementally and will
   continue to grow.

6. **Should the Term reset its surface state in one call?** Pointer shape
   (§7.10) and window title (§7.12) each return to neutral when the caller
   renders a frame without them before exit. A single reset that returns every
   Term-managed surface value to neutral would spare callers that frame. This
   specification defers it until more surface values exist.

7. **What are the validation and error semantics?** How the renderer responds to
   invalid input is unspecified. Callers SHOULD validate, but the validation
   model is not yet settled enough to define normatively.
