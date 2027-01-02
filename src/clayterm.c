/* clayterm.c — WASM terminal rendering engine for Clay UI
 *
 * Public API (exported to WASM):
 *   clayterm_size   — compute arena size for given dimensions
 *   clayterm_init   — initialize a Clayterm instance in provided memory
 *   clayterm_resize — rebuild dimension-dependent storage in place
 *   reduce          — decode command buffer, run Clay layout, render to ANSI
 *   output          — pointer to output byte buffer
 *   length          — length of output byte buffer
 *   measure         — Clay text measurement callback
 *   hit_test, hit_id_string_length, hit_id_string_ptr
 *                   — ids at a cell in the last layout, topmost first
 *   error_count, error_type, error_message_length, error_message_ptr
 *                   — per-render Clay error accessors
 */

#include "clayterm.h"
#include "transitions.h"
#include "../clay/clay.h"
#include "block.h"
#include "buffer.h"
#include "cell.h"
#include "frame.h"
#include "mem.h"
#include "utf8.h"
#include "wcwidth.h"

/* ── Instance state ───────────────────────────────────────────────── */

/* Clayterm-specific error codes, numbered past Clay's error enum (0..8).
 * Mirrored by ERROR_TYPES in term.ts. */
#define CLAYTERM_ERR_CLIP_DEPTH_EXCEEDED 9
#define CLAYTERM_ERR_COMBINING_MARKS_EXCEEDED 10
#define CLAYTERM_ERR_TITLE_TOO_LONG 11
#define CLAYTERM_ERR_INVALID_HREF 12
#define CLAYTERM_ERR_GRAPHICS_CAPACITY 13
#define CLAYTERM_ERR_GRAPHICS_ASSET 14
#define CLAYTERM_ERR_OPACITY_CAPACITY_EXCEEDED 15

/* Nested groups tracked at once (renderer-spec 7.17). */
#define OPACITY_DEPTH_MAX 16

/* One open group: the cells it will flatten over, a row at a time. */
typedef struct {
  /* The element's Clay id. */
  uint32_t id;
  uint8_t alpha;
  /* Storage ran out: the group draws at full opacity. */
  bool full;
  /* Pool row holding screen row y as it was before the group, or -1 while
   * the group has drawn nothing on it. */
  int32_t *rows;
} OpacityGroup;

#define CLAYTERM_STR_(x) #x
#define CLAYTERM_STR(x) CLAYTERM_STR_(x)

struct Clayterm {
  int w, h;
  uint32_t runlist_capacity;
  FrameContext frames;
  /* Its address identifies plain, named RGB fills before layout. */
  ElementPaint plain_paint;
  Clay_Context *clay;
  /* RENDER_CAP_* bits pushed by the host via set_capabilities(), retained
   * across resize updates. */
  uint32_t caps;
  /* Probed default foreground/background pushed by set_theme(): each is
   * CLAYTERM_THEME_KNOWN | 0xRRGGBB, or 0 until reported. Retained across
   * resize updates. */
  uint32_t theme_fg, theme_bg;
  /* The same words for the ANSI palette, pushed by set_palette_color(). */
  uint32_t theme_palette[16];
  /* max_colors evidence; the terminfo-spec §7.1 baseline is 256. */
  uint32_t colors;
  Graphics graphics;
  /* Address just past the assets, set by each reduce(). Linear memory from
   * here up is the renderer's, for output that outgrows the fixed output
   * storage (see output_grow). */
  uint32_t spill;
  /* Group opacity storage (renderer-spec 7.17), resized with the grid: a pool
   * of 2h saved rows, its free list, and each tracked group's row map. */
  struct {
    Cell *pool;
    int32_t *free;
    int32_t free_count;
    OpacityGroup stack[OPACITY_DEPTH_MAX];
    uint32_t depth;
    /* Groups nested past the stack, drawn at full opacity. */
    uint32_t overflow;
  } groups;
};

/* 128 bytes per cell: ~84 bytes worst-case for CUP + SGR sequences, plus up
 * to 4 (base SMP char) + 8×4 (combining marks) = 36 bytes of cluster text.
 * OSC 8 link sequences are not part of this budget: a target has no size
 * bound, so output that needs more grows the buffer (see output_grow). */
#define OUT_BYTES_PER_CELL 128

/* The longest title sequence: push (CSI 22;2t), then OSC 2 ; title ST. */
#define OUT_TITLE_BYTES (7 + 4 + FRAME_TITLE_MAX + 2)

/* Fixed per-frame slack on top of the per-cell budget, for output emitted
 * once per frame rather than per cell: the BSU/ESU synchronized-output pair,
 * one OSC 22 pointer shape, and one title sequence. Keeps them from being
 * dropped on tiny grids where the per-cell budget alone is tight. */
#define OUT_FRAME_OVERHEAD (64 + OUT_TITLE_BYTES)

#define WASM_PAGE_BYTES 65536u

/* Pointer shape names in wire-index order; mirrors POINTER_SHAPES in
 * pointer-shape.ts. */
static const char *const POINTER_SHAPES[] = {
    "default",       "none",      "context-menu", "help",        "pointer",
    "progress",      "wait",      "cell",         "crosshair",   "text",
    "vertical-text", "alias",     "copy",         "move",        "no-drop",
    "not-allowed",   "grab",      "grabbing",     "e-resize",    "n-resize",
    "ne-resize",     "nw-resize", "s-resize",     "se-resize",   "sw-resize",
    "w-resize",      "ew-resize", "ns-resize",    "nesw-resize", "nwse-resize",
    "zoom-in",       "zoom-out",
};
#define POINTER_SHAPE_COUNT                                                    \
  ((int)(sizeof(POINTER_SHAPES) / sizeof(POINTER_SHAPES[0])))

/* Clay calls hover functions in hit-test order, ancestors first, so the
 * last call is the innermost declaring element. */
static void cursor_hover(Clay_ElementId id, Clay_PointerData pointer,
                         void *shape) {
  (void)id;
  (void)pointer;
  struct Clayterm *ct = Clay_GetCurrentContext()->errorHandler.userData;
  Frame *frame = ct->frames.current;
  frame->hover_shape = (uint8_t)(uintptr_t)shape;
}

/* ── Output growth ────────────────────────────────────────────────── */

/* Drawing borrows the empty output buffer for one cell's fills. Long
 * paint runs, hyperlinks and graphics uploads can overflow the fixed
 * storage. Move to the spill region above the assets. The
 * region ends at the top of memory, so growing it never moves it again.
 * Returns 0, leaving the buffer untouched, when memory cannot grow. */
static int output_grow(Buffer *out, int needed) {
  struct Clayterm *ct = (struct Clayterm *)out->owner;
  uint64_t base = ct->spill;
  if (base == 0)
    return 0;
  uint64_t want = (uint64_t)out->length + (uint64_t)needed;
  /* Double so repeated growth stays linear overall; fall back to the exact
   * need when memory cannot grow that far. Buffer lengths are ints. */
  uint64_t target = 2 * (uint64_t)out->capacity;
  if (target < want)
    target = want;
  for (;;) {
    if (target > INT32_MAX)
      target = INT32_MAX;
    if (target < want)
      return 0;
    uint64_t pages = (base + target + WASM_PAGE_BYTES - 1) / WASM_PAGE_BYTES;
    uint64_t have = __builtin_wasm_memory_size(0);
    if (pages <= have)
      break;
    if (__builtin_wasm_memory_grow(0, (size_t)(pages - have)) != (size_t)-1)
      break;
    if (target == want)
      return 0;
    target = want;
  }
  uint64_t capacity =
      (uint64_t)__builtin_wasm_memory_size(0) * WASM_PAGE_BYTES - base;
  if (capacity > INT32_MAX)
    capacity = INT32_MAX;
  char *spill = (char *)(uintptr_t)base;
  if (out->data != spill) {
    memcpy(spill, out->data, (size_t)out->length);
    out->data = spill;
  }
  out->capacity = (int)capacity;
  return 1;
}

/* ── Cell buffer ops ──────────────────────────────────────────────── */

static Cell *cell_at(struct Clayterm *ct, Cell *buf, int x, int y) {
  return &buf[y * ct->w + x];
}

/* The cell at (x, y) when bounds and the active clip let it be drawn. */
static Cell *writable_cell(struct Clayterm *ct, int x, int y) {
  Frame *frame = ct->frames.current;
  if (x < 0 || x >= ct->w || y < 0 || y >= ct->h)
    return NULL;
  if (frame->clip.enabled) {
    if (x < frame->clip.active.x ||
        x >= frame->clip.active.x + frame->clip.active.w)
      return NULL;
    if (y < frame->clip.active.y ||
        y >= frame->clip.active.y + frame->clip.active.h)
      return NULL;
  }
  return cell_at(ct, frame->cells, x, y);
}

/* The part of a cell range that the screen and the active clip leave
 * writable. Empty when x0 >= x1 or y0 >= y1. */
typedef struct {
  int x0, y0, x1, y1;
} CellRange;

static CellRange writable_range(struct Clayterm *ct, int x0, int y0, int x1,
                                int y1) {
  Frame *frame = ct->frames.current;
  CellRange r = {x0 > 0 ? x0 : 0, y0 > 0 ? y0 : 0, x1 < ct->w ? x1 : ct->w,
                 y1 < ct->h ? y1 : ct->h};
  if (frame->clip.enabled) {
    int cx = frame->clip.active.x, cy = frame->clip.active.y;
    int cx1 = cx + frame->clip.active.w, cy1 = cy + frame->clip.active.h;
    r.x0 = r.x0 > cx ? r.x0 : cx;
    r.y0 = r.y0 > cy ? r.y0 : cy;
    r.x1 = r.x1 < cx1 ? r.x1 : cx1;
    r.y1 = r.y1 < cy1 ? r.y1 : cy1;
  }
  return r;
}

/* ── Color compositing (renderer-spec 7.16) ───────────────────────── */

/* A paint is a resolved color word in the wire's alpha-keyed space
 * (renderer-spec 12.1): nonzero alpha is packed ARGB, 0 is transparent, and
 * zero alpha with low bits set is a terminal-themed color of the field it was
 * resolved for. */
static bool paint_symbolic(uint32_t paint) {
  return (paint >> 24) == 0 && paint != 0;
}

static uint32_t symbolic_cell(uint32_t paint) {
  return (paint & CLAYTERM_COLOR_PALETTE)
             ? ATTR_DEFAULT | ATTR_PALETTE | (paint & 0xff)
             : ATTR_DEFAULT;
}

/* The RGB a cell color shows, when the renderer knows it: sRGB, or a terminal
 * default or palette entry the theme has reported. */
static bool known_rgb(const struct Clayterm *ct, uint32_t cell, int fg,
                      uint32_t *rgb) {
  if (!(cell & ATTR_DEFAULT)) {
    *rgb = cell & COLOR_MASK;
    return true;
  }
  uint32_t theme = (cell & ATTR_PALETTE) ? ct->theme_palette[cell & 0xff]
                   : fg                  ? ct->theme_fg
                                         : ct->theme_bg;
  if (!(theme & CLAYTERM_THEME_KNOWN))
    return false;
  *rgb = theme & COLOR_MASK;
  return true;
}

static uint32_t mix(uint32_t src, uint32_t dst, uint32_t alpha) {
  uint32_t out = 0;
  for (int shift = 0; shift <= 16; shift += 8) {
    uint32_t s = (src >> shift) & 0xff;
    uint32_t d = (dst >> shift) & 0xff;
    out |= ((s * alpha + d * (255 - alpha) + 127) / 255) << shift;
  }
  return out;
}

/* composite() for a paint with partial alpha. Out of line, so the opaque and
 * symbolic paints most cells take stay cheap. */
__attribute__((noinline)) static uint32_t blend(const struct Clayterm *ct,
                                                uint32_t paint, uint32_t dst,
                                                int dst_fg, int take_source) {
  uint32_t alpha = paint >> 24;
  uint32_t rgb;
  if (known_rgb(ct, dst, dst_fg, &rgb))
    return mix(paint, rgb, alpha);
  return (take_source || alpha >= 128) ? paint & COLOR_MASK : dst;
}

/* Source-over of `paint` onto the cell color `dst` (no style bits), which is
 * a foreground when `dst_fg`. Over an unknown destination the nearer endpoint
 * wins, unless `take_source` makes the source win at any alpha. */
static inline uint32_t composite(const struct Clayterm *ct, uint32_t paint,
                                 uint32_t dst, int dst_fg, int take_source) {
  uint32_t alpha = paint >> 24;
  if (alpha == 255)
    return paint & COLOR_MASK;
  if (alpha == 0)
    return paint ? symbolic_cell(paint) : dst;
  return blend(ct, paint, dst, dst_fg, take_source);
}

/* Composite a background paint onto a cell, and onto the background a later
 * glyph takes there. Every background lands here or in fill_cell(), so they
 * also record what covers the graphics drawn so far. A paint that leaves the
 * cell as it was hides nothing (graphics-spec 7). Returns whether it painted.
 */
static bool paint_bg(struct Clayterm *ct, Cell *c, int x, int y,
                     uint32_t paint) {
  uint32_t alpha = paint >> 24;
  uint32_t rgb;
  if (paint == 0)
    return false;
  c->edge_cmd = 0;
  c->kept_bg = composite(ct, paint, c->kept_bg, 0, 0);
  if (alpha > 0 && alpha < 128 && !known_rgb(ct, c->bg, 0, &rgb))
    return false;
  c->bg = composite(ct, paint, c->bg, 0, 0);
  graphics_painted(&ct->graphics, x, y, true);
  return true;
}

/* Replace a cell with a glyph over an opaque background, both cell words. */
static void fill_cell(struct Clayterm *ct, Cell *c, int x, int y, uint32_t ch,
                      uint32_t fg, uint32_t bg) {
  *c = (Cell){.ch = ch, .fg = fg, .bg = bg, .kept_bg = bg};
  graphics_painted(&ct->graphics, x, y, true);
}

static void fill_cells(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                       uint32_t bg) {
  CellRange range = writable_range(ct, x0, y0, x1, y1);
  for (int y = range.y0; y < range.y1; y++) {
    Cell *c = cell_at(ct, ct->frames.current->cells, range.x0, y);
    for (int x = range.x0; x < range.x1; x++, c++)
      fill_cell(ct, c, x, y, ' ', ATTR_DEFAULT, bg);
  }
}

static bool paint_opaque(uint32_t paint) {
  return paint_symbolic(paint) || paint >> 24 == 255;
}

/* Composite a translucent element background over the glyph and underline it
 * covers. An unknown color stays, so that content never takes the background's
 * color; an edge glyph's colors are backgrounds themselves. An underline in the
 * default color follows the glyph's. */
static void tint(struct Clayterm *ct, Cell *c, uint32_t paint) {
  uint32_t style = c->fg & ATTR_STYLE;
  uint32_t fg = c->fg & ~ATTR_STYLE;
  uint32_t rgb;
  /* A later edge can expose the unblended ink or paper again. */
  if (c->edge_side)
    c->original = composite(ct, paint, c->original, 0, 0);
  if (c->edge_side != 0 || known_rgb(ct, fg, 1, &rgb))
    c->fg = composite(ct, paint, fg, 1, 0) | style;
  uint32_t flags = c->ul & UL_FLAGS;
  uint32_t color = c->ul & ~UL_FLAGS;
  if ((flags & UL_STYLE_MASK) && color != ATTR_DEFAULT &&
      known_rgb(ct, color, 1, &rgb))
    c->ul = composite(ct, paint, color, 1, 0) | flags;
}

static void tint_cells(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                       uint32_t paint) {
  CellRange range = writable_range(ct, x0, y0, x1, y1);
  for (int y = range.y0; y < range.y1; y++) {
    Cell *c = cell_at(ct, ct->frames.current->cells, range.x0, y);
    for (int x = range.x0; x < range.x1; x++, c++) {
      paint_bg(ct, c, x, y, paint);
      tint(ct, c, paint);
    }
  }
}

/* ── Group opacity (renderer-spec 7.17) ───────────────────────────── */

static uint32_t opacity_pool_rows(int h) { return 2u * (uint32_t)h; }

static uint32_t opacity_size(int w, int h) {
  uint32_t rows = opacity_pool_rows(h);
  return align8(rows * (uint32_t)w * sizeof(Cell)) +
         align8(rows * sizeof(int32_t)) +
         align8(OPACITY_DEPTH_MAX * (uint32_t)h * sizeof(int32_t));
}

static void opacity_resize(struct Clayterm *ct, char *base) {
  uint32_t rows = opacity_pool_rows(ct->h);
  ct->groups.pool = (Cell *)base;
  base += align8(rows * (uint32_t)ct->w * sizeof(Cell));
  ct->groups.free = (int32_t *)base;
  base += align8(rows * sizeof(int32_t));
  for (int k = 0; k < OPACITY_DEPTH_MAX; k++)
    ct->groups.stack[k].rows = (int32_t *)base + k * ct->h;
  ct->groups.depth = 0;
  ct->groups.overflow = 0;
}

static void report_opacity_exceeded(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->opacity_exceeded)
    return;
  frame->opacity_exceeded = true;
  if (frame->error_count >= FRAME_MAX_RENDER_ERRORS)
    return;
  static const char msg[] = "opacity groups exceed the renderer's storage; "
                            "the group is drawn at full opacity";
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)CLAYTERM_ERR_OPACITY_CAPACITY_EXCEEDED,
      .errorText = {.isStaticallyAllocated = true,
                    .length = (int32_t)(sizeof(msg) - 1),
                    .chars = msg},
      .userData = ct,
  };
}

static void group_begin(struct Clayterm *ct, uint32_t id, uint8_t alpha) {
  if (ct->groups.depth == 0) {
    uint32_t rows = opacity_pool_rows(ct->h);
    for (uint32_t k = 0; k < rows; k++)
      ct->groups.free[k] = (int32_t)(rows - 1 - k);
    ct->groups.free_count = (int32_t)rows;
  }
  if (ct->groups.depth == OPACITY_DEPTH_MAX) {
    ct->groups.overflow++;
    report_opacity_exceeded(ct);
    return;
  }
  OpacityGroup *g = &ct->groups.stack[ct->groups.depth++];
  g->id = id;
  g->alpha = alpha;
  g->full = false;
  for (int y = 0; y < ct->h; y++)
    g->rows[y] = -1;
}

/* Save rows y0..y1 of the grid, as they are before the next drawing command,
 * for every open group that has not drawn on them yet. */
static void group_touch(struct Clayterm *ct, float top, float bottom) {
  if (ct->groups.depth == 0)
    return;
  /* Fractional edges can reach one cell past the box. */
  int y0 = (int)__builtin_floorf(top) - 1;
  int y1 = (int)__builtin_ceilf(bottom) + 1;
  if (y0 < 0)
    y0 = 0;
  if (y1 > ct->h)
    y1 = ct->h;
  Cell *cells = ct->frames.current->cells;
  for (uint32_t k = 0; k < ct->groups.depth; k++) {
    OpacityGroup *g = &ct->groups.stack[k];
    if (g->full)
      continue;
    for (int y = y0; y < y1; y++) {
      if (g->rows[y] >= 0)
        continue;
      if (ct->groups.free_count == 0) {
        g->full = true;
        report_opacity_exceeded(ct);
        break;
      }
      int32_t row = ct->groups.free[--ct->groups.free_count];
      g->rows[y] = row;
      __builtin_memcpy(&ct->groups.pool[row * ct->w], &cells[y * ct->w],
                       (size_t)ct->w * sizeof(Cell));
    }
  }
}

static bool cell_blank(const Cell *c) {
  return c->ch == ' ' && c->combining[0] == 0;
}

static bool same_glyph(const Cell *a, const Cell *b) {
  if (a->ch != b->ch)
    return false;
  for (int k = 0; k < CELL_MAX_COMBINING; k++) {
    if (a->combining[k] != b->combining[k])
      return false;
    if (a->combining[k] == 0)
      break;
  }
  return true;
}

static bool cell_changed(const Cell *a, const Cell *b) {
  return !same_glyph(a, b) || a->fg != b->fg || a->bg != b->bg ||
         a->ul != b->ul || a->link != b->link || a->kept_bg != b->kept_bg;
}

/* Mix background `a`, drawn by the group, over `b`. Unknown RGB takes the
 * nearer color. */
static uint32_t mix_background(const struct Clayterm *ct, uint32_t a,
                               uint32_t b, uint32_t alpha) {
  uint32_t ra, rb;
  if (a == b)
    return a;
  if (known_rgb(ct, a, 0, &ra) && known_rgb(ct, b, 0, &rb))
    return mix(ra, rb, alpha);
  return alpha >= 128 ? a : b;
}

/* Mix RGB `a` over `b` at alpha, when both colors are known. Otherwise
 * leaves *out alone and returns false. */
static bool mix_known(const struct Clayterm *ct, uint32_t a, int a_fg,
                      uint32_t b, int b_fg, uint32_t alpha, uint32_t *out) {
  uint32_t ra, rb;
  if (!known_rgb(ct, a, a_fg, &ra) || !known_rgb(ct, b, b_fg, &rb))
    return false;
  *out = mix(ra, rb, alpha);
  return true;
}

/* An underline word whose color mixes with `other` like its glyph's
 * foreground: over it when `on_top`, under it otherwise. The default color
 * follows the glyph, and an unknown color stays. */
static uint32_t mix_underline(const struct Clayterm *ct, uint32_t ul,
                              uint32_t other, int other_fg, bool on_top,
                              uint32_t alpha) {
  uint32_t flags = ul & UL_FLAGS;
  uint32_t color = ul & ~UL_FLAGS;
  if (!(flags & UL_STYLE_MASK) || color == ATTR_DEFAULT)
    return ul;
  if (on_top)
    mix_known(ct, color, 1, other, other_fg, alpha, &color);
  else
    mix_known(ct, other, other_fg, color, 1, alpha, &color);
  return color | flags;
}

/* Flatten one cell: `b` before the group, `c` after it (renderer-spec
 * 7.17). */
static void flatten_cell(const struct Clayterm *ct, Cell *c, const Cell *b,
                         uint32_t alpha) {
  Cell a = *c;
  uint32_t a_fg = a.fg & ~ATTR_STYLE, b_fg = b->fg & ~ATTR_STYLE;
  uint32_t fg;
  Cell out;
  if (!same_glyph(&a, b) && !(cell_blank(&a) && !cell_blank(b))) {
    /* The group drew a glyph: over an unknown background it keeps its own
     * foreground. */
    out = a;
    if (mix_known(ct, a_fg, 1, b->bg, 0, alpha, &fg))
      out.fg = fg | (a.fg & ATTR_STYLE);
    out.ul = mix_underline(ct, a.ul, b->bg, 0, true, alpha);
  } else if (!same_glyph(&a, b)) {
    /* The group covered a glyph, which shows through it at 1 - alpha. */
    if (mix_known(ct, a.bg, 0, b_fg, 1, alpha, &fg)) {
      out = *b;
      out.fg = fg | (b->fg & ATTR_STYLE);
      out.ul = mix_underline(ct, b->ul, a.bg, 0, false, alpha);
    } else {
      out = alpha >= 128 ? a : *b;
    }
  } else {
    /* The same glyph, tinted or left alone. An unknown color stays. */
    out = a;
    if (mix_known(ct, a_fg, 1, b_fg, 1, alpha, &fg))
      out.fg = fg | (a.fg & ATTR_STYLE);
    uint32_t flags = a.ul & UL_FLAGS;
    uint32_t ul;
    if ((flags & UL_STYLE_MASK) && (b->ul & UL_STYLE_MASK) &&
        (a.ul & ~UL_FLAGS) != ATTR_DEFAULT &&
        (b->ul & ~UL_FLAGS) != ATTR_DEFAULT &&
        mix_known(ct, a.ul & ~UL_FLAGS, 1, b->ul & ~UL_FLAGS, 1, alpha, &ul))
      out.ul = ul | flags;
  }
  out.bg = mix_background(ct, a.bg, b->bg, alpha);
  out.kept_bg = mix_background(ct, a.kept_bg, b->kept_bg, alpha);
  out.edge_side = 0;
  out.eighths = 0;
  out.paper_fg = 0;
  out.blended_ink = 0;
  out.edge_cmd = 0;
  out.original = out.bg;
  *c = out;
}

/* Flatten the innermost open group into what is beneath it. */
static void group_end(struct Clayterm *ct) {
  if (ct->groups.overflow) {
    ct->groups.overflow--;
    return;
  }
  if (ct->groups.depth == 0)
    return;
  OpacityGroup *g = &ct->groups.stack[--ct->groups.depth];
  Cell *cells = ct->frames.current->cells;
  for (int y = 0; y < ct->h; y++) {
    int32_t row = g->rows[y];
    if (row < 0)
      continue;
    Cell *saved = &ct->groups.pool[row * ct->w];
    ct->groups.free[ct->groups.free_count++] = row;
    if (g->full)
      continue;
    Cell *c = &cells[y * ct->w];
    bool after_wide = false;
    for (int x = 0; x < ct->w; x++, c++) {
      if (g->alpha == 0)
        *c = saved[x];
      else if (cell_changed(c, &saved[x]))
        flatten_cell(ct, c, &saved[x], g->alpha);
      if (after_wide && !cell_blank(c)) {
        c->ch = ' ';
        c->combining[0] = 0;
      }
      after_wide = wcwidth(c->ch) > 1;
    }
  }
}

/* Flatten the group of element `id`. Groups nest like their elements, so it
 * is the innermost open one; a close with no open group is one Clay emitted
 * for an element it culled. */
static void group_end_of(struct Clayterm *ct, uint32_t id) {
  if (ct->groups.overflow ||
      (ct->groups.depth && ct->groups.stack[ct->groups.depth - 1].id == id))
    group_end(ct);
}

/* Draw an element background on whole cells. */
static void paint_cells(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                        uint32_t paint) {
  if (paint_opaque(paint))
    fill_cells(ct, x0, y0, x1, y1, composite(ct, paint, 0, 0, 0));
  else if (paint != 0)
    tint_cells(ct, x0, y0, x1, y1, paint);
}

/* The Cell.ul word for an underline drawn over the background `bg`. */
static uint32_t underline_cell(const struct Clayterm *ct, Underline ul,
                               uint32_t bg) {
  if (ul.style == 0)
    return 0;
  return (ul.style << UL_STYLE_SHIFT) | composite(ct, ul.paint, bg, 0, 1);
}

/* A glyph left in the second half of a wide glyph would hide it. */
__attribute__((noinline)) static void clear_second_half(struct Clayterm *ct,
                                                        int x, int y) {
  Cell *c = writable_cell(ct, x, y);
  if (c != NULL && c->ch != ' ')
    fill_cell(ct, c, x, y, ' ', ATTR_DEFAULT, c->kept_bg);
}

/* Draw a glyph `width` columns wide: its background composites first, then its
 * foreground and underline over that background. A transparent foreground draws
 * no glyph and leaves the cell's glyph in place. `c` is the cell at x, y, or
 * NULL when it is not writable. `text` is the text the glyph belongs to, or
 * NULL for a border glyph. Returns 1 when the glyph was drawn. */
__attribute__((always_inline)) static inline int
draw_glyph(struct Clayterm *ct, Cell *c, int x, int y, uint32_t ch, int width,
           uint32_t fg, uint32_t bg, uint32_t style, const TextStyle *text) {
  if (c == NULL)
    return 0;
  if (fg == 0) {
    if (paint_bg(ct, c, x, y, bg))
      c->edge_side = 0;
    Cell *next = width > 1 ? writable_cell(ct, x + 1, y) : NULL;
    if (next != NULL)
      paint_bg(ct, next, x + 1, y, bg);
    return 0;
  }
  /* A glyph replaces a sub-cell edge and draws on the cell's covering
   * background (renderer-spec 7.11). */
  bool uncovered = c->bg != c->kept_bg;
  c->bg = c->kept_bg;
  bool painted = paint_bg(ct, c, x, y, bg);
  uint32_t ul = 0;
  if (text != NULL) {
    /* A text without its own underline keeps a thin bottom border line already
     * in the cell (renderer-spec 7.15), the way a transparent bg keeps the
     * cell background, but never another text's underline. A thin top line's
     * overline is always kept. */
    ul = underline_cell(ct, text->underline, c->bg);
    if (ul == 0 && (c->fg & ATTR_UNDERLINE) && (c->ul & UL_THIN)) {
      ul = c->ul;
      style |= ATTR_UNDERLINE;
    }
    ul |= c->ul & UL_OVERLINE;
  }
  c->edge_side = 0;
  c->edge_cmd = 0;
  c->has_text = text != NULL;
  c->ch = ch;
  c->fg = composite(ct, fg, c->bg, 0, 1) | style;
  c->ul = ul;
  for (int i = 0; i < CELL_MAX_COMBINING; i++)
    c->combining[i] = 0;
  c->link = text != NULL ? text->link : 0;
  graphics_painted(&ct->graphics, x, y, uncovered);
  if (width > 1) {
    clear_second_half(ct, x + 1, y);
    graphics_painted(&ct->graphics, x + 1, y, painted);
  }
  return 1;
}

/* Surface a COMBINING_MARKS_EXCEEDED error once per frame. */
static void report_combining_exceeded(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->combining_exceeded)
    return;
  frame->combining_exceeded = true;
  if (frame->error_count >= FRAME_MAX_RENDER_ERRORS)
    return;
  static const char msg[] =
      "cell exceeds combining-mark limit of " CLAYTERM_STR(
          CELL_MAX_COMBINING) "; excess marks truncated";
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)CLAYTERM_ERR_COMBINING_MARKS_EXCEEDED,
      .errorText = {.isStaticallyAllocated = true,
                    .length = (int32_t)(sizeof(msg) - 1),
                    .chars = msg},
      .userData = ct,
  };
}

/* Append a combining-mark codepoint to the cell at (x, y) in the back buffer.
 * Marks beyond CELL_MAX_COMBINING are dropped (truncation from end) and
 * reported once per frame.
 */
static void append_combining(struct Clayterm *ct, int x, int y, uint32_t cp) {
  if (x < 0 || x >= ct->w || y < 0 || y >= ct->h)
    return;
  Cell *c = cell_at(ct, ct->frames.current->cells, x, y);
  for (int i = 0; i < CELL_MAX_COMBINING; i++) {
    if (c->combining[i] == 0) {
      c->combining[i] = cp;
      return;
    }
  }
  report_combining_exceeded(ct);
}

/* ── Color tiers and downmapping ──────────────────────────────────── */

/* Emission tiers (color-encoding-spec §5). */
#define TIER_TRUECOLOR 0
#define TIER_256 1
#define TIER_16 2

/* Nominal 16-color palette (color-encoding-spec §7.1): the "16" tier's
 * model of what each 4-bit index means when choosing the nearest one.
 * Not a claim about any terminal's actual palette. */
static const uint32_t NOMINAL_PALETTE[16] = {
    0x000000, 0xff0000, 0x00ff00, 0xffff00, 0x0000ff, 0xff00ff,
    0x00ffff, 0xc0c0c0, 0x808080, 0xff5555, 0x55ff55, 0xffff55,
    0x5555ff, 0xff55ff, 0x55ffff, 0xffffff,
};

/* 6x6x6 color cube channel values (indices 16-231). */
static const int CUBE_STEPS[6] = {0, 95, 135, 175, 215, 255};

/* Resolve the emission tier from the capability evidence pushed by the
 * host (color-encoding-spec §5). The colors <= 16 boundary matches the
 * colordepth denial mapping in terminfo-spec §6.3. */
static int resolve_tier(const struct Clayterm *ct) {
  if (ct->caps & RENDER_CAP_TRUE_COLOR)
    return TIER_TRUECOLOR;
  if (ct->colors <= 16)
    return TIER_16;
  return TIER_256;
}

/* Nearest nominal palette entry by squared Euclidean distance; ties
 * resolve to the lowest index (color-encoding-spec §7.2). */
static int map_16(uint32_t rgb) {
  int r = (rgb >> 16) & 0xff;
  int g = (rgb >> 8) & 0xff;
  int b = rgb & 0xff;
  int best = 0;
  int best_dist = -1;
  for (int i = 0; i < 16; i++) {
    uint32_t c = NOMINAL_PALETTE[i];
    int dr = r - (int)((c >> 16) & 0xff);
    int dg = g - (int)((c >> 8) & 0xff);
    int db = b - (int)(c & 0xff);
    int dist = dr * dr + dg * dg + db * db;
    if (best_dist < 0 || dist < best_dist) {
      best_dist = dist;
      best = i;
    }
  }
  return best;
}

/* The cube step for an exact cube value, or -1 when the value is not a
 * cube channel value. */
static int cube_exact(int v) {
  for (int i = 0; i < 6; i++) {
    if (CUBE_STEPS[i] == v)
      return i;
  }
  return -1;
}

/* Nearest cube step for an arbitrary channel value; ties resolve to the
 * smaller value (color-encoding-spec §7.3 rule 4). */
static int cube_step(int v) {
  int best = 0;
  int best_dist = -1;
  for (int i = 0; i < 6; i++) {
    int d = v - CUBE_STEPS[i];
    if (d < 0)
      d = -d;
    if (best_dist < 0 || d < best_dist) {
      best_dist = d;
      best = i;
    }
  }
  return best;
}

/* Downmap a 24-bit RGB value to a 256-palette index in 16-255, leaving
 * the theme-controlled 0-15 alone. Ordered rules; the first match wins
 * (color-encoding-spec §7.3). */
static int map_256(uint32_t rgb) {
  int r = (rgb >> 16) & 0xff;
  int g = (rgb >> 8) & 0xff;
  int b = rgb & 0xff;

  /* 1. exact cube match */
  int cr = cube_exact(r);
  int cg = cube_exact(g);
  int cb = cube_exact(b);
  if (cr >= 0 && cg >= 0 && cb >= 0)
    return 16 + 36 * cr + 6 * cg + cb;

  /* 2. grayscale: nearest of the ramp extended by both endpoints.
   * Candidates run in ascending index order (16, 231, 232..255), so a
   * strict comparison resolves ties to the lowest index. */
  if (r == g && g == b) {
    int best = 16;
    int best_dist = r; /* value 0 at index 16 */
    int d = 255 - r;   /* value 255 at index 231 */
    if (d < best_dist) {
      best = 231;
      best_dist = d;
    }
    for (int i = 0; i < 24; i++) {
      int val = 8 + 10 * i;
      d = r - val;
      if (d < 0)
        d = -d;
      if (d < best_dist) {
        best = 232 + i;
        best_dist = d;
      }
    }
    return best;
  }

  /* 3. nearest cube value per channel */
  return 16 + 36 * cube_step(r) + 6 * cube_step(g) + cube_step(b);
}

/* ── Escape sequence generation ───────────────────────────────────── */

static void emit_palette(Buffer *out, int index, int base, int bright) {
  buf_str(out, "\x1b[");
  buf_num(out, index < 8 ? base + index : bright + index - 8);
  buf_put(out, "m", 1);
}

/* Emit the SGR color sequence for one packed RGB value under the active
 * tier (color-encoding-spec §6). `is_fg` selects the foreground
 * (38, 3x/9x) or background (48, 4x/10x) code family. */
static void emit_sgr_color(struct Clayterm *ct, uint32_t rgb, int is_fg) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  switch (frame->color_tier) {
  case TIER_16: {
    int idx = map_16(rgb);
    int base = is_fg ? 30 : 40;
    if (idx >= 8)
      base += 60; /* aixterm bright codes: 90-97 / 100-107 */
    buf_str(out, "\x1b[");
    buf_num(out, base + (idx & 7));
    buf_put(out, "m", 1);
    break;
  }
  case TIER_256:
    buf_str(out, is_fg ? "\x1b[38;5;" : "\x1b[48;5;");
    buf_num(out, map_256(rgb));
    buf_put(out, "m", 1);
    break;
  default: /* TIER_TRUECOLOR */
    buf_str(out, is_fg ? "\x1b[38;2;" : "\x1b[48;2;");
    buf_num(out, (rgb >> 16) & 0xff);
    buf_put(out, ";", 1);
    buf_num(out, (rgb >> 8) & 0xff);
    buf_put(out, ";", 1);
    buf_num(out, rgb & 0xff);
    buf_put(out, "m", 1);
  }
}

/* Emit the underline color in a cell's underline word with SGR 58 in the
 * colon form for the active tier (color-encoding-spec §6), so a terminal
 * without SGR 58 skips it as one parameter. The "16" tier has no 4-bit form,
 * so it sends its nearest index as 58:5:N. */
static void emit_underline_color(struct Clayterm *ct, uint32_t ul) {
  Buffer *out = &ct->frames.current->context->output;
  uint32_t c = ul & ~UL_FLAGS;
  if (c & ATTR_DEFAULT) {
    if (!(c & ATTR_PALETTE))
      return; /* the default underline color, left by the reset */
    buf_str(out, "\x1b[58:5:");
    buf_num(out, (int)(c & 0xff));
    buf_put(out, "m", 1);
    return;
  }
  switch (ct->frames.current->color_tier) {
  case TIER_16:
    buf_str(out, "\x1b[58:5:");
    buf_num(out, map_16(c & COLOR_MASK));
    buf_put(out, "m", 1);
    break;
  case TIER_256:
    buf_str(out, "\x1b[58:5:");
    buf_num(out, map_256(c & COLOR_MASK));
    buf_put(out, "m", 1);
    break;
  default: /* TIER_TRUECOLOR */
    buf_str(out, "\x1b[58:2::");
    buf_num(out, (c >> 16) & 0xff);
    buf_put(out, ":", 1);
    buf_num(out, (c >> 8) & 0xff);
    buf_put(out, ":", 1);
    buf_num(out, c & 0xff);
    buf_put(out, "m", 1);
  }
}

/* Emit a cell's underline (renderer-spec 7.14). Without the styledUnderline
 * capability every style is a plain SGR 4 and no color is sent, because a
 * terminal that does not know 4:N or 58 may read their parameters as other
 * attributes. */
static void emit_underline(struct Clayterm *ct, uint32_t ul) {
  Buffer *out = &ct->frames.current->context->output;
  uint32_t style = (ul & UL_STYLE_MASK) >> UL_STYLE_SHIFT;
  if (!(ct->caps & RENDER_CAP_STYLED_UNDERLINE)) {
    buf_str(out, "\x1b[4m");
    return;
  }
  if (style > UL_SOLID && style <= UL_DASHED) {
    buf_str(out, "\x1b[4:");
    buf_num(out, (int)style);
    buf_put(out, "m", 1);
  } else {
    buf_str(out, "\x1b[4m");
  }
  emit_underline_color(ct, ul);
}

static void emit_attr(struct Clayterm *ct, uint32_t fg, uint32_t bg,
                      uint32_t ul) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  if (fg == frame->emission.lastfg && bg == frame->emission.lastbg &&
      ul == frame->emission.lastul)
    return;

  /* SGR reset */
  buf_str(out, "\x1b[0m");

  /* style attributes from fg high byte */
  if (fg & ATTR_BOLD)
    buf_str(out, "\x1b[1m");
  if (fg & ATTR_DIM)
    buf_str(out, "\x1b[2m");
  if (fg & ATTR_ITALIC)
    buf_str(out, "\x1b[3m");
  if (fg & ATTR_UNDERLINE)
    emit_underline(ct, ul);
  if (fg & ATTR_BLINK)
    buf_str(out, "\x1b[5m");
  if (fg & ATTR_REVERSE)
    buf_str(out, "\x1b[7m");
  if (fg & ATTR_STRIKEOUT)
    buf_str(out, "\x1b[9m");
  if (ul & UL_OVERLINE)
    buf_str(out, "\x1b[53m");

  /* foreground: palette, tiered RGB, or default (left by the reset) */
  if (fg & ATTR_DEFAULT) {
    if (fg & ATTR_PALETTE)
      emit_palette(out, (int)(fg & 0xff), 30, 90);
  } else {
    emit_sgr_color(ct, fg & COLOR_MASK, 1);
  }

  /* background: same */
  if (bg & ATTR_DEFAULT) {
    if (bg & ATTR_PALETTE)
      emit_palette(out, (int)(bg & 0xff), 40, 100);
  } else {
    emit_sgr_color(ct, bg & COLOR_MASK, 0);
  }

  frame->emission.lastfg = fg;
  frame->emission.lastbg = bg;
  frame->emission.lastul = ul;
}

/** Emit CUP sequence. `row` is the 1-based terminal row of the region. */
static void emit_cursor(struct Clayterm *ct, int x, int y, int row) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  buf_str(out, "\x1b[");
  buf_num(out, y + row);
  buf_put(out, ";", 1);
  buf_num(out, x + 1);
  buf_put(out, "H", 1);
}

static void emit_ch(struct Clayterm *ct, int x, int y, int row, uint32_t ch) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  if (frame->emission.lastx != x - 1 || frame->emission.lasty != y) {
    emit_cursor(ct, x, y, row);
  }
  frame->emission.lastx = x;
  frame->emission.lasty = y;

  if (!iswprint(ch))
    ch = 0xfffd;
  buf_char(out, ch);
}

/* ── Hyperlinks (renderer-spec 7.13) ──────────────────────────────── */

/* Whether two cell links name different targets. Each link indexes its own
 * frame's runlist, so targets compare by their bytes. */
static int link_differs(const uint32_t *a_runlist, uint32_t a,
                        const uint32_t *b_runlist, uint32_t b) {
  if (a == 0 || b == 0)
    return a != b;
  uint32_t n = a_runlist[a];
  if (n != b_runlist[b])
    return 1;
  const char *pa = (const char *)&a_runlist[a + 1];
  const char *pb = (const char *)&b_runlist[b + 1];
  for (uint32_t i = 0; i < n; i++) {
    if (pa[i] != pb[i])
      return 1;
  }
  return 0;
}

/* Make `link` the hyperlink the output stream has open, so the terminal
 * attaches it to the cells written next. 0 closes the open link. Emits
 * nothing when that target is already open, which keeps one link open across
 * cursor movement and across adjacent texts that share a target. */
static void emit_link(struct Clayterm *ct, uint32_t link) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  const uint32_t *runlist = frame->runlist;
  if (link == frame->emission.link ||
      !link_differs(runlist, link, runlist, frame->emission.link))
    return;
  buf_str(out, "\x1b]8;;"); /* OSC 8, no parameters */
  if (link)
    buf_put(out, (const char *)&runlist[link + 1], (int)runlist[link]);
  buf_str(out, "\x1b\\"); /* ST */
  frame->emission.link = link;
}

/**
 * Diff the current frame's cells against the last frame and emit changed cells
 * using absolute CUP positioning (\x1b[row;colH). Unchanged cells are
 * skipped, making this efficient for subsequent frames where most of
 * the screen is static. Derived from termbox2 tb_present.
 */
static inline __attribute__((always_inline)) void
present_cups(struct Clayterm *ct, int row, bool check_links) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  CaretState *caret = &frame->caret;

  /* Synchronized Output (DEC mode 2026): the terminal buffers everything
   * between BSU and ESU and presents it in one atomic repaint, so a frame
   * never tears mid-update. Unsupported terminals ignore the private mode;
   * whether we emit the wrap at all is decided by the sync-output
   * capability. */
  int sync = ct->caps & RENDER_CAP_SYNC_OUTPUT;
  int start = out->length;
  if (sync)
    buf_str(out, "\x1b[?2026h");
  /* Body start: the no-op check below compares against this so the BSU
   * itself never counts as frame content. */
  int body = out->length;
  graphics_write_uploads(&ct->graphics, out);
  const uint32_t *runlist = frame->runlist;
  const uint32_t *front_runlist = ct->frames.previous->runlist;

  for (int y = 0; y < ct->h; y++) {
    for (int x = 0; x < ct->w;) {
      Cell *back = cell_at(ct, frame->cells, x, y);
      Cell *front = cell_at(ct, ct->frames.previous->cells, x, y);

      int w = wcwidth(back->ch);
      if (w < 1)
        w = 1;

      /* If a narrow glyph was floated onto a trailing column of this wide
       * char, render_text left the lead cell but the trailing cell now
       * holds a non-space glyph. Collapse the orphaned lead to a space and
       * treat it as width-1 so the overlay glyph emits on the next pass. */
      if (w > 1) {
        for (int i = 1; i < w && x + i < ct->w; i++) {
          Cell *bw = cell_at(ct, frame->cells, x + i, y);
          if (bw->ch != ' ') {
            back->ch = ' ';
            w = 1;
            break;
          }
        }
      }

      /* Most cells carry no link in either frame; skip the comparison. */
      if (cell_cmp(back, front) ||
          (check_links && (back->link | front->link) &&
           link_differs(runlist, back->link, front_runlist, front->link))) {
        if (check_links)
          emit_link(ct, back->link);
        emit_attr(ct, back->fg, back->bg, back->ul);

        if (w > 1 && x >= ct->w - (w - 1)) {
          /* wide char doesn't fit, send spaces */
          for (int i = x; i < ct->w; i++)
            emit_ch(ct, i, y, row, ' ');
        } else {
          emit_ch(ct, x, y, row, back->ch);
          for (int ci = 0; ci < CELL_MAX_COMBINING && back->combining[ci]; ci++)
            buf_char(out, back->combining[ci]);
        }
      }
      /* The completed frame becomes the next diff baseline. Mark every
       * fitting wide glyph, including unchanged ones, so a later narrow
       * glyph redraws the terminal's continuation cell. */
      if (w > 1 && x < ct->w - (w - 1)) {
        for (int i = 1; i < w; i++) {
          Cell *tail = cell_at(ct, frame->cells, x + i, y);
          tail->ch = 0xffffffff;
          tail->fg = 0xffffffff;
          tail->bg = 0xffffffff;
          tail->link = 0;
        }
      }
      x += w;
    }
  }

  /* Leave no link open past the frame's cell bytes (renderer-spec 7.13). */
  if (check_links)
    emit_link(ct, 0);
  graphics_write_placements(&ct->graphics, out);

  /* Show a declared caret once its cell is resolved. Otherwise, hide the
   * cursor if the renderer previously showed it. */
  bool show_caret = caret->declared && caret->placed;
  if (show_caret) {
    emit_cursor(ct, caret->x, caret->y, row);
    buf_str(out, "\x1b[?25h");
  } else if (frame->cursor_visible) {
    buf_str(out, "\x1b[?25l");
  }
  frame->cursor_visible = show_caret;

  if (out->length == body) {
    /* Nothing was emitted — no cell changes and no caret transition.
     * Rewind the BSU so a no-op frame still produces zero bytes. */
    out->length = start;
  } else if (sync) {
    buf_str(out, "\x1b[?2026l"); /* ESU: end synchronized update */
  }
}

/**
 * Emit current cells as newline-separated rows without CUP positioning.
 * Every cell is written (no diffing), and the completed frame becomes
 * the baseline for the next render. This is
 * used for inline "region" rendering where the caller manages cursor
 * positioning externally and the output must work in pipes.
 */
static void present_lines(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  for (int y = 0; y < ct->h; y++) {
    if (y > 0) {
      /* Each row stands alone: no link stays open across the newline. */
      emit_link(ct, 0);
      buf_put(out, "\n", 1);
    }
    for (int x = 0; x < ct->w;) {
      Cell *back = cell_at(ct, frame->cells, x, y);

      int w = wcwidth(back->ch);
      if (w < 1)
        w = 1;

      /* If a narrow glyph was floated onto a trailing column of this wide
       * char, render_text left the lead cell but the trailing cell now
       * holds a non-space glyph. Collapse the orphaned lead to a space and
       * treat it as width-1 so the overlay glyph emits on the next pass. */
      if (w > 1) {
        for (int i = 1; i < w && x + i < ct->w; i++) {
          Cell *bw = cell_at(ct, frame->cells, x + i, y);
          if (bw->ch != ' ') {
            back->ch = ' ';
            w = 1;
            break;
          }
        }
      }

      emit_link(ct, back->link);
      emit_attr(ct, back->fg, back->bg, back->ul);

      if (w > 1 && x >= ct->w - (w - 1)) {
        for (int i = x; i < ct->w; i++) {
          buf_char(out, ' ');
        }
      } else {
        uint32_t ch = back->ch;
        if (!iswprint(ch))
          ch = 0xfffd;
        buf_char(out, ch);
        for (int ci = 0; ci < CELL_MAX_COMBINING && back->combining[ci]; ci++)
          buf_char(out, back->combining[ci]);
        for (int i = 1; i < w; i++) {
          Cell *fw = cell_at(ct, frame->cells, x + i, y);
          fw->ch = 0xffffffff;
          fw->fg = 0xffffffff;
          fw->bg = 0xffffffff;
          fw->link = 0;
        }
      }
      x += w;
    }
  }
  emit_link(ct, 0);
}

/* ── Color conversion ─────────────────────────────────────────────── */

/* The paint a Clay color carries for a background (bg != 0) or foreground
 * field, with `alpha` as its alpha byte. */
static uint32_t clay_paint(Clay_Color c, uint32_t alpha, int bg) {
  if (ct_color_is_terminal(c)) {
    if (c.g >= 0)
      return CLAYTERM_COLOR_PALETTE | (uint8_t)c.g;
    return bg ? CLAYTERM_COLOR_BG_DEFAULT : CLAYTERM_COLOR_FG_DEFAULT;
  }
  if (alpha == 0)
    return 0;
  uint8_t r = (uint8_t)c.r;
  uint8_t g = (uint8_t)c.g;
  uint8_t b = (uint8_t)c.b;
  return (alpha << 24) | ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
}

/* ── Clay render backend ──────────────────────────────────────────── */

/* Draw an element's thin top and bottom border lines (renderer-spec 7.15)
 * across columns [x0, x1) of its rows [y0, y1), keeping the cells' characters.
 * The bottom row is underlined; the top row is overlined, and its blank cells
 * take the line's color, since an overline is drawn in the cell foreground. */
static void render_thin_lines(struct Clayterm *ct, int x0, int x1, int y0,
                              int y1, const ElementPaint *paint) {
  if (paint == NULL || y1 <= y0)
    return;
  for (int x = x0; x < x1; x++) {
    Cell *c;
    if (paint->underline.style != 0 &&
        (c = writable_cell(ct, x, y1 - 1)) != NULL) {
      c->edge_side = 0;
      c->edge_cmd = 0;
      c->fg |= ATTR_UNDERLINE;
      uint32_t ul = underline_cell(ct, paint->underline, c->bg);
      c->ul = ul | UL_THIN | (c->ul & UL_OVERLINE);
      graphics_painted(&ct->graphics, x, y1 - 1, false);
      /* Without styled underlines the terminal draws the line in the cell
       * foreground, so blank cells take its color, as on a thin top side. */
      uint32_t color = ul & ~UL_STYLE_MASK;
      if (!(ct->caps & RENDER_CAP_STYLED_UNDERLINE) && c->ch == ' ' &&
          (color & (ATTR_DEFAULT | ATTR_PALETTE)) != ATTR_DEFAULT)
        c->fg = (c->fg & ATTR_MASK & ~ATTR_DEFAULT) | color;
    }
    if (paint->overline_fg != 0 && (c = writable_cell(ct, x, y0)) != NULL) {
      c->edge_side = 0;
      c->edge_cmd = 0;
      c->ul |= UL_OVERLINE;
      graphics_painted(&ct->graphics, x, y0, false);
      if (c->ch == ' ')
        c->fg = composite(ct, paint->overline_fg, c->bg, 0, 1) |
                (c->fg & ATTR_STYLE);
    }
  }
}

/* ── Sub-cell rect edges (renderer-spec 7.11) ────────────────────── */

/* Eighth-block ramps. Only the LEFT (U+2589..U+258F) and LOWER (U+2581..U+2587)
 * families are widely supported; right and upper coverage is the same glyph
 * with fg and bg swapped. */
static uint32_t block_left(int n) {
  return 0x2590u - (uint32_t)n;
} /* n=1..7 -> ▏..▉ */
static uint32_t block_lower(int n) {
  return 0x2580u + (uint32_t)n;
} /* n=1..7 -> ▁..▇ */

/* Opposite sides have opposite signs. A right or bottom box edge paints the
 * left or upper portion of the cell, respectively. */
typedef enum {
  EDGE_LEFT = -1,
  EDGE_RIGHT = 1,
  EDGE_TOP = -2,
  EDGE_BOTTOM = 2
} EdgeSide;

/* A bg cell word can serve as a glyph's fg unless it is the terminal's default
 * background, which has no foreground form. */
static int fg_able(uint32_t word) {
  return !(word & ATTR_DEFAULT) || (word & ATTR_PALETTE);
}

/* The upper and right families exist only at one eighth (U+2594, U+2595) and
 * one half (U+2580, U+2590). Rounds an amount in eighths to 0, 1, 4 or 8. */
static int sparse_eighths(int a) {
  return a <= 0 ? 0 : a <= 2 ? 1 : a <= 5 ? 4 : 8;
}

/* Whether an edge that covers `cov` of a cell covers its center, counting top
 * and left box edges and not bottom and right ones (renderer-spec 7.11). */
static bool covers_center(EdgeSide side, float cov) {
  return side < 0 ? cov >= 0.5f : cov > 0.5f;
}

/* Whether the cell in column x shows only its background, so that a
 * translucent edge glyph would replace nothing. The second half of a wide
 * glyph is stored as a blank. */
static bool cell_empty(const Cell *c, int x) {
  return c->ch == ' ' && !c->has_text && c->ul == 0 &&
         !(x > 0 && wcwidth(c[-1].ch) > 1);
}

/* cov in (0,1): the fraction of this cell the fill covers, measured inward
 * from the box edge. The cell's current bg is the paper, so the edge
 * composites over whatever it slides across, except where it meets another
 * box's opposite edge: there the paper is that box's color.
 *
 * The preferred form draws a left or lower eighth-block, whose fg is the
 * paper for LEFT and BOTTOM edges and the fill for RIGHT and TOP edges. The
 * terminal's default background has no fg form, so when that color is the
 * default the cell uses the other color as fg with an upper or right glyph,
 * rounded to the amounts those families have. When neither color has an fg
 * form, both are the default background and the cell snaps the way cell
 * coverage would (renderer-spec 7.11). */
static void edge_cell(struct Clayterm *ct, int x, int y, EdgeSide side,
                      float cov, uint32_t src) {
  Cell *cell = writable_cell(ct, x, y);
  int n = (int)(cov * 8.0f + 0.5f); /* 8 hard sub-positions per axis */
  if (cell == NULL || n <= 0)
    return;
  if (n >= 8) {
    paint_cells(ct, x, y, x + 1, y + 1, src);
    return;
  }

  int shared = cell->edge_side == -side ? cell->eighths + n : 0;
  uint32_t paper = cell->bg;
  uint32_t under = cell->bg;
  if (shared >= 8) {
    paper = cell->paper_fg ? cell->bg : cell->fg;
    under = cell->paper_fg ? cell->fg : cell->bg;
  }
  if (!paint_opaque(src)) {
    /* Two halves of an odd eighth both round up, so boxes that meet can add
     * up to nine. Past that they overlap. */
    if (!cell_empty(cell, x) && shared != 8 && shared != 9) {
      if (covers_center(side, cov))
        paint_cells(ct, x, y, x + 1, y + 1, src);
      return;
    }
    uint32_t rgb;
    if (src >> 24 < 128 && !known_rgb(ct, under, 0, &rgb))
      return;
  }
  uint32_t fill = composite(ct, src, under, 0, 0);
  uint32_t kept_bg = covers_center(side, cov)
                         ? composite(ct, src, cell->kept_bg, 0, 0)
                         : cell->kept_bg;

  /* A later edge that covers the earlier one leaves the same paper
   * exposed. The old glyph's background may be the hidden fill. */
  bool gap = shared > 0 && shared < 8;
  bool covers_edge = cell->edge_side == side && n >= cell->eighths;
  if (gap || covers_edge)
    paper = cell->blended_ink ? (cell->paper_fg ? cell->fg : cell->bg)
                              : cell->original;

  /* A block has room for one ink and the paper between the boxes. Keep
   * the larger portion, preferring the upper or left one on a tie. */
  if (gap && (cell->eighths > n || (cell->eighths == n && side < 0))) {
    side = cell->edge_side;
    n = cell->eighths;
    fill = cell->blended_ink ? cell->original
                             : (cell->paper_fg ? cell->bg : cell->fg);
  }

  int horizontal = side == EDGE_LEFT || side == EDGE_RIGHT;
  int swap = side == EDGE_LEFT || side == EDGE_BOTTOM;
  uint32_t glyph;
  if (fg_able(swap ? paper : fill)) {
    int k = swap ? 8 - n : n;
    glyph = horizontal ? block_left(k) : block_lower(k);
  } else {
    /* sparse form: the fill sits on the glyph side for LEFT and BOTTOM edges */
    if (!fg_able(swap ? fill : paper)) {
      if (n >= 4)
        fill_cell(ct, cell, x, y, ' ', ATTR_DEFAULT, fill);
      return;
    }
    int a = sparse_eighths(swap ? n : 8 - n);
    if (gap && a == 8)
      a = 4;
    if (a == 8) {
      if (!swap)
        return;
      glyph = ' ';
    } else {
      swap = !swap;
      glyph = horizontal ? (a == 1 ? 0x2595u : 0x2590u)
                         : (a == 1 ? 0x2594u : 0x2580u);
    }
  }
  fill_cell(ct, cell, x, y, glyph, swap ? paper : fill, swap ? fill : paper);
  cell->kept_bg = kept_bg;
  cell->edge_side = side;
  cell->eighths = n;
  cell->paper_fg = swap;
  cell->blended_ink = false;
  cell->original = paper;
}

/* A covered corner draws nothing, but text on it takes the fill. Under a
 * translucent fill, one that holds content is tinted like any covered cell. */
static void corner_cell(struct Clayterm *ct, int x, int y, uint32_t src) {
  Cell *cell = writable_cell(ct, x, y);
  if (cell == NULL)
    return;
  cell->edge_cmd = 0;
  if (paint_opaque(src) || cell_empty(cell, x))
    cell->kept_bg = composite(ct, src, cell->kept_bg, 0, 0);
  else
    paint_cells(ct, x, y, x + 1, y + 1, src);
}

/* Whether the box fully covers at least one cell. Edge cells only express
 * coverage measured from a fully covered neighbor, so a box that covers no
 * whole cell draws by cell coverage instead (renderer-spec 7.11). */
static int covers_whole_cell(Clay_BoundingBox b) {
  float r = b.x + b.width, btm = b.y + b.height;
  int xi0 = (int)b.x + (b.x > (float)(int)b.x ? 1 : 0);
  int yi0 = (int)b.y + (b.y > (float)(int)b.y ? 1 : 0);
  return xi0 < (int)r && yi0 < (int)btm;
}

/* First cell whose center lies at or past a layout edge (§7.11). */
static int cell_edge(float v) { return (int)__builtin_ceilf(v - 0.5f); }

/* Intervening text splits a run only where it paints. */
typedef struct {
  const Clay_RenderCommand *first, *at, *end;
  Fill *fills;
} PaintRun;

static bool plain_rgb_box(const struct Clayterm *ct,
                          const Clay_RenderCommand *cmd) {
  if (cmd->commandType != CLAY_RENDER_COMMAND_TYPE_RECTANGLE ||
      cmd->userData != &ct->plain_paint || ct->frames.current->clip.enabled ||
      !(ct->caps & RENDER_CAP_TRUE_COLOR))
    return false;
  Clay_BoundingBox b = cmd->boundingBox;
  Clay_Color bg = cmd->renderData.rectangle.backgroundColor;
  return !ct_color_is_terminal(bg) && b.x >= 0 && b.y >= 0 &&
         b.x + b.width <= ct->w && b.y + b.height <= ct->h &&
         covers_whole_cell(b);
}

static bool plain_box(const struct Clayterm *ct,
                      const Clay_RenderCommand *cmd) {
  return plain_rgb_box(ct, cmd) &&
         cmd->renderData.rectangle.backgroundColor.a == 255;
}

static bool on_grid(Clay_BoundingBox b) {
  return b.x == __builtin_floorf(b.x) && b.y == __builtin_floorf(b.y) &&
         b.width == __builtin_floorf(b.width) &&
         b.height == __builtin_floorf(b.height);
}

static bool fractional_box(const struct Clayterm *ct,
                           const Clay_RenderCommand *cmd) {
  return plain_box(ct, cmd) && !on_grid(cmd->boundingBox);
}

static bool crosses(Clay_BoundingBox b, int left, int top, int right,
                    int bottom) {
  return b.x < right && b.y < bottom && b.x + b.width > left &&
         b.y + b.height > top;
}

static int text_width(const char *p, int rem);

static bool text_covers(const Clay_RenderCommand *cmd, int x, int y) {
  Clay_BoundingBox b = cmd->boundingBox;
  int left = cell_edge(b.x);
  Clay_StringSlice line = cmd->renderData.text.stringContents;
  return y == cell_edge(b.y) && x >= left &&
         x - left < text_width(line.chars, line.length);
}

/* Leave the cell on its original paper until the last partial fill.
 * A full cover hides every earlier command at this position. */
static int collect_fills(const PaintRun *run, int x, int y, bool *label) {
  for (const Clay_RenderCommand *p = run->at + 1; p < run->end; p++) {
    if (p->commandType == CLAY_RENDER_COMMAND_TYPE_TEXT) {
      /* A letter can inherit the background of this edge. */
      if (text_covers(p, x, y))
        break;
    } else if (crosses(p->boundingBox, x, y, x + 1, y + 1))
      return 0;
  }

  int count = 0;
  for (const Clay_RenderCommand *p = run->first; p <= run->at; p++) {
    if (p->commandType == CLAY_RENDER_COMMAND_TYPE_TEXT) {
      if (text_covers(p, x, y)) {
        const TextStyle *style = p->userData;
        *label = style->bg == 0;
        if (!*label)
          count = 0;
      }
      continue;
    }
    Clay_BoundingBox b = p->boundingBox;
    if (!crosses(b, x, y, x + 1, y + 1))
      continue;
    float l = b.x - x, t = b.y - y, r = b.x + b.width - x,
          bottom = b.y + b.height - y;
    if (l <= 0 && t <= 0 && r >= 1 && bottom >= 1) {
      *label = false;
      count = 0;
      continue;
    }
    Rect bounds = {l > 0 ? l : 0, t > 0 ? t : 0, r < 1 ? r : 1,
                   bottom < 1 ? bottom : 1};
    /* Discard earlier fills hidden entirely by this one. */
    while (count) {
      Rect prev = run->fills[count - 1].bounds;
      if (prev.x0 < bounds.x0 || prev.y0 < bounds.y0 || prev.x1 > bounds.x1 ||
          prev.y1 > bounds.y1)
        break;
      count--;
    }
    run->fills[count++] = (Fill){
        bounds, clay_paint(p->renderData.rectangle.backgroundColor, 255, 1) &
                    COLOR_MASK};
  }
  return count;
}

/* A blank cell can still be the trailing half of a wide glyph.
 * Return false when the ordinary edge rules apply. */
static bool fit_cell(struct Clayterm *ct, const PaintRun *run, int x, int y,
                     EdgeSide side, float amount) {
  Cell *c = writable_cell(ct, x, y);
  if (!c || (c->bg & ATTR_DEFAULT) || c->edge_side ||
      (x > 0 && wcwidth(c[-1].ch) > 1))
    return false;
  bool plain = !c->has_text && c->ch == ' ' && c->fg == ATTR_DEFAULT &&
               !c->combining[0] && !c->link && !c->ul;
  /* Corners and edges that round away leave the letter visible. */
  int n = (int)(amount * 8 + .5f);
  if (!plain && (!side || n == 0))
    return false;

  bool label = false;
  int count = collect_fills(run, x, y, &label);
  if (!plain && !label)
    return false;
  uint32_t kept_bg = c->kept_bg;
  if (count) {
    Block block;
    uint32_t paper = c->bg;
    if (!fit_seam(run->fills, count, &block)) {
      /* Only a solid seam can erase an intervening letter without
       * inheriting the background of its text cell. */
      if (label)
        return false;
      block = fit_block(run->fills, count, paper);
    }
    bool paper_fg = side == EDGE_LEFT || side == EDGE_BOTTOM;
    /* On odd-width cells, ▐ can cover one more pixel than an inverted ▌.
     * Draw the same side as the right quadrants above and below it. */
    if (count == 1 && side == EDGE_LEFT && block.ch == 0x258c) {
      block = (Block){0x2590, block.bg, block.fg};
      paper_fg = false;
    }
    if (block.fg == block.bg)
      fill_cell(ct, c, x, y, ' ', ATTR_DEFAULT, block.bg);
    else
      fill_cell(ct, c, x, y, block.ch, block.fg, block.bg);

    if (plain && count == 1 && side) {
      c->edge_cmd = 1 + (run->at - ct->clay->renderCommands.internalArray);
      c->original = paper;
    }

    /* Even a sliver rounded to zero can put blended ink in the background.
     * An opposite edge still needs the paper from before this fit. */
    if (count == 1 && side && n < 8) {
      c->edge_side = side;
      c->eighths = n;
      /* A solid cell keeps only its background color. */
      c->paper_fg = block.fg != block.bg && paper_fg;
      c->blended_ink = block.fg == block.bg || n == 0 || amount < n / 8.f;
      c->original = c->blended_ink ? run->fills[0].color : paper;
    }
  }
  c->kept_bg = kept_bg;
  return true;
}

static uint32_t rect_paint(Clay_Color color) {
  /* Transitions interpolate alpha as a float. */
  uint32_t alpha = color.a >= 255.f ? 255 : (uint32_t)(color.a + .5f);
  return clay_paint(color, alpha, 1);
}

/* Clay caps the command array at its element capacity. Zero means there
 * is no earlier edge in this cell. */
_Static_assert(FRAME_ELEMENT_CAPACITY <= UINT16_MAX, "edge command index");

/* Two disjoint fills share the paper under the first edge. Compare the
 * actual bounds before rounding, including when a sliver rounded away. */
static bool touching_edge(struct Clayterm *ct, Cell *c, int x, int y,
                          const Clay_RenderCommand *cmd, EdgeSide side,
                          uint32_t ink) {
  const Clay_RenderCommand *prev =
      &ct->clay->renderCommands.internalArray[c->edge_cmd - 1];
  uint32_t prior = rect_paint(prev->renderData.rectangle.backgroundColor);
  if (paint_opaque(prior) && paint_opaque(ink))
    return false;
  Clay_BoundingBox a = prev->boundingBox, b = cmd->boundingBox;
  bool column = side == EDGE_LEFT || side == EDGE_RIGHT;
  if (!column) {
    a = (Clay_BoundingBox){a.y, a.x, a.height, a.width};
    b = (Clay_BoundingBox){b.y, b.x, b.height, b.width};
  }
  int cross = column ? y : x;
  if (a.y > cross || a.y + a.height < cross + 1)
    return false;
  bool first = side == EDGE_RIGHT || side == EDGE_BOTTOM;
  /* Nested offsets can put a shared end a few float steps from the next
   * start. Use the right or lower box's start in either paint order, and
   * never bridge half an eighth of a cell. */
  float split = first ? a.x : b.x;
  float far_edge = first ? b.x + b.width : a.x + a.width;
  float delta = __builtin_fabsf(far_edge - split);
  if (delta > __FLT_EPSILON__ * (far_edge + split) || delta >= 1.f / 16)
    return false;

  /* A fitted edge saves whichever color the block approximation changed.
   * An ordinary or fully rounded edge saves the paper directly. */
  uint32_t paper = c->edge_side && c->blended_ink
                       ? (c->paper_fg ? c->fg : c->bg)
                       : c->original;
  uint32_t old = composite(ct, prior, paper, 0, 0);
  uint32_t now = composite(ct, ink, paper, 0, 0);
  split -= column ? x : y;
  uint32_t start = first ? now : old, end = first ? old : now;
  Block block = seam_block(column, split, start, end);
  fill_cell(ct, c, x, y, block.ch, block.fg, block.bg);
  c->kept_bg = split > .5f ? start : end;
  return true;
}

static void paint_edge(struct Clayterm *ct, const PaintRun *run,
                       const Clay_RenderCommand *cmd, int x, int y,
                       EdgeSide side, float amount, uint32_t ink) {
  Cell *c = writable_cell(ct, x, y);
  if (!c)
    return;
  bool remember_alpha = cmd && !run && !c->edge_side && !c->edge_cmd &&
                        !(c->bg & ATTR_DEFAULT) && c->fg == ATTR_DEFAULT &&
                        !c->link && !c->combining[0] && cell_empty(c, x);
  if (cmd && c->edge_cmd && touching_edge(ct, c, x, y, cmd, side, ink))
    return;
  c->edge_cmd = 0;
  uint32_t paper = c->bg;
  if (!run || !fit_cell(ct, run, x, y, side, amount))
    edge_cell(ct, x, y, side, amount, ink);
  else if (covers_center(side, amount))
    c->kept_bg = ink & COLOR_MASK;
  if (remember_alpha) {
    c->edge_cmd = 1 + (cmd - ct->clay->renderCommands.internalArray);
    c->original = paper;
  }
}

static void render_rect_cov(struct Clayterm *ct, Clay_BoundingBox b,
                            uint32_t src, const PaintRun *run,
                            const Clay_RenderCommand *cmd) {
  float l = b.x, r = b.x + b.width;
  float t = b.y, btm = b.y + b.height;

  /* floor==trunc and ceil==trunc+frac for the non-negative coords Clay emits,
   * so we avoid libm. xi0/yi0 = ceil (first fully-covered), xi1/yi1 = floor. */
  int xi0 = (int)l + (l > (float)(int)l ? 1 : 0);
  int yi0 = (int)t + (t > (float)(int)t ? 1 : 0);
  int xi1 = (int)r;
  int yi1 = (int)btm;

  paint_cells(ct, xi0, yi0, xi1, yi1, src); /* interior */

  float lf = (float)xi0 - l; /* edge slivers */
  float rf = r - (float)xi1;
  float tf = (float)yi0 - t;
  float bf = btm - (float)yi1;

  /* Trim distant commands once per rectangle, before walking its edges. */
  PaintRun nearby;
  if (run && (lf || rf || tf || bf)) {
    nearby = *run;
    int right = xi1 + (rf > 0), bottom = yi1 + (bf > 0);
    while (nearby.first < run->at &&
           !crosses(nearby.first->boundingBox, (int)l, (int)t, right, bottom))
      nearby.first++;
    while (nearby.end > run->at + 1 &&
           !crosses(nearby.end[-1].boundingBox, (int)l, (int)t, right, bottom))
      nearby.end--;
    run = &nearby;
  }

  for (int x = xi0; x < xi1; x++) {
    if (tf > 0.0f)
      paint_edge(ct, run, cmd, x, yi0 - 1, EDGE_TOP, tf, src);
    if (bf > 0.0f)
      paint_edge(ct, run, cmd, x, yi1, EDGE_BOTTOM, bf, src);
  }
  for (int y = yi0; y < yi1; y++) {
    if (lf > 0.0f)
      paint_edge(ct, run, cmd, xi0 - 1, y, EDGE_LEFT, lf, src);
    if (rf > 0.0f)
      paint_edge(ct, run, cmd, xi1, y, EDGE_RIGHT, rf, src);
  }

  bool left = covers_center(EDGE_LEFT, lf);
  bool right = covers_center(EDGE_RIGHT, rf);
  if (covers_center(EDGE_TOP, tf)) {
    if (left)
      corner_cell(ct, xi0 - 1, yi0 - 1, src);
    if (right)
      corner_cell(ct, xi1, yi0 - 1, src);
  }
  if (covers_center(EDGE_BOTTOM, bf)) {
    if (left)
      corner_cell(ct, xi0 - 1, yi1, src);
    if (right)
      corner_cell(ct, xi1, yi1, src);
  }

  if (!run)
    return;
  if (lf > 0 && tf > 0)
    fit_cell(ct, run, xi0 - 1, yi0 - 1, 0, 0);
  if (rf > 0 && tf > 0)
    fit_cell(ct, run, xi1, yi0 - 1, 0, 0);
  if (lf > 0 && bf > 0)
    fit_cell(ct, run, xi0 - 1, yi1, 0, 0);
  if (rf > 0 && bf > 0)
    fit_cell(ct, run, xi1, yi1, 0, 0);
}

/* Lines of one text share a TextStyle. Move them as a unit before
 * text_covers and render_text read them, leaving layout and hit tests alone. */
static void place_label(struct Clayterm *ct, const Clay_RenderCommand *box,
                        Clay_RenderCommand *first,
                        const Clay_RenderCommand *limit) {
  Clay_BoundingBox b = box->boundingBox;
  int left = (int)__builtin_ceilf(b.x);
  int right = (int)(b.x + b.width);
  if (left == b.x && right == b.x + b.width)
    return;

  /* Adjacent paint commands need not be parent and child. */
  Clay_LayoutElement *parent = Clay__GetHashMapItem(box->id)->layoutElement;
  if (!parent || parent->isTextElement || parent->children.length != 1)
    return;
  Clay_LayoutElement *child =
      &ct->clay->layoutElements.internalArray[parent->children.elements[0]];
  if (!child->isTextElement || child->textConfig.userData != first->userData)
    return;

  int start = right, end = left;
  Clay_RenderCommand *line = first;
  for (; line < limit && line->commandType == CLAY_RENDER_COMMAND_TYPE_TEXT &&
         line->userData == first->userData;
       line++) {
    int y = cell_edge(line->boundingBox.y);
    if (y < b.y || y + 1 > b.y + b.height)
      return;
    int x = cell_edge(line->boundingBox.x);
    Clay_StringSlice text = line->renderData.text.stringContents;
    int last = x + text_width(text.chars, text.length);
    if (x < start)
      start = x;
    if (last > end)
      end = last;
  }
  if (start < cell_edge(b.x) || end > cell_edge(b.x + b.width))
    return;
  int shift = start < left ? 1 : end > right ? -1 : 0;
  if (!shift || start + shift < left || end + shift > right)
    return;
  for (Clay_RenderCommand *p = first; p < line; p++)
    p->boundingBox.x = cell_edge(p->boundingBox.x) + shift;
}

static bool begin_paint_run(struct Clayterm *ct, PaintRun *run,
                            Clay_RenderCommand *first,
                            const Clay_RenderCommand *limit) {
  run->first = first;
  run->end = first + 1;
  int count = 1;
  for (Clay_RenderCommand *p = first + 1; p < limit; p++) {
    if (p->commandType == CLAY_RENDER_COMMAND_TYPE_TEXT) {
      if (p == run->end)
        place_label(ct, p - 1, p, limit);
      continue;
    }
    if (!plain_box(ct, p))
      break;
    /* A whole-cell box replaces the paper only where it paints. Keep it
     * in the run so collect_fills can discard the covered fills there. */
    run->end = p + 1;
    if (!on_grid(p->boundingBox))
      count++;
  }

  /* Drawing finishes before emission. Reuse the empty output buffer for
   * one cell at a time, with at most one fill per rectangle. */
  Buffer *out = &ct->frames.output;
  int bytes = count * sizeof(Fill);
  if (bytes > out->capacity && !output_grow(out, bytes)) {
    out->overflow = 1;
    return false;
  }
  run->fills = (Fill *)out->data;
  return true;
}

static void render_rect(struct Clayterm *ct, Clay_BoundingBox box, int x0,
                        int y0, int x1, int y1, Clay_RenderCommand *cmd,
                        const PaintRun *run) {
  Clay_RectangleRenderData *r = &cmd->renderData.rectangle;
  const ElementPaint *paint =
      cmd->userData == &ct->plain_paint ? NULL : cmd->userData;
  uint32_t src = rect_paint(r->backgroundColor);
  bool smooth = covers_whole_cell(box) && !(paint && paint->bordered);
  if (src != 0 && smooth) {
    bool alpha_edge = !paint_opaque(src) && plain_rgb_box(ct, cmd);
    render_rect_cov(ct, box, src, run, run || alpha_edge ? cmd : NULL);
  } else {
    paint_cells(ct, x0, y0, x1, y1, src);
  }
  render_thin_lines(ct, x0, x1, y0, y1, paint);
}

/* Return the byte length of the first `cps` code points of `start`,
 * clamped to at most `max_bytes`. Used at decode time to convert the
 * caller's code-point caret offset into a stable byte offset. */
static uint32_t utf8_bytes_for_cps(const char *start, uint32_t cps,
                                   uint32_t max_bytes) {
  uint32_t consumed = 0;
  const char *p = start;
  int rem = (int)max_bytes;
  for (uint32_t k = 0; k < cps && rem > 0; k++) {
    uint32_t cp;
    int n = utf8_decode(&cp, p);
    if (n <= 0) {
      n = 1;
    }
    if (n > rem) {
      n = rem;
    }
    consumed += (uint32_t)n;
    p += n;
    rem -= n;
  }
  return consumed;
}

static void render_text(struct Clayterm *ct, int x0, int y0,
                        Clay_RenderCommand *cmd) {
  CaretState *caret = &ct->frames.current->caret;
  Clay_TextRenderData *t = &cmd->renderData.text;
  /* userData points at this text's TextStyle in FrameContext.text_styles,
   * resolved by the runlist walk. The scratch outlives the render pass within
   * reduce(). Missing userData is a wire-format violation. */
  const TextStyle *text_style = (const TextStyle *)cmd->userData;
  if (text_style == NULL) {
    __builtin_trap();
  }
  uint32_t bg = text_style->bg;
  if (text_style->link)
    ct->frames.current->has_links = true;
  /* reduce() packs the style flags and the color's alpha byte into the
   * alpha channel. */
  uint32_t packed = (uint32_t)t->textColor.a;
  uint32_t style = (packed & 0x7f) << 24;
  uint32_t fg = clay_paint(t->textColor, (packed >> 8) & 0xff, 0);

  const char *slice = t->stringContents.chars;
  int slice_len = t->stringContents.length;

  /* Determine whether this slice belongs to the caret's text node and
   * whether the caret still needs to be placed. If so, resolve the cell
   * as a side effect of the walk instead of doing a separate pass. */
  const char *node_start = caret->text.chars;
  const char *node_end = node_start ? node_start + caret->text.length : NULL;
  int caret_relevant = (node_start != NULL && !caret->placed &&
                        slice >= node_start && slice < node_end);

  /* Pre-check: if the slice's first byte is already past the target,
   * whitespace at the wrap seam was dropped by the layout engine. Snap
   * the caret to this slice's origin. */
  if (caret_relevant) {
    uint32_t slice_start_bytes = (uint32_t)(slice - node_start);
    if (slice_start_bytes > caret->byte_offset) {
      caret->x = x0;
      caret->y = y0;
      caret->placed = 1;
      caret_relevant = 0;
    }
  }

  CellRange range = writable_range(ct, 0, y0, ct->w, y0 + 1);
  if (range.y0 >= range.y1)
    range.x1 = range.x0;
  Cell *cells = ct->frames.current->cells;

  const char *p = slice;
  int rem = slice_len;
  int x = x0;
  int last_x = -1; /* column of the most-recently written base cell */

  while (rem > 0) {
    /* Check at the top of each iteration: if the pointer we are about to
     * consume matches the target byte offset, the caret sits at the
     * current cell — right before this code point. */
    if (caret_relevant && (uint32_t)(p - node_start) == caret->byte_offset) {
      caret->x = x;
      caret->y = y0;
      caret->placed = 1;
      caret_relevant = 0;
    }

    Cell *cell =
        x >= range.x0 && x < range.x1 ? cell_at(ct, cells, x, y0) : NULL;
    uint32_t cp;
    int n = utf8_decode(&cp, p);
    if (n <= 0) {
      n = 1;
      cp = 0xfffd;
    }
    /* grapheme cluster: base codepoint + U+FE0F (variation selector-16)
     * forms a single emoji-presentation glyph of width 2. Place the base
     * codepoint into the cell (never FE0F) and advance x by 2. */
    if (rem - n > 0) {
      uint32_t next;
      int n2 = utf8_decode(&next, p + n);
      if (n2 > 0 && n2 <= rem - n && next == 0xfe0f) {
        draw_glyph(ct, cell, x, y0, cp, 2, fg,
                   fg ? CLAYTERM_COLOR_BG_DEFAULT : bg, style, text_style);
        x += 2;
        p += n + n2;
        rem -= n + n2;
        continue;
      }
    }
    int cw = wcwidth(cp);
    if (cw < 0)
      cw = 1;
    if (cw > 0) {
      last_x = draw_glyph(ct, cell, x, y0, cp, cw, fg, bg, style, text_style)
                   ? x
                   : -1;
      x += cw;
    } else if (last_x >= 0) {
      /* combining mark: attach to the preceding base cell */
      append_combining(ct, last_x, y0, cp);
    }
    p += n;
    rem -= n;
  }

  /* Remember the trailing cell of this slice as the end-of-content
   * fallback. If no later slice claims the target and the caret still
   * hasn't been placed by the end of the render command loop, this cell
   * is where a caret at offset == content-length lands. */
  if (caret_relevant) {
    caret->tail_x = x;
    caret->tail_y = y0;
    caret->tail_valid = 1;
  }
}

static void draw_border_glyph(struct Clayterm *ct, int x, int y, uint32_t ch,
                              uint32_t fg, uint32_t bg) {
  draw_glyph(ct, writable_cell(ct, x, y), x, y, ch, 1, fg, bg, 0, NULL);
}

static void render_border(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                          Clay_RenderCommand *cmd) {
  Clay_BorderRenderData *b = &cmd->renderData.border;
  /* Must match border packing in ops.ts.
   * userData points at the element's ElementPaint, whose border holds fg/bg
   * pairs in top, right, bottom, left order, resolved by the runlist walk.
   * Fallback between shared and side values happens on the TypeScript side.
   * The scratch outlives the render pass within reduce(). Missing userData is
   * a wire-format violation.
   */
  const ElementPaint *paint = (const ElementPaint *)cmd->userData;
  if (paint == NULL) {
    __builtin_trap();
  }
  const uint32_t *s = paint->border;

  uint32_t top_fg = s[0];
  uint32_t top_bg = s[1];
  uint32_t right_fg = s[2];
  uint32_t right_bg = s[3];
  uint32_t bot_fg = s[4];
  uint32_t bot_bg = s[5];
  uint32_t left_fg = s[6];
  uint32_t left_bg = s[7];
  int top = b->width.top > 0;
  int bot = b->width.bottom > 0;
  int left = b->width.left > 0;
  int right = b->width.right > 0;

  /* Opposite sides that share a cell paint one background between them
   * (renderer-spec 7.16): the last side's, or the first's when that is
   * transparent. The side drawn first paints it. */
  if (y1 - y0 == 1 && top && bot) {
    top_bg = bot_bg ? bot_bg : top_bg;
    bot_bg = 0;
  }
  uint32_t top_right_bg = top_bg;
  uint32_t bottom_right_bg = bot_bg;
  if (x1 - x0 == 1 && left && right) {
    left_bg = right_bg ? right_bg : left_bg;
    right_bg = 0;
    top_right_bg = 0;
    bottom_right_bg = 0;
  }

  /* corners — rounded when corner radius > 0. Drawn only when both adjacent
   * sides are enabled; a terminal cell holds a single fg/bg, so top corners
   * take the top side attributes and bottom corners take the bottom side
   * attributes (deterministic approximation of CSS split corners). */
  uint32_t tl = b->cornerRadius.topLeft > 0 ? 0x256d : 0x250c;
  uint32_t tr = b->cornerRadius.topRight > 0 ? 0x256e : 0x2510;
  uint32_t bl = b->cornerRadius.bottomLeft > 0 ? 0x2570 : 0x2514;
  uint32_t br = b->cornerRadius.bottomRight > 0 ? 0x256f : 0x2518;

  if (top && left)
    draw_border_glyph(ct, x0, y0, tl, top_fg, top_bg);
  if (top && right)
    draw_border_glyph(ct, x1 - 1, y0, tr, top_fg, top_right_bg);
  if (bot && left)
    draw_border_glyph(ct, x0, y1 - 1, bl, bot_fg, bot_bg);
  if (bot && right)
    draw_border_glyph(ct, x1 - 1, y1 - 1, br, bot_fg, bottom_right_bg);

  /* horizontal edges */
  if (top)
    for (int x = x0 + left; x < x1 - right; x++)
      draw_border_glyph(ct, x, y0, 0x2500, top_fg, top_bg);
  if (bot)
    for (int x = x0 + left; x < x1 - right; x++)
      draw_border_glyph(ct, x, y1 - 1, 0x2500, bot_fg, bot_bg);

  /* A thin side draws at the outer edge of its cell, unless a top or bottom
   * side's corner glyph has to meet it at the center (renderer-spec 7.15). */
  bool joined = top || bot;
  uint32_t left_ch = paint->thin_left && !joined ? 0x258f : 0x2502;
  uint32_t right_ch = paint->thin_right && !joined ? 0x2595 : 0x2502;

  /* vertical edges — excluding joined corner cells owned by top/bottom */
  if (left)
    for (int y = y0 + top; y < y1 - bot; y++)
      draw_border_glyph(ct, x0, y, left_ch, left_fg, left_bg);
  if (right)
    for (int y = y0 + top; y < y1 - bot; y++)
      draw_border_glyph(ct, x1 - 1, y, right_ch, right_fg, right_bg);

  /* Thin border lines (renderer-spec 7.15) cover the border cells of their
   * rows too. Clay draws borders after children, so put them back in just the
   * side cells this border drew. */
  if (left)
    render_thin_lines(ct, x0, x0 + 1, y0, y1, paint);
  if (right)
    render_thin_lines(ct, x1 - 1, x1, y0, y1, paint);
}

/* ── Command buffer helpers ───────────────────────────────────────── */

static uint32_t rd(uint32_t *buf, uint32_t len, uint32_t *i) {
  (void)len; /* assemble_frame checked every directive's extent. */
  return buf[(*i)++];
}

static float rdf(uint32_t *buf, uint32_t len, uint32_t *i) {
  uint32_t v = rd(buf, len, i);
  float f;
  memcpy(&f, &v, 4);
  return f;
}

/* The Clay color for a resolved paint. Terminal-themed paints become Clay's
 * terminal marker (r < 0); Clay skips a background whose alpha is 0. */
static Clay_Color clay_color(uint32_t paint) {
  if (paint_symbolic(paint))
    return (Clay_Color){
        .r = -1,
        .g = (paint & CLAYTERM_COLOR_PALETTE) ? (float)(paint & 0xff) : -1,
        .b = 0,
        .a = 255,
    };
  return (Clay_Color){
      .r = (float)((paint >> 16) & 0xff),
      .g = (float)((paint >> 8) & 0xff),
      .b = (float)(paint & 0xff),
      .a = (float)((paint >> 24) & 0xff),
  };
}

/* ── Color resolution (renderer-spec 8.5) ─────────────────────────── */

#define ROOT_COLOR CLAYTERM_COLOR_FG_DEFAULT

/* A packed color word as written, with currentcolor replaced by `current`,
 * the directive's own color. */
static uint32_t wire_color(uint32_t word, uint32_t current) {
  return word == CLAYTERM_COLOR_CURRENT ? current : word;
}

/* Resolve a color word to a paint for a foreground (bg == 0) or background
 * (bg != 0) field. Palette entries and same-field default keywords stay
 * terminal-themed; a cross-field default keyword takes the probed theme color,
 * or the field's own default until the theme reports it. sRGB and transparent
 * words pass through. */
static uint32_t resolve_field(struct Clayterm *ct, uint32_t word, int bg) {
  if (!paint_symbolic(word) || (word & CLAYTERM_COLOR_PALETTE))
    return word;
  int names_bg = (word & CLAYTERM_COLOR_BG_DEFAULT) != 0;
  if (names_bg == (bg != 0))
    return word;
  uint32_t probed = names_bg ? ct->theme_bg : ct->theme_fg;
  if (probed & CLAYTERM_THEME_KNOWN)
    return 0xff000000u | (probed & COLOR_MASK);
  return bg ? CLAYTERM_COLOR_BG_DEFAULT : CLAYTERM_COLOR_FG_DEFAULT;
}

/* Resolve an underline's color word (renderer-spec 7.14). currentcolor, the
 * omitted color, resolves to the terminal's own underline color, which follows
 * the foreground. Both default keywords take the probed theme color, or that
 * default until the theme reports it. A transparent color is no underline. */
static Underline resolve_underline(struct Clayterm *ct, uint32_t word,
                                   uint32_t style) {
  if (word == 0)
    return (Underline){0};
  uint32_t paint = word;
  if (paint_symbolic(word) && !(word & CLAYTERM_COLOR_PALETTE)) {
    uint32_t probed = 0;
    if (word & CLAYTERM_COLOR_BG_DEFAULT)
      probed = ct->theme_bg;
    else if (word & CLAYTERM_COLOR_FG_DEFAULT)
      probed = ct->theme_fg;
    paint = (probed & CLAYTERM_THEME_KNOWN)
                ? 0xff000000u | (probed & COLOR_MASK)
                : CLAYTERM_COLOR_FG_DEFAULT;
  }
  return (Underline){.style = style, .paint = paint};
}

static Clay_SizingAxis decode_axis(uint32_t *buf, uint32_t len, uint32_t *i) {
  uint32_t type = rd(buf, len, i);
  float a = rdf(buf, len, i);
  float b = rdf(buf, len, i);
  Clay_SizingAxis axis = {0};
  switch (type) {
  case 0: /* FIT */
    axis.type = CLAY__SIZING_TYPE_FIT;
    axis.size.minMax.min = a;
    axis.size.minMax.max = b;
    break;
  case 1: /* GROW */
    axis.type = CLAY__SIZING_TYPE_GROW;
    axis.size.minMax.min = a;
    axis.size.minMax.max = b;
    break;
  case 2: /* PERCENT */
    axis.type = CLAY__SIZING_TYPE_PERCENT;
    axis.size.percent = a;
    break;
  case 3: /* FIXED */
    axis.type = CLAY__SIZING_TYPE_FIXED;
    axis.size.minMax.min = a;
    axis.size.minMax.max = a;
    break;
  }
  return axis;
}

/* ── Public API ───────────────────────────────────────────────────── */

static int align64(int n) { return (n + 63) & ~63; }

static uint32_t persistent_size(uint32_t runlist_capacity) {
  return align8(sizeof(struct Clayterm)) +
         2u * frame_storage_size(runlist_capacity);
}

/* Clay's element capacity drives nearly all of Clay_MinMemorySize, so scale it
 * with the grid instead of shipping Clay's fixed 8192-element default. 2x cells
 * bounds sane trees (leaves >= 1 cell, branching >= 2); the ceiling preserves
 * today's capacity for large grids, the floor keeps headroom on tiny ones.
 * Must run before Clay_MinMemorySize in both clayterm_size and
 * clayterm_resize so the queried size matches the arena setup. */
static void set_clay_capacity(int w, int h) {
  _Static_assert(FRAME_ELEMENT_CAPACITY <= UINT16_MAX,
                 "Clay root command counts must fit in uint16_t");
  int64_t elems = (int64_t)w * h * 2;
  if (elems < 2048)
    elems = 2048;
  if (elems > FRAME_ELEMENT_CAPACITY)
    elems = FRAME_ELEMENT_CAPACITY;
  Clay_SetMaxElementCount((int)elems);
  Clay_SetMaxMeasureTextCacheWordCount((int)elems * 2);
}

/* The arena holds, in order: the instance and both frames' persistent storage,
 * two cell grids, the output budget, graphics paint coverage, the opacity
 * group pool, and Clay's arena. clayterm_resize() lays it out the same way. */
int clayterm_size(int w, int h, int runlist_capacity) {
  if (w <= 0 || h <= 0 || runlist_capacity < 0 ||
      runlist_capacity > INT32_MAX / 4)
    return 0;
  int64_t cell_count = (int64_t)w * h;
  /* Two cell grids, the opacity pool's two more, and the output budget. */
  if (cell_count > INT32_MAX / (4 * sizeof(Cell) + OUT_BYTES_PER_CELL))
    return 0;
  /* Sizing must not reconfigure a live arena: the host can still fail to
   * grow memory after this query. Clay only needs the two capacity fields. */
  Clay_Context sizing = {0};
  Clay_Context *previous = Clay_GetCurrentContext();
  Clay_SetCurrentContext(&sizing);
  set_clay_capacity(w, h);
  int clay_bytes = align64((int)Clay_MinMemorySize());
  Clay_SetCurrentContext(previous);
  int64_t size =
      persistent_size((uint32_t)runlist_capacity) +
      2 * ((cell_count * sizeof(Cell) + 7) & ~7LL) +
      ((cell_count * OUT_BYTES_PER_CELL + OUT_FRAME_OVERHEAD + 7) & ~7LL) +
      graphics_paint_size(w, h) + opacity_size(w, h) + clay_bytes;
  return size <= INT32_MAX ? (int)size : 0;
}

static void clay_error(Clay_ErrorData err) {
  struct Clayterm *ct = (struct Clayterm *)err.userData;
  if (ct->frames.current->error_count < FRAME_MAX_RENDER_ERRORS) {
    ct->frames.current->errors[ct->frames.current->error_count++] = err;
  }
}

/* Surface a CLIP_DEPTH_EXCEEDED error once per frame. The message is a static
 * literal, so its pointer lives in WASM linear memory and is readable by the
 * host via error_message_ptr/length. */
static void report_clip_depth_exceeded(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->clip_depth_exceeded)
    return;
  frame->clip_depth_exceeded = true;
  if (frame->error_count >= FRAME_MAX_RENDER_ERRORS)
    return;
  static const char msg[] =
      "clip nesting exceeds tracked depth limit of " CLAYTERM_STR(
          FRAME_CLIP_STACK_MAX) "; over-deep clips coalesced into the deepest "
                                "tracked region";
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)CLAYTERM_ERR_CLIP_DEPTH_EXCEEDED,
      .errorText = {.isStaticallyAllocated = true,
                    .length = (int32_t)(sizeof(msg) - 1),
                    .chars = msg},
      .userData = ct,
  };
}

/* Surface an INVALID_HREF error once per frame (renderer-spec 7.13). */
static void report_invalid_href(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->href_invalid)
    return;
  frame->href_invalid = true;
  if (frame->error_count >= FRAME_MAX_RENDER_ERRORS)
    return;
  static const char msg[] = "text href has a character outside U+0020-U+007E; "
                            "the text is rendered without a link";
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)CLAYTERM_ERR_INVALID_HREF,
      .errorText = {.isStaticallyAllocated = true,
                    .length = (int32_t)(sizeof(msg) - 1),
                    .chars = msg},
      .userData = ct,
  };
}

/* Surface a TITLE_TOO_LONG error (renderer-spec 7.12). */
static void report_title_too_long(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->error_count >= FRAME_MAX_ERRORS)
    return;
  static const char msg[] = "window title exceeds cap of " CLAYTERM_STR(
      FRAME_TITLE_MAX) " bytes; truncated at the last whole code point";
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)CLAYTERM_ERR_TITLE_TOO_LONG,
      .errorText = {.isStaticallyAllocated = true,
                    .length = (int32_t)(sizeof(msg) - 1),
                    .chars = msg},
      .userData = ct,
  };
}

int error_count(struct Clayterm *ct) {
  return ct->frames.previous->error_count;
}

int error_type(struct Clayterm *ct, int index) {
  if (index < 0 || index >= ct->frames.previous->error_count)
    return -1;
  return (int)ct->frames.previous->errors[index].errorType;
}

int error_message_length(struct Clayterm *ct, int index) {
  if (index < 0 || index >= ct->frames.previous->error_count)
    return 0;
  return ct->frames.previous->errors[index].errorText.length;
}

int error_message_ptr(struct Clayterm *ct, int index) {
  if (index < 0 || index >= ct->frames.previous->error_count)
    return 0;
  return (int)ct->frames.previous->errors[index].errorText.chars;
}

struct Clayterm *clayterm_init(void *mem, int w, int h, int runlist_capacity) {
  struct Clayterm *ct = (struct Clayterm *)mem;
  *ct = (struct Clayterm){0};
  ct->runlist_capacity = (uint32_t)runlist_capacity;
  ct->colors = 256; /* §7.1 baseline until the host pushes evidence */
  graphics_init(&ct->graphics);
  char *base = (char *)ct + align8(sizeof(struct Clayterm));
  frame_context_init(&ct->frames, base, ct->runlist_capacity);
  clayterm_resize(ct, w, h);
  return ct;
}

/* Rebuild viewport storage without resetting instance state such as
 * capabilities, retained directives, and emitted terminal state. */
void clayterm_resize(struct Clayterm *ct, int w, int h) {
  if (ct->clay)
    Clay_SetCurrentContext(ct->clay);
  set_clay_capacity(w, h);
  int cell_count = w * h;
  uint32_t cell_bytes = align8((uint32_t)cell_count * sizeof(Cell));
  uint32_t out_bytes =
      align8((uint32_t)cell_count * OUT_BYTES_PER_CELL + OUT_FRAME_OVERHEAD);
  char *base = (char *)ct + persistent_size(ct->runlist_capacity);

  ct->w = w;
  ct->h = h;
  ct->frames.frames[0].cells = (Cell *)base;
  ct->frames.frames[1].cells = (Cell *)(base + cell_bytes);
  ct->frames.output_fixed = base + cell_bytes * 2;
  ct->frames.output_fixed_capacity =
      cell_count * OUT_BYTES_PER_CELL + OUT_FRAME_OVERHEAD;
  ct->frames.output = (Buffer){.data = ct->frames.output_fixed,
                               .capacity = ct->frames.output_fixed_capacity,
                               .grow = output_grow,
                               .owner = ct};

  /* Discard results from the old layout. Traversal scratch is reset by
   * reduce() before use. */
  for (int i = 0; i < 2; i++) {
    Frame *frame = &ct->frames.frames[i];
    frame->layout_valid = 0;
    frame->pointer_count = 0;
    frame->error_count = 0;
    frame->animating_count = 0;
    frame_reset_caret(frame);
  }

  char *paint = base + cell_bytes * 2 + out_bytes;
  graphics_resize(&ct->graphics, w, h, paint);

  char *groups = paint + graphics_paint_size(w, h);
  opacity_resize(ct, groups);

  char *clay_mem = groups + opacity_size(w, h);
  int clay_bytes = align64((int)Clay_MinMemorySize());
  Clay_Arena arena =
      Clay_CreateArenaWithCapacityAndMemory(clay_bytes, clay_mem);
  /* Clay reads its previous context during initialization. Fill cells only
   * afterward: the resized cell buffers may overlap that old context. */
  ct->clay = Clay_Initialize(arena, (Clay_Dimensions){(float)w, (float)h},
                             (Clay_ErrorHandler){clay_error, ct});

  // initialize back buffer with spaces and default fg/bg
  cells_fill(ct->frames.current->cells, w, h, ' ', ATTR_DEFAULT, ATTR_DEFAULT);

  // initialize front buffer with zeros. Every cell will be
  // redrawn on the first render.
  cells_fill(ct->frames.previous->cells, w, h, 0, 0, 0);
}

void set_capabilities(struct Clayterm *ct, uint32_t caps, uint32_t colors) {
  ct->caps = caps;
  ct->colors = colors;
  ct->graphics.supported = (caps & RENDER_CAP_KITTY_GRAPHICS) != 0;
}

void set_cell_size(struct Clayterm *ct, int w, int h) {
  graphics_set_cell_size(&ct->graphics, w, h);
}

void set_asset_limit(struct Clayterm *ct, uint32_t bytes) {
  ct->graphics.asset_limit = bytes;
}

int set_assets_base(struct Clayterm *ct, uint32_t base) {
  return assets_rebase(&ct->graphics, align8(base));
}

int add_asset(struct Clayterm *ct, uint32_t id, double width, double height,
              uint32_t encoding, uint32_t length) {
  return asset_add(&ct->graphics, id, width, height, encoding, length);
}

int asset_ptr(struct Clayterm *ct, uint32_t id) {
  return (int)asset_data(&ct->graphics, id);
}

void remove_asset(struct Clayterm *ct, uint32_t id) {
  asset_remove(&ct->graphics, id);
}

void set_theme(struct Clayterm *ct, uint32_t fg, uint32_t bg) {
  ct->theme_fg = fg;
  ct->theme_bg = bg;
}

void set_palette_color(struct Clayterm *ct, uint32_t index, uint32_t color) {
  if (index < 16)
    ct->theme_palette[index] = color;
}

/* Assemble the current runlist in one walk of the transfer buffer. Fresh
 * directives stay in contiguous spans; each replay flushes the preceding span
 * and copies its element from the previous frame. Only the reusable runlist is
 * written until validation succeeds, preserving the completed frame on error.
 */
static int prepare_current_frame(struct Clayterm *ct, const uint32_t *buf,
                                 int len) {
  if (len < 0)
    return CLAYTERM_REDUCE_INVALID;
  uint32_t capacity = ct->runlist_capacity / 4;
  uint32_t end = (uint32_t)len;
  if (end > capacity)
    return CLAYTERM_REDUCE_CAPACITY;

  Frame *frame = ct->frames.current;
  const Frame *previous = ct->frames.previous;
  uint32_t i = 0;
  uint32_t fresh = 0;
  uint32_t written = 0;
  while (i < end) {
    uint32_t start = i;
    uint32_t op = buf[i++];
    switch (op) {
    case CLAYTERM_OP_OPEN_ELEMENT: {
      if (i == end)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t bytes = buf[i++];
      uint32_t words = bytes / 4 + (bytes % 4 != 0);
      if (words >= end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += words;
      uint32_t mask = buf[i++];
      if (mask & ~CLAYTERM_PROP_MASK)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t props = ((mask & CLAYTERM_PROP_COLOR) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_LAYOUT) ? 9 : 0) +
                       ((mask & CLAYTERM_PROP_BG_COLOR) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_CORNER_RADIUS) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_BORDER) ? 9 : 0);
      /* A clip word with an offset is followed by the offset's two words. */
      if (mask & CLAYTERM_PROP_CLIP) {
        if (props >= end - i)
          return CLAYTERM_REDUCE_INVALID;
        props += (buf[i + props] & CLAYTERM_CLIP_OFFSET) ? 3 : 1;
      }
      props += ((mask & CLAYTERM_PROP_FLOATING) ? 7 : 0) +
               ((mask & CLAYTERM_PROP_TRANSITION) ? 2 : 0) +
               ((mask & CLAYTERM_PROP_CURSOR) ? 1 : 0) +
               ((mask & CLAYTERM_PROP_THIN_BOTTOM) ? 2 : 0) +
               ((mask & CLAYTERM_PROP_THIN_TOP) ? 1 : 0) +
               ((mask & CLAYTERM_PROP_OPACITY) ? 1 : 0);
      if (props > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += props;
      break;
    }
    case CLAYTERM_OP_TEXT:
    case CLAYTERM_OP_LINKED_TEXT: {
      /* color, bg, cfg, caret, underline style and color, then the string
       * length */
      if (end - i < 7)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t bytes = buf[i + 6];
      i += 7;
      uint32_t words = bytes / 4 + (bytes % 4 != 0);
      if (words > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += words;
      if (op == CLAYTERM_OP_TEXT)
        break;
      if (i == end)
        return CLAYTERM_REDUCE_INVALID;
      bytes = buf[i++];
      words = bytes / 4 + (bytes % 4 != 0);
      if (words > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += words;
      break;
    }
    case CLAYTERM_OP_CLOSE_ELEMENT:
      break;
    case CLAYTERM_OP_GRAPHIC:
      if (end - i < CLAYTERM_GRAPHIC_WORDS)
        return CLAYTERM_REDUCE_INVALID;
      i += CLAYTERM_GRAPHIC_WORDS;
      break;
    case CLAYTERM_OP_REPLAY: {
      if (end - i < 2)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t offset = buf[i++];
      uint32_t length = buf[i++];
      if (((offset | length) & 3u) != 0)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t replay_start = offset / 4;
      uint32_t replay_words = length / 4;
      if (replay_start > previous->runlist_length ||
          replay_words > previous->runlist_length - replay_start)
        return CLAYTERM_REDUCE_INVALID;

      uint32_t fresh_words = start - fresh;
      if (fresh_words > capacity - written ||
          replay_words > capacity - written - fresh_words)
        return CLAYTERM_REDUCE_CAPACITY;
      memcpy(frame->runlist + written, buf + fresh, (size_t)fresh_words * 4);
      written += fresh_words;
      memcpy(frame->runlist + written, previous->runlist + replay_start,
             (size_t)replay_words * 4);
      written += replay_words;
      fresh = i;
      break;
    }
    default:
      return CLAYTERM_REDUCE_INVALID;
    }
  }
  uint32_t fresh_words = end - fresh;
  if (fresh_words > capacity - written)
    return CLAYTERM_REDUCE_CAPACITY;
  memcpy(frame->runlist + written, buf + fresh, (size_t)fresh_words * 4);

  /* Assembly succeeded. Reset metadata and shared output without clearing the
   * runlist bytes just written, then publish its complete length. */
  frame_render_init(frame, previous);
  frame->runlist_length = written + fresh_words;
  return CLAYTERM_REDUCE_OK;
}

/* A declared clip offset rounded down to a whole cell (renderer-spec 7.5.1),
 * within a range that leaves room to add cell coordinates. */
static int32_t whole_cells(float v) {
  const float limit = 1 << 24;
  if (!(v > -limit))
    return v != v ? 0 : -(1 << 24);
  if (v > limit)
    return 1 << 24;
  return (int32_t)__builtin_floorf(v);
}

static void report_element_capacity_exceeded(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->metadata_exceeded)
    return;
  frame->metadata_exceeded = true;
  clay_error((Clay_ErrorData){
      .errorType = CLAY_ERROR_TYPE_ELEMENTS_CAPACITY_EXCEEDED,
      .errorText = CLAY_STRING("Frame element capacity exceeded."),
      .userData = ct,
  });
}

static void record_open(struct Clayterm *ct, Clay_ElementId id,
                        uint32_t offset) {
  Frame *frame = ct->frames.current;
  if (frame->open_depth == FRAME_ELEMENT_CAPACITY) {
    frame->open_overflow++;
    report_element_capacity_exceeded(ct);
    return;
  }

  int index = -1;
  /* Clay keeps the first declaration of a duplicate ID. Its error callback
   * reports the duplicate; give every open its own stack slot so a duplicate
   * close cannot change the first declaration's range. */
  if (id.stringId.length && frame_element_index(frame, id.id) < 0) {
    if (frame->element_count < FRAME_ELEMENT_CAPACITY) {
      index = (int)frame->element_count++;
      uint32_t bucket = id.id % FRAME_ELEMENT_CAPACITY;
      frame->elements[index] = (ElementInfo){
          .id = id,
          .offset = offset,
          .next = frame->element_buckets[bucket],
      };
      frame->element_buckets[bucket] = (uint32_t)index + 1;
    } else {
      report_element_capacity_exceeded(ct);
    }
  }
  frame->context->open_elements[frame->open_depth++] = index;
}

static void record_close(struct Clayterm *ct, uint32_t end) {
  Frame *frame = ct->frames.current;
  if (frame->open_overflow) {
    frame->open_overflow--;
    return;
  }
  if (frame->open_depth == 0)
    return;
  int index = frame->context->open_elements[--frame->open_depth];
  if (index >= 0) {
    ElementInfo *info = &frame->elements[index];
    info->length = end - info->offset;
  }
}

/* Graphics are no Clay elements, which would take part in layout. Each one
 * waits on its containing element, in a list through the runlist that refers to
 * its last entry, until the next child is declared. Clay then emits the list as
 * one command before that child, or after the element's last child. */
static void record_graphic(uint32_t *runlist, uint32_t graphic) {
  Clay_LayoutElement *parent = Clay__GetOpenLayoutElement();
  uint32_t last = (uint32_t)(uintptr_t)parent->paintAfter;
  uint32_t *next = &runlist[graphic + CLAYTERM_GRAPHIC_NEXT];
  *next = graphic;
  if (last) {
    *next = runlist[last + CLAYTERM_GRAPHIC_NEXT];
    runlist[last + CLAYTERM_GRAPHIC_NEXT] = graphic;
  }
  runlist[graphic + CLAYTERM_GRAPHIC_PARENT] = parent->id;
  parent->paintAfter = (void *)(uintptr_t)graphic;
}

static void paint_before(Clay_LayoutElement *child,
                         Clay_LayoutElement *parent) {
  child->paintBefore = parent->paintAfter;
  parent->paintAfter = NULL;
}

static Clay_RenderCommandArray execute_current_runlist(struct Clayterm *ct,
                                                       float deltaTime) {
  CaretState *caret = &ct->frames.current->caret;
  uint32_t *buf = ct->frames.current->runlist;
  uint32_t len = ct->frames.current->runlist_length;
  uint32_t i = 0;
  Clay_SetCurrentContext(ct->clay);

  /* Foreground inheritance follows directive nesting in this runlist, so
   * replayed elements inherit from where they appear (renderer-spec 8.5).
   * Nesting beyond the stack inherits from the deepest tracked color; Clay's
   * element limit is no higher and reports that overflow. */
  FrameContext *context = ct->frames.current->context;
  uint32_t *colors = context->open_colors;
  uint8_t *opacities = context->open_opacity;
  uint32_t color_depth = 0;
  uint32_t color_overflow = 0;
  uint32_t paint_count = 0;
  uint32_t text_count = 0;
  /* Open scrolled clips, innermost last, as indices into frame->scrolls. */
  Frame *frame = ct->frames.current;
  int32_t scroll_stack[FRAME_SCROLL_DEPTH_MAX];
  uint32_t scroll_depth = 0;

  Clay_BeginLayout();
  ct->clay->paintScale = (Clay_Vector2){0};

  while (i < len) {
    uint32_t offset = i * 4;
    uint32_t op = rd(buf, len, &i);

    switch (op) {
    case CLAYTERM_OP_OPEN_ELEMENT: {
      /* read id string */
      uint32_t id_len = rd(buf, len, &i);
      uint32_t id_words = (id_len + 3) / 4;
      char *id_chars = (char *)&buf[i];
      i += id_words;

      Clay_LayoutElement *container = Clay__GetOpenLayoutElement();
      Clay_ElementId eid = {0};
      int open_depth = ct->clay->openLayoutElementStack.length;
      if (id_len > 0) {
        Clay_String str = {.length = (int32_t)id_len, .chars = id_chars};
        eid = Clay__HashString(str, 0);
        Clay__OpenElementWithId(eid);
      } else {
        Clay__OpenElement();
      }
      int opened = ct->clay->openLayoutElementStack.length > open_depth;
      record_open(ct, opened ? eid : (Clay_ElementId){0}, offset);

      /* read property mask */
      uint32_t mask = rd(buf, len, &i);
      Clay_ElementDeclaration decl = {0};

      uint32_t parent = color_depth ? colors[color_depth - 1] : ROOT_COLOR;
      uint32_t enclosing = color_depth ? opacities[color_depth - 1] : 255;
      uint32_t own = parent;
      if (mask & CLAYTERM_PROP_COLOR)
        own = wire_color(rd(buf, len, &i), parent);
      uint8_t *opacity_slot = NULL;
      if (color_depth < FRAME_ELEMENT_CAPACITY) {
        opacity_slot = &opacities[color_depth];
        *opacity_slot = (uint8_t)enclosing;
        colors[color_depth++] = own;
      } else {
        color_overflow++;
      }

      if (mask & CLAYTERM_PROP_LAYOUT) {
        decl.layout.sizing.width = decode_axis(buf, len, &i);
        decl.layout.sizing.height = decode_axis(buf, len, &i);

        uint32_t pad = rd(buf, len, &i);
        decl.layout.padding.left = pad & 0xff;
        decl.layout.padding.right = (pad >> 8) & 0xff;
        decl.layout.padding.top = (pad >> 16) & 0xff;
        decl.layout.padding.bottom = (pad >> 24) & 0xff;

        uint32_t gd = rd(buf, len, &i);
        decl.layout.childGap = gd & 0xffff;
        decl.layout.layoutDirection = (gd >> 16) & 0xff;

        uint32_t al = rd(buf, len, &i);
        decl.layout.childAlignment.x = al & 0xff;
        decl.layout.childAlignment.y = (al >> 8) & 0xff;
      }

      if (mask & CLAYTERM_PROP_BG_COLOR) {
        uint32_t word = rd(buf, len, &i);
        decl.backgroundColor =
            clay_color(resolve_field(ct, wire_color(word, own), 1));
      }

      if (mask & CLAYTERM_PROP_CORNER_RADIUS) {
        uint32_t cr = rd(buf, len, &i);
        decl.cornerRadius.topLeft = (float)(cr & 0xff);
        decl.cornerRadius.topRight = (float)((cr >> 8) & 0xff);
        decl.cornerRadius.bottomLeft = (float)((cr >> 16) & 0xff);
        decl.cornerRadius.bottomRight = (float)((cr >> 24) & 0xff);
      }

      if (mask & CLAYTERM_PROP_BORDER) {
        uint32_t bw = rd(buf, len, &i);
        decl.border.width.left = bw & 0xff;
        decl.border.width.right = (bw >> 8) & 0xff;
        decl.border.width.top = (bw >> 16) & 0xff;
        decl.border.width.bottom = (bw >> 24) & 0xff;

        /* Border sides reserve layout space additively: effective padding
         * is userPadding + borderWidth per side (renderer-spec 12.2). */
        decl.layout.padding.left += decl.border.width.left;
        decl.layout.padding.right += decl.border.width.right;
        decl.layout.padding.top += decl.border.width.top;
        decl.layout.padding.bottom += decl.border.width.bottom;

        /* Per-side fg/bg attribute words (top, right, bottom, left),
         * resolved into context scratch and routed to render_border via
         * userData. The runlist keeps them unresolved for replay. */
        if (paint_count < FRAME_ELEMENT_CAPACITY) {
          ElementPaint *paint = &context->element_paints[paint_count++];
          for (int k = 0; k < 8; k++)
            paint->border[k] =
                resolve_field(ct, wire_color(rd(buf, len, &i), own), k & 1);
          paint->thin_left = (mask & CLAYTERM_PROP_THIN_LEFT) != 0;
          paint->thin_right = (mask & CLAYTERM_PROP_THIN_RIGHT) != 0;
          paint->underline = (Underline){0};
          paint->overline_fg = 0;
          paint->bordered = bw != 0;
          decl.userData = paint;
        } else {
          i += 8;
          decl.border.width = (Clay_BorderWidth){0};
          report_element_capacity_exceeded(ct);
        }
      }

      bool scrolled = false;
      float scroll_x = 0, scroll_y = 0;
      if (mask & CLAYTERM_PROP_CLIP) {
        uint32_t cl = rd(buf, len, &i);
        decl.clip.horizontal = cl & 0xff;
        decl.clip.vertical = (cl >> 8) & 0xff;
        if (cl & CLAYTERM_CLIP_OFFSET) {
          scrolled = true;
          scroll_x = rdf(buf, len, &i);
          scroll_y = rdf(buf, len, &i);
        }
      }

      if (mask & CLAYTERM_PROP_FLOATING) {
        decl.floating.offset.x = rdf(buf, len, &i);
        decl.floating.offset.y = rdf(buf, len, &i);
        decl.floating.expand.width = rdf(buf, len, &i);
        decl.floating.expand.height = rdf(buf, len, &i);
        decl.floating.parentId = rd(buf, len, &i);

        uint32_t fc = rd(buf, len, &i);
        decl.floating.attachTo = fc & 0xff;
        decl.floating.attachPoints.element = (fc >> 8) & 0xff;
        decl.floating.attachPoints.parent = (fc >> 16) & 0xff;
        decl.floating.pointerCaptureMode = (fc >> 24) & 0xff;

        uint32_t fd = rd(buf, len, &i);
        decl.floating.clipTo = fd & 0xff;
        decl.floating.zIndex = (int16_t)(fd >> 8);
      }

      if (mask & CLAYTERM_PROP_TRANSITION) {
        float duration = rdf(buf, len, &i);
        uint32_t props_and_flags = rd(buf, len, &i);
        uint16_t props = props_and_flags & 0xFFFF;
        uint8_t easing = (props_and_flags >> 16) & 0xFF;
        uint8_t interactive = (props_and_flags >> 24) & 0xFF;

        decl.transition.handler = ct_handler_for(easing);
        decl.transition.duration = duration;
        decl.transition.properties = (Clay_TransitionProperty)props;
        decl.transition.interactionHandling =
            interactive
                ? CLAY_TRANSITION_ALLOW_INTERACTIONS_WHILE_TRANSITIONING_POSITION
                : CLAY_TRANSITION_DISABLE_INTERACTIONS_WHILE_TRANSITIONING_POSITION;

        /* An element without a border has currentcolor ones (transitions-spec
         * 7.3). */
        const ElementPaint *paint = decl.userData;
        BorderColors sides;
        for (int k = 0; k < 4; k++)
          sides.fg[k] =
              paint ? paint->border[2 * k] : resolve_field(ct, own, 0);
        decl.border.color = sides.color;
      }

      uint32_t cursor = POINTER_SHAPE_COUNT;
      if (mask & CLAYTERM_PROP_CURSOR)
        cursor = rd(buf, len, &i);

      /* Thin top and bottom border lines (renderer-spec 7.15) ride the
       * element's paint slot, shared with its border. They resolve like border
       * colors, so currentcolor is the element's own foreground. The custom
       * config only makes Clay emit a command for an element that has no
       * background to carry them. */
      Underline thin_ul = {0};
      if (mask & CLAYTERM_PROP_THIN_BOTTOM) {
        uint32_t ul_style = rd(buf, len, &i);
        uint32_t ul_color = rd(buf, len, &i);
        if (ul_style > UL_DASHED)
          ul_style = 0;
        uint32_t line = resolve_field(ct, wire_color(ul_color, own), 0);
        if (line != 0)
          thin_ul = (Underline){.style = ul_style, .paint = line};
      }
      uint32_t overline_fg = 0;
      if (mask & CLAYTERM_PROP_THIN_TOP)
        overline_fg = resolve_field(ct, wire_color(rd(buf, len, &i), own), 0);

      /* Group opacity (renderer-spec 7.17) rides Clay's overlay brackets:
       * the red channel carries the group's alpha, and full alpha makes Clay
       * bracket the element even at opacity 0. A floating element leaves the
       * groups around it, so it carries their opacity into its own. */
      uint32_t alpha = 255;
      if (mask & CLAYTERM_PROP_OPACITY)
        alpha = rd(buf, len, &i) & 0xff;
      if (opacity_slot)
        *opacity_slot = (uint8_t)((enclosing * alpha + 127) / 255);
      if (decl.floating.attachTo != CLAY_ATTACH_TO_NONE)
        alpha = (enclosing * alpha + 127) / 255;
      if (alpha < 255)
        decl.overlayColor = (Clay_Color){(float)alpha, 0, 0, 255};
      if (thin_ul.style || overline_fg) {
        ElementPaint *paint = decl.userData;
        if (paint == NULL && paint_count < FRAME_ELEMENT_CAPACITY) {
          paint = &context->element_paints[paint_count++];
          for (int k = 0; k < 8; k++)
            paint->border[k] = 0;
          decl.userData = paint;
        }
        if (paint != NULL) {
          paint->underline = thin_ul;
          paint->overline_fg = overline_fg;
          paint->bordered = true;
          decl.custom.customData = paint;
        } else {
          report_element_capacity_exceeded(ct);
        }
      }

      if (!opened)
        break;
      /* Clay resolves geometry later. Borders and thin lines already use
       * userData for their own paint. */
      if (id_len && (mask & CLAYTERM_PROP_BG_COLOR) && !decl.userData &&
          !(mask & (CLAYTERM_PROP_CLIP | CLAYTERM_PROP_CORNER_RADIUS)))
        decl.userData = &ct->plain_paint;
      Clay__ConfigureOpenElement(decl);
      if (decl.floating.attachTo == CLAY_ATTACH_TO_NONE)
        paint_before(Clay__GetOpenLayoutElement(), container);

      /* A scrolled clip lays out unscrolled. resolve_scrolled_clips() moves
       * its content once the frame's caret and overflow are known. */
      if (scrolled) {
        if (frame->scroll_count == FRAME_SCROLL_CAPACITY ||
            scroll_depth == FRAME_SCROLL_DEPTH_MAX) {
          report_element_capacity_exceeded(ct);
        } else {
          Clay_LayoutElement *el = Clay__GetOpenLayoutElement();
          uint32_t index = frame->scroll_count++;
          frame->scrolls[index] = (ScrolledClip){
              .id = el->id,
              .element = (int32_t)(el - ct->clay->layoutElements.internalArray),
              .horizontal = decl.clip.horizontal,
              .vertical = decl.clip.vertical,
              .declared_x = whole_cells(scroll_x),
              .declared_y = whole_cells(scroll_y),
              .inset = decl.layout.padding,
              .parent = scroll_depth ? scroll_stack[scroll_depth - 1] : -1,
              .depth = ct->clay->openLayoutElementStack.length,
          };
          scroll_stack[scroll_depth++] = (int32_t)index;
          int named =
              eid.stringId.length ? frame_element_index(frame, eid.id) : -1;
          if (named >= 0 && frame->elements[named].offset == offset)
            frame->elements[named].scroll = index + 1;
        }
      }

      if (cursor < POINTER_SHAPE_COUNT && (ct->caps & RENDER_CAP_POINTER_SHAPE))
        Clay_OnHover(cursor_hover, (void *)(uintptr_t)cursor);
      break;
    }

    case CLAYTERM_OP_TEXT:
    case CLAYTERM_OP_LINKED_TEXT: {
      uint32_t col = rd(buf, len, &i);
      uint32_t bg = rd(buf, len, &i);
      uint32_t cfg = rd(buf, len, &i);
      uint32_t caret_offset = rd(buf, len, &i);
      uint32_t ul_word = rd(buf, len, &i);
      uint32_t ul_color = rd(buf, len, &i);
      uint32_t str_len = rd(buf, len, &i);
      uint32_t str_words = (str_len + 3) / 4;
      char *str_chars = (char *)&buf[i];
      i += str_words;
      Clay_String text = {.isStaticallyAllocated = false,
                          .length = (int32_t)str_len,
                          .chars = str_chars};

      /* The href stays in the runlist; cells refer to it by the index of
       * its length word (see Cell.link). Only a non-empty target of
       * printable ASCII links: anything else could end the OSC 8 string
       * early, and the target is never altered (renderer-spec 7.13). */
      uint32_t link = i;
      uint32_t href_len = op == CLAYTERM_OP_LINKED_TEXT ? rd(buf, len, &i) : 0;
      const unsigned char *href = (const unsigned char *)&buf[i];
      i += (href_len + 3) / 4;
      if (href_len == 0)
        link = 0;
      for (uint32_t k = 0; k < href_len; k++) {
        if (href[k] < 0x20 || href[k] > 0x7e) {
          link = 0;
          report_invalid_href(ct);
          break;
        }
      }

      /* Clay rejects elements past its limit, which is no higher than the
       * style scratch, so a text without a slot would not be laid out. */
      if (text_count == FRAME_ELEMENT_CAPACITY) {
        report_element_capacity_exceeded(ct);
        break;
      }

      /* A caret on empty content is a rendering commitment the layout
       * engine cannot satisfy on its own — zero cells give render_text
       * nothing to attach the cursor to. Substitute a single space so
       * the caret lands at the text element's origin, per the spec's
       * "as if the content were a single space" outcome. */
      if (caret_offset != 0xFFFFFFFF && str_len == 0) {
        text = CLAY_STRING(" ");
      }

      /* Record the FIRST caret declaration per frame for the
       * single-hardware-cursor contract; later declarations are
       * intentionally ignored (multi-cursor is unspecified).
       *
       * Convert the caller's code-point offset into a byte offset once
       * here so the render walk can identify the caret cell by simple
       * pointer arithmetic against the slice's chars pointer. */
      if (caret_offset != 0xFFFFFFFF && !caret->declared) {
        caret->scroll =
            scroll_depth ? (uint32_t)scroll_stack[scroll_depth - 1] + 1 : 0;
        caret->text = text;
        caret->byte_offset =
            utf8_bytes_for_cps(text.chars, caret_offset, text.length);
        caret->declared = true;
      }

      /* An omitted color packs as currentcolor, which inherits. */
      uint32_t attrs = (cfg >> 24) & 0x7f;
      uint32_t parent = color_depth ? colors[color_depth - 1] : ROOT_COLOR;
      uint32_t own = wire_color(col, parent);
      uint32_t fg = resolve_field(ct, own, 0);

      /* An underline style without the underline attribute bit sets it, and
       * the bit alone means solid, so the two always agree in a cell. */
      uint32_t ul_style = ul_word;
      if (ul_style > UL_DASHED)
        ul_style = 0;
      if (ul_style)
        attrs |= ATTR_UNDERLINE >> 24;
      else if (attrs & (ATTR_UNDERLINE >> 24))
        ul_style = UL_SOLID;

      /* Resolved bg, underline, and link reach render_text via userData. The
       * runlist keeps the unresolved words for replay. */
      TextStyle *text_style = &context->text_styles[text_count++];
      text_style->bg = resolve_field(ct, wire_color(bg, own), 1);
      text_style->underline = resolve_underline(ct, ul_color, ul_style);
      text_style->link = link;

      Clay_TextElementConfig config = {0};
      config.userData = text_style;
      config.textColor = clay_color(fg);
      config.fontSize = cfg & 0xff;
      config.fontId = (cfg >> 8) & 0xff;
      config.wrapMode = (cfg >> 16) & 0xff;
      /* style flags and the color's alpha byte -> alpha channel for
       * render_text to extract. */
      config.textColor.a = (float)(attrs | ((fg >> 24) << 8));

      int elements = ct->clay->layoutElements.length;
      Clay__OpenTextElement(text, config);
      if (ct->clay->layoutElements.length > elements)
        paint_before(&ct->clay->layoutElements.internalArray[elements],
                     Clay__GetOpenLayoutElement());
      break;
    }

    case CLAYTERM_OP_GRAPHIC:
      if (ct->graphics.active && len - i >= CLAYTERM_GRAPHIC_WORDS) {
        ct->clay->paintScale =
            (Clay_Vector2){ct->graphics.cell_w, ct->graphics.cell_h};
        record_graphic(buf, i);
      }
      i += CLAYTERM_GRAPHIC_WORDS;
      break;

    case CLAYTERM_OP_CLOSE_ELEMENT:
      if (scroll_depth &&
          frame->scrolls[scroll_stack[scroll_depth - 1]].depth ==
              ct->clay->openLayoutElementStack.length)
        scroll_depth--;
      Clay__CloseElement();
      record_close(ct, i * 4);
      if (color_overflow)
        color_overflow--;
      else if (color_depth)
        color_depth--;
      break;

    default:
      break;
    }
  }

  /* Clay culls against the unscrolled layout, which would drop content that
   * only comes on screen once resolve_scrolled_clips() moves it. */
  Clay_SetCullingEnabled(frame->scroll_count == 0);
  return Clay_EndLayout(deltaTime);
}

/* Where the frame's caret lands among `cmds`, by the rules render_text()
 * follows while drawing, without drawing. Returns 0 when it lands nowhere. */
static int locate_caret(const Frame *frame, Clay_RenderCommandArray cmds,
                        int *out_x, int *out_y) {
  const CaretState *caret = &frame->caret;
  if (!caret->declared)
    return 0;
  const char *node_start = caret->text.chars;
  const char *node_end = node_start + caret->text.length;
  int tail_valid = 0, tail_x = 0, tail_y = 0;
  for (int32_t j = 0; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    if (cmd->commandType != CLAY_RENDER_COMMAND_TYPE_TEXT)
      continue;
    Clay_StringSlice text = cmd->renderData.text.stringContents;
    const char *p = text.chars;
    if (p < node_start || p >= node_end)
      continue;
    int x = cell_edge(cmd->boundingBox.x);
    int y = cell_edge(cmd->boundingBox.y);
    if ((uint32_t)(p - node_start) > caret->byte_offset) {
      *out_x = x;
      *out_y = y;
      return 1;
    }
    int rem = text.length;
    while (rem > 0) {
      if ((uint32_t)(p - node_start) == caret->byte_offset) {
        *out_x = x;
        *out_y = y;
        return 1;
      }
      uint32_t cp;
      int n = utf8_decode(&cp, p);
      if (n <= 0) {
        n = 1;
        cp = 0xfffd;
      }
      if (rem - n > 0) {
        uint32_t next;
        int n2 = utf8_decode(&next, p + n);
        if (n2 > 0 && n2 <= rem - n && next == 0xfe0f) {
          x += 2;
          p += n + n2;
          rem -= n + n2;
          continue;
        }
      }
      int cw = wcwidth(cp);
      x += cw < 0 ? 1 : cw;
      p += n;
      rem -= n;
    }
    tail_valid = 1;
    tail_x = x;
    tail_y = y;
  }
  if (tail_valid && caret->byte_offset == (uint32_t)caret->text.length) {
    *out_x = tail_x;
    *out_y = tail_y;
    return 1;
  }
  return 0;
}

typedef struct {
  int x0, y0, x1, y1;
} CellBox;

static CellBox cell_box(Clay_BoundingBox b) {
  return (CellBox){cell_edge(b.x), cell_edge(b.y), cell_edge(b.x + b.width),
                   cell_edge(b.y + b.height)};
}

/* The render command that opens the clip with Clay id `id`, or -1 when Clay
 * drew none, as for a clip off screen. */
static int32_t scissor_start(Clay_RenderCommandArray cmds, uint32_t id) {
  for (int32_t j = 0; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    if (cmd->commandType == CLAY_RENDER_COMMAND_TYPE_SCISSOR_START &&
        cmd->id == id)
      return j;
  }
  return -1;
}

/* The far edges of the cells a clip's in-flow descendants occupy, laid out
 * unscrolled. A nested clip's descendants count only where that clip shows
 * them. */
static void content_extent(struct Clayterm *ct, const ScrolledClip *clip,
                           int *x1, int *y1) {
  Clay_Context *clay = ct->clay;
  ScrollWalk *stack = ct->frames.current->context->scroll_walk;
  uint32_t depth = 0;
  stack[depth++] = (ScrollWalk){clip->element, INT32_MAX, INT32_MAX};
  while (depth > 0) {
    ScrollWalk top = stack[--depth];
    Clay_LayoutElement *el = &clay->layoutElements.internalArray[top.element];
    if (el->isTextElement)
      continue;
    for (int32_t k = 0; k < el->children.length; k++) {
      int32_t index = el->children.elements[k];
      Clay_LayoutElement *child = &clay->layoutElements.internalArray[index];
      if (!child->isTextElement &&
          child->config.floating.attachTo != CLAY_ATTACH_TO_NONE)
        continue;
      Clay_LayoutElementHashMapItem *item = Clay__GetHashMapItem(child->id);
      if (item->layoutElement != child)
        continue;
      CellBox b = cell_box(item->boundingBox);
      int bx1 = b.x1 < top.x1 ? b.x1 : top.x1;
      int by1 = b.y1 < top.y1 ? b.y1 : top.y1;
      if (bx1 > b.x0 && by1 > b.y0) {
        if (bx1 > *x1)
          *x1 = bx1;
        if (by1 > *y1)
          *y1 = by1;
      }
      if (child->isTextElement || child->children.length == 0)
        continue;
      if (depth == FRAME_ELEMENT_CAPACITY) {
        report_element_capacity_exceeded(ct);
        return;
      }
      ScrollWalk next = {index, top.x1, top.y1};
      if (child->config.clip.horizontal && b.x1 < next.x1)
        next.x1 = b.x1;
      if (child->config.clip.vertical && b.y1 < next.y1)
        next.y1 = b.y1;
      stack[depth++] = next;
    }
  }
}

/* The applied offset on one axis (renderer-spec 7.5.1): the declared offset
 * clamped to the overflow past the content box's far edge `end`, then moved
 * the least distance that puts a caret at `caret` inside [begin, end). */
static int32_t applied_offset(int32_t declared, int begin, int end, int extent,
                              int has_caret, int caret) {
  if (has_caret && caret + 1 > extent)
    extent = caret + 1;
  int32_t overflow = extent > end ? extent - end : 0;
  int32_t offset = declared < 0 ? 0 : declared > overflow ? overflow : declared;
  if (has_caret) {
    if (caret - offset >= end)
      offset = caret - end + 1;
    if (caret - offset < begin)
      offset = caret - begin;
  }
  return offset;
}

/* Moves a clip's content by (-dx, -dy): its render commands from `start` to
 * the matching SCISSOR_END, and the bounds of its in-flow descendants that
 * hit tests and info read. */
static void scroll_content(struct Clayterm *ct, Clay_RenderCommandArray cmds,
                           int32_t start, const ScrolledClip *clip) {
  float dx = (float)clip->x, dy = (float)clip->y;
  Clay_LayoutElement *own =
      &ct->clay->layoutElements.internalArray[clip->element];
  /* Clay derives the clip's own border command id from its id and child
   * count; the border belongs to the clip's box, not its content. */
  uint32_t border = Clay__HashNumber(clip->id, own->children.length).id;
  int depth = 0;
  for (int32_t j = start + 1; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    if (cmd->commandType == CLAY_RENDER_COMMAND_TYPE_SCISSOR_END) {
      if (depth == 0)
        break;
      depth--;
      continue;
    }
    if (cmd->commandType == CLAY_RENDER_COMMAND_TYPE_SCISSOR_START)
      depth++;
    if (cmd->id == clip->id ||
        (depth == 0 && cmd->commandType == CLAY_RENDER_COMMAND_TYPE_BORDER &&
         cmd->id == border))
      continue;
    cmd->boundingBox.x -= dx;
    cmd->boundingBox.y -= dy;
    if (cmd->commandType == CLAY_RENDER_COMMAND_TYPE_SCISSOR_START) {
      cmd->renderData.clip.paintEnd.x -= dx;
      cmd->renderData.clip.paintEnd.y -= dy;
    }
  }

  Clay_Context *clay = ct->clay;
  Clay__int32_tArray stack = clay->layoutElementChildrenBuffer;
  stack.length = 0;
  Clay__int32_tArray_Add(&stack, clip->element);
  while (stack.length > 0) {
    Clay_LayoutElement *el =
        &clay->layoutElements
             .internalArray[stack.internalArray[--stack.length]];
    if (el->isTextElement)
      continue;
    for (int32_t k = 0; k < el->children.length; k++) {
      int32_t index = el->children.elements[k];
      Clay_LayoutElement *child = &clay->layoutElements.internalArray[index];
      if (!child->isTextElement &&
          child->config.floating.attachTo != CLAY_ATTACH_TO_NONE)
        continue;
      Clay_LayoutElementHashMapItem *item = Clay__GetHashMapItem(child->id);
      if (item->layoutElement == child) {
        item->boundingBox.x -= dx;
        item->boundingBox.y -= dy;
        child->paintEnd.x -= dx;
        child->paintEnd.y -= dy;
      }
      Clay__int32_tArray_Add(&stack, index);
    }
  }
}

/* Resolves each scrolled clip's applied offset and moves its content there
 * (renderer-spec 7.5.1). Clay lays scrolled clips out unscrolled, so the
 * overflow and the caret's cell are known before anything moves. */
static void resolve_scrolled_clips(struct Clayterm *ct,
                                   Clay_RenderCommandArray cmds) {
  Frame *frame = ct->frames.current;
  if (frame->scroll_count == 0 || ct->clay->booleanWarnings.maxElementsExceeded)
    return;

  int32_t starts[FRAME_SCROLL_CAPACITY];
  CellBox boxes[FRAME_SCROLL_CAPACITY];
  int extents[FRAME_SCROLL_CAPACITY][2];
  for (uint32_t k = 0; k < frame->scroll_count; k++) {
    ScrolledClip *clip = &frame->scrolls[k];
    CellBox b = cell_box(Clay__GetHashMapItem(clip->id)->boundingBox);
    b.x0 += clip->inset.left;
    b.x1 -= clip->inset.right;
    b.y0 += clip->inset.top;
    b.y1 -= clip->inset.bottom;
    boxes[k] = b;
    extents[k][0] = b.x1;
    extents[k][1] = b.y1;
    starts[k] = scissor_start(cmds, clip->id);
    content_extent(ct, clip, &extents[k][0], &extents[k][1]);
    clip->x = clip->horizontal ? applied_offset(clip->declared_x, b.x0, b.x1,
                                                extents[k][0], 0, 0)
                               : 0;
    clip->y = clip->vertical ? applied_offset(clip->declared_y, b.y0, b.y1,
                                              extents[k][1], 0, 0)
                             : 0;
  }

  /* Clips around the caret resolve innermost first, each seeing the caret
   * where the inner offsets moved it. */
  int cx, cy;
  if (frame->caret.scroll && locate_caret(frame, cmds, &cx, &cy)) {
    for (int32_t k = (int32_t)frame->caret.scroll - 1; k >= 0;
         k = frame->scrolls[k].parent) {
      ScrolledClip *clip = &frame->scrolls[k];
      CellBox b = boxes[k];
      if (clip->horizontal)
        clip->x =
            applied_offset(clip->declared_x, b.x0, b.x1, extents[k][0], 1, cx);
      if (clip->vertical)
        clip->y =
            applied_offset(clip->declared_y, b.y0, b.y1, extents[k][1], 1, cy);
      cx -= clip->x;
      cy -= clip->y;
    }
  }

  for (uint32_t k = 0; k < frame->scroll_count; k++) {
    ScrolledClip *clip = &frame->scrolls[k];
    if ((clip->x || clip->y) && starts[k] >= 0)
      scroll_content(ct, cmds, starts[k], clip);
  }
}

static void commit_current_frame(struct Clayterm *ct, float px, float py,
                                 int pointer) {
  Frame *frame = ct->frames.current;
  /* Clay skips layout and leaves old hit-test results on element overflow.
   * Those bounds and strings do not describe this frame. */
  if (ct->clay->booleanWarnings.maxElementsExceeded) {
    report_element_capacity_exceeded(ct);
    return;
  }
  frame->layout_valid = 1;

  /* pointer: 0 = absent, 1 = up, 2 = down. The hit test runs against this
   * frame's layout and fires cursor_hover for declaring elements. It samples
   * the cell's center, the point cell coverage is defined by (renderer-spec
   * 7.11). */
  if (pointer) {
    Clay_SetPointerState((Clay_Vector2){px + 0.5f, py + 0.5f}, pointer == 2);
    Clay_ElementIdArray ids = Clay_GetPointerOverIds();
    uint32_t container = ct->clay->layoutElements.internalArray[0].id;
    for (int i = 0; i < ids.length; i++) {
      Clay_String id = ids.internalArray[i].stringId;
      if (!id.length || ids.internalArray[i].id == container)
        continue;
      if (frame->pointer_count == FRAME_ELEMENT_CAPACITY) {
        report_element_capacity_exceeded(ct);
        break;
      }
      frame->pointer_ids[frame->pointer_count++] = id;
    }
  }
}

/* A fractional cell coordinate as the nearest device pixel (graphics-spec 3),
 * within a range that leaves room to add graphic offsets. */
static int pixel_edge(float cells, int cell_size) {
  const float limit = 1 << 24;
  float px = __builtin_floorf(cells * (float)cell_size + 0.5f);
  return (int)(px < -limit ? -limit : px > limit ? limit : px);
}

static PixelRect pixel_box(const struct Clayterm *ct, Clay_BoundingBox box,
                           Clay_Vector2 end) {
  int cw = ct->graphics.cell_w;
  int ch = ct->graphics.cell_h;
  int x = pixel_edge(box.x, cw);
  int y = pixel_edge(box.y, ch);
  return (PixelRect){x, y, pixel_edge(end.x, cw) - x,
                     pixel_edge(end.y, ch) - y};
}

static int graphic_offset(int32_t v, int32_t min) {
  const int32_t limit = 1 << 24;
  return v < min ? min : v > limit ? limit : v;
}

static void render_graphics(struct Clayterm *ct, uint32_t last) {
  Frame *frame = ct->frames.current;
  uint32_t i = last;
  do {
    i = frame->runlist[i + CLAYTERM_GRAPHIC_NEXT];
    const uint32_t *w = &frame->runlist[i];
    Clay_LayoutElementHashMapItem *owner =
        Clay__GetHashMapItem(w[CLAYTERM_GRAPHIC_PARENT]);
    if (!owner->layoutElement)
      continue;
    PixelRect box =
        pixel_box(ct, owner->boundingBox, owner->layoutElement->paintEnd);
    const int32_t *v = (const int32_t *)w;
    int x = graphic_offset(v[10], -(1 << 24));
    int y = graphic_offset(v[11], -(1 << 24));
    int top = graphic_offset(v[12], 0), right = graphic_offset(v[13], 0);
    int bottom = graphic_offset(v[14], 0), left = graphic_offset(v[15], 0);
    Graphic graphic = {
        .asset = w[0],
        .source = {v[1], v[2], v[3], v[4]},
        .flags = w[5],
        .slice = {v[6], v[7], v[8], v[9]},
        .target = {box.x + x - left, box.y + y - top, box.w + right + left,
                   box.h + top + bottom},
    };
    PixelRect clip = frame->clip.enabled
                         ? frame->clip.active.px
                         : (PixelRect){0, 0, INT32_MAX, INT32_MAX};
    graphics_draw(&ct->graphics, &graphic, clip, frame->cells);
  } while (i != last);
}

/* Give bordered elements the side colors their transitions reached. A thin
 * side's line takes its side's color. */
static void apply_border_transitions(struct Clayterm *ct) {
  Clay__TransitionDataInternalArray *transitions = &ct->clay->transitionDatas;
  for (int32_t i = 0; i < transitions->length; i++) {
    const Clay_ElementDeclaration *config =
        &transitions->internalArray[i].elementThisFrame->config;
    ElementPaint *paint = config->userData;
    if (paint == NULL || paint == &ct->plain_paint ||
        !(config->transition.properties &
          CLAY_TRANSITION_PROPERTY_BORDER_COLOR))
      continue;
    BorderColors sides = {.color = config->border.color};
    for (int k = 0; k < 4; k++)
      paint->border[2 * k] = sides.fg[k];
    if (paint->overline_fg)
      paint->overline_fg = sides.fg[0];
    paint->underline.paint = sides.fg[2];
    if (sides.fg[2] == 0)
      paint->underline.style = 0;
  }
}

static void draw_current_frame(struct Clayterm *ct,
                               Clay_RenderCommandArray cmds) {
  Frame *frame = ct->frames.current;
  CaretState *caret = &frame->caret;
  cells_fill(frame->cells, ct->w, ct->h, ' ', ATTR_DEFAULT, ATTR_DEFAULT);

  /* Without a layout, Clay's only command is its own error text, which
   * carries no userData. The error channel already reports the overflow. */
  if (!frame->layout_valid)
    return;

  apply_border_transitions(ct);
  ct->groups.depth = 0;
  ct->groups.overflow = 0;

  /* walk Clay render commands into back buffer */
  PaintRun run = {0};
  for (int32_t j = 0; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    Clay_BoundingBox box = cmd->boundingBox;
    if (cmd->commandType == CLAY_RENDER_COMMAND_TYPE_SCISSOR_START &&
        cmd->renderData.clip.clipElementId) {
      Clay_ClipRenderData *clip = &cmd->renderData.clip;
      box = Clay__GetEffectiveClipBox(clip->clipElementId, &clip->paintEnd);
    }
    int x0 = cell_edge(box.x);
    int y0 = cell_edge(box.y);
    int x1 = cell_edge(box.x + box.width);
    int y1 = cell_edge(box.y + box.height);

    switch (cmd->commandType) {
    case CLAY_RENDER_COMMAND_TYPE_RECTANGLE:
    case CLAY_RENDER_COMMAND_TYPE_TEXT:
    case CLAY_RENDER_COMMAND_TYPE_BORDER:
      group_touch(ct, box.y, box.y + box.height);
      break;
    case CLAY_RENDER_COMMAND_TYPE_CUSTOM:
      if (cmd->renderData.custom.customData != NULL)
        group_touch(ct, box.y, box.y + box.height);
      break;
    default:
      break;
    }

    switch (cmd->commandType) {
    case CLAY_RENDER_COMMAND_TYPE_OVERLAY_COLOR_START:
      group_begin(ct, cmd->id, (uint8_t)cmd->renderData.overlayColor.color.r);
      break;
    case CLAY_RENDER_COMMAND_TYPE_OVERLAY_COLOR_END:
      group_end_of(ct, cmd->id);
      break;
    case CLAY_RENDER_COMMAND_TYPE_RECTANGLE:
      if (fractional_box(ct, cmd)) {
        if ((!run.end || cmd >= run.end) &&
            !begin_paint_run(ct, &run, cmd, cmds.internalArray + cmds.length))
          return;
        run.at = cmd;
      }
      render_rect(ct, box, x0, y0, x1, y1, cmd, run.at == cmd ? &run : NULL);
      break;
    case CLAY_RENDER_COMMAND_TYPE_CUSTOM:
      if (cmd->renderData.custom.customData == NULL) {
        render_graphics(ct, (uint32_t)(uintptr_t)cmd->userData);
        break;
      }
      /* Only thin border lines set custom data. With a background, the
       * rectangle that follows paints them over its own fill instead. */
      if (cmd->renderData.custom.backgroundColor.a <= 0)
        render_thin_lines(ct, x0, x1, y0, y1, cmd->userData);
      break;
    case CLAY_RENDER_COMMAND_TYPE_TEXT:
      render_text(ct, x0, y0, cmd);
      break;
    case CLAY_RENDER_COMMAND_TYPE_BORDER:
      render_border(ct, x0, y0, x1, y1, cmd);
      break;
    case CLAY_RENDER_COMMAND_TYPE_SCISSOR_START: {
      /* intersect the child box, on the axes it clips, with the current active
       * rect (if any) */
      Clay_ClipRenderData axes = cmd->renderData.clip;
      int nx0 = axes.horizontal ? x0 : 0, nx1 = axes.horizontal ? x1 : ct->w;
      int ny0 = axes.vertical ? y0 : 0, ny1 = axes.vertical ? y1 : ct->h;
      PixelRect px = pixel_box(ct, box, axes.paintEnd);
      if (!axes.horizontal) {
        px.x = -(1 << 28);
        px.w = 1 << 29;
      }
      if (!axes.vertical) {
        px.y = -(1 << 28);
        px.h = 1 << 29;
      }
      if (frame->clip.depth > 0) {
        ClipRect top = frame->clip.stack[frame->clip.depth - 1];
        if (top.x > nx0)
          nx0 = top.x;
        if (top.y > ny0)
          ny0 = top.y;
        if (top.x + top.w < nx1)
          nx1 = top.x + top.w;
        if (top.y + top.h < ny1)
          ny1 = top.y + top.h;
        px = intersect(px, top.px);
      }
      int nw = nx1 - nx0;
      int nh = ny1 - ny0;
      if (nw < 0)
        nw = 0;
      if (nh < 0)
        nh = 0;
      if (frame->clip.depth < FRAME_CLIP_STACK_MAX) {
        ClipRect r = {nx0, ny0, nw, nh, px};
        frame->clip.stack[frame->clip.depth++] = r;
        frame->clip.enabled = true;
        frame->clip.active = r;
      } else {
        /* Out of tracked slots: coalesce this level into the deepest tracked
         * region (leave the active rect untouched) and remember to pop it
         * without disturbing the tracked stack. */
        frame->clip.overflow++;
        report_clip_depth_exceeded(ct);
      }
      break;
    }
    case CLAY_RENDER_COMMAND_TYPE_SCISSOR_END:
      if (frame->clip.overflow > 0) {
        /* Closing an untracked level: nothing was pushed, so leave the tracked
         * stack and active rect alone. */
        frame->clip.overflow--;
        break;
      }
      if (frame->clip.depth > 0)
        frame->clip.depth--;
      if (frame->clip.depth > 0) {
        ClipRect top = frame->clip.stack[frame->clip.depth - 1];
        frame->clip.enabled = true;
        frame->clip.active = top;
      } else {
        frame->clip.enabled = false;
      }
      break;
    default:
      break;
    }
  }

  /* Every open group flattens, even one whose close went missing. */
  while (ct->groups.depth || ct->groups.overflow)
    group_end(ct);

  /* End-of-content fallback: if a caret was declared and its target byte
   * offset is one past the last byte of the caret text node, the trailing
   * cell of the last walked caret slice is where it lands. */
  if (caret->declared && !caret->placed && caret->tail_valid &&
      caret->byte_offset == (uint32_t)caret->text.length) {
    caret->x = caret->tail_x;
    caret->y = caret->tail_y;
    caret->placed = 1;
  }
}

/* renderer-spec 7.12 */
static void write_title(struct Clayterm *ct, Buffer *out) {
  Frame *frame = ct->frames.current;
  const Frame *previous = ct->frames.previous;
  int len = frame->title_len;
  if (len == previous->title_len) {
    int i = 0;
    while (i < len && frame->title[i] == previous->title[i])
      i++;
    if (i == len)
      return;
  }
  if (len == 0) {
    buf_str(out, "\x1b[23;2t");
  } else {
    if (previous->title_len == 0)
      buf_str(out, "\x1b[22;2t");
    buf_str(out, "\x1b]2;");
    buf_put(out, frame->title, len);
    buf_str(out, "\x1b\\");
    if (frame->title_truncated)
      report_title_too_long(ct);
  }
}

static void report_graphics_error(struct Clayterm *ct, int type,
                                  Clay_String message) {
  Frame *frame = ct->frames.current;
  if (frame->error_count >= FRAME_MAX_RENDER_ERRORS)
    return;
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)type, .errorText = message, .userData = ct};
}

/* graphics-spec 9 */
static void report_graphics_errors(struct Clayterm *ct) {
  if (ct->graphics.capacity_exceeded)
    report_graphics_error(
        ct, CLAYTERM_ERR_GRAPHICS_CAPACITY,
        CLAY_STRING("frame exceeds the limit of " CLAYTERM_STR(
            GRAPHICS_MAX_PLACEMENTS) " placements or 128 MiB of images; a "
                                     "graphic was not drawn"));
  if (ct->graphics.asset_missing)
    report_graphics_error(
        ct, CLAYTERM_ERR_GRAPHICS_ASSET,
        CLAY_STRING("a graphic uses an asset that was removed"));
}

static void write_current_frame(struct Clayterm *ct, int mode, int row) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;

  /* A tier change forces a complete redraw (color-encoding-spec CI-5):
   * zeroing the diff baseline makes every cell diff as changed. */
  frame->color_tier = resolve_tier(ct);
  if (frame->color_tier != ct->frames.previous->color_tier)
    cells_fill(ct->frames.previous->cells, ct->w, ct->h, 0, 0, 0);

  if (mode != 1)
    graphics_plan(&ct->graphics, frame->cells, row,
                  ct->theme_bg ? ct->theme_bg & COLOR_MASK : UINT32_MAX);

  if (mode == 1) {
    present_lines(ct);
  } else if (frame->has_links || ct->frames.previous->has_links) {
    /* A previous link may need clearing even when this frame is plain. */
    present_cups(ct, row, true);
  } else {
    present_cups(ct, row, false);
  }

  if ((ct->caps & RENDER_CAP_POINTER_SHAPE) &&
      frame->hover_shape != frame->pointer_shape) {
    frame->pointer_shape = frame->hover_shape;
    buf_str(out, "\x1b]22;");
    buf_str(out, POINTER_SHAPES[frame->pointer_shape]);
    buf_str(out, "\x1b\\");
  }

  write_title(ct, out);
  report_graphics_errors(ct);
}

int reduce(struct Clayterm *ct, uint32_t *buf, int len, int mode, int row,
           float deltaTime, float px, float py, int pointer) {
  ct->spill = (uint32_t)(uintptr_t)ct->graphics.assets_end;

  // set up the current frame's runlist
  int status = prepare_current_frame(ct, buf, len);
  if (status != CLAYTERM_REDUCE_OK)
    return status;

  graphics_begin(&ct->graphics, mode != 1);

  // run directives to receive render commands
  Clay_RenderCommandArray commands = execute_current_runlist(ct, deltaTime);

  // scroll clips that declare an offset, before hit tests read the bounds
  resolve_scrolled_clips(ct, commands);

  // compute final book keeping
  commit_current_frame(ct, px, py, pointer);

  // draw the cells for this frame
  draw_current_frame(ct, commands);

  // perform diff and copy any changes to output buffer
  if (!ct->frames.output.overflow)
    write_current_frame(ct, mode, row);

  /* If drawing or emission ran out of memory, keep the completed frame as
   * the diff baseline and replay source. Its lazy bounds are gone because
   * Clay now holds this frame's layout. */
  if (ct->frames.output.overflow) {
    ct->frames.output.length = 0;
    ct->frames.previous->layout_valid = false;
    return CLAYTERM_REDUCE_MEMORY;
  }

  if (mode != 1)
    graphics_commit(&ct->graphics);

  // render complete, current becomes previous
  frame_context_swap_frames(&ct->frames);

  return CLAYTERM_REDUCE_OK;
}

void title_reset(struct Clayterm *ct) {
  ct->frames.current->title_len = 0;
  ct->frames.current->title_truncated = false;
}

int title_append(struct Clayterm *ct, const char *s, int len) {
  Frame *frame = ct->frames.current;
  if (frame->title_truncated)
    return 0;
  for (int i = 0; i < len;) {
    unsigned char c = (unsigned char)s[i];
    int n = utf8_len((char)c);
    /* C0, DEL, and C1 (U+0080..U+009F, encoded C2 80..C2 9F). */
    bool control =
        c < 0x20 || c == 0x7f || (c == 0xc2 && (unsigned char)s[i + 1] <= 0x9f);
    if (!control) {
      if (frame->title_len + n > FRAME_TITLE_MAX) {
        frame->title_truncated = true;
        return 0;
      }
      memcpy(frame->title + frame->title_len, s + i, n);
      frame->title_len += n;
    }
    i += n;
  }
  return 1;
}

char *output(struct Clayterm *ct) { return ct->frames.output.data; }

int length(struct Clayterm *ct) { return ct->frames.output.length; }

uint32_t animating(struct Clayterm *ct) {
  return ct->frames.previous->animating_count;
}

int get_element_info(struct Clayterm *ct, const char *name, int name_len,
                     uint32_t *out) {
  Frame *frame = ct->frames.previous;
  if (!frame->layout_valid)
    return 0;
  Clay_String str = {.length = name_len, .chars = name};
  Clay_ElementId eid = Clay__HashString(str, 0);
  int index = frame_element_index(frame, eid.id);
  if (index < 0)
    return 0;
  Clay_SetCurrentContext(ct->clay);
  const ElementInfo *info = &frame->elements[index];
  Clay_ElementData data = Clay_GetElementData(info->id);
  if (!data.found) {
    return 0;
  }
  memcpy(out, &data.boundingBox, sizeof(data.boundingBox));
  out[4] = info->offset;
  out[5] = info->length;
  out[6] = info->scroll != 0;
  if (info->scroll) {
    const ScrolledClip *clip = &frame->scrolls[info->scroll - 1];
    out[7] = (uint32_t)clip->x;
    out[8] = (uint32_t)clip->y;
  }
  return 1;
}

int pointer_over_count(struct Clayterm *ct) {
  return ct->frames.previous->pointer_count;
}

int pointer_over_id_string_length(struct Clayterm *ct, int index) {
  Frame *frame = ct->frames.previous;
  if (index < 0 || index >= frame->pointer_count)
    return 0;
  return frame->pointer_ids[index].length;
}

int pointer_over_id_string_ptr(struct Clayterm *ct, int index) {
  Frame *frame = ct->frames.previous;
  if (index < 0 || index >= frame->pointer_count)
    return 0;
  return (int)frame->pointer_ids[index].chars;
}

/* Clay lists hits root by root, topmost first, each root in preorder.
 * Replaying the same preorder walk finds where each root's hits end, so each
 * run can be reversed to put descendants before ancestors. */
static int order_hits(Clay_Context *clay) {
  Clay_ElementIdArray *ids = &clay->pointerOverIds;
  Clay__int32_tArray dfs = clay->layoutElementChildrenBuffer;
  int pos = 0;
  for (int r = clay->layoutElementTreeRoots.length - 1;
       r >= 0 && pos < ids->length; r--) {
    int start = pos;
    dfs.length = 0;
    Clay__int32_tArray_Add(
        &dfs, (int32_t)clay->layoutElementTreeRoots.internalArray[r]
                  .layoutElementIndex);
    while (dfs.length > 0 && pos < ids->length) {
      Clay_LayoutElement *el =
          &clay->layoutElements.internalArray[dfs.internalArray[--dfs.length]];
      if (el->id == ids->internalArray[pos].id)
        pos++;
      if (el->isTextElement)
        continue;
      for (int i = el->children.length - 1; i >= 0; i--)
        Clay__int32_tArray_Add(&dfs, el->children.elements[i]);
    }
    for (int a = start, b = pos - 1; a < b; a++, b--) {
      Clay_ElementId t = ids->internalArray[a];
      ids->internalArray[a] = ids->internalArray[b];
      ids->internalArray[b] = t;
    }
  }
  uint32_t container = clay->layoutElements.internalArray[0].id;
  int count = 0;
  for (int i = 0; i < ids->length; i++) {
    if (ids->internalArray[i].stringId.length &&
        ids->internalArray[i].id != container)
      ids->internalArray[count++] = ids->internalArray[i];
  }
  ids->length = count;
  return count;
}

int hit_test(struct Clayterm *ct, float x, float y) {
  float sx = x + 0.5f, sy = y + 0.5f;
  if (!ct->frames.previous->layout_valid ||
      !(sx >= 0 && sx < ct->w && sy >= 0 && sy < ct->h))
    return 0;
  Clay_SetCurrentContext(ct->clay);
  Clay_PointerData pointer = ct->clay->pointerInfo;
  uint8_t shape = ct->frames.current->hover_shape;
  Clay_SetPointerState((Clay_Vector2){sx, sy}, false);
  ct->clay->pointerInfo = pointer;
  ct->frames.current->hover_shape = shape;
  return order_hits(ct->clay);
}

int hit_id_string_length(struct Clayterm *ct, int index) {
  Clay_ElementIdArray *ids = &ct->clay->pointerOverIds;
  if (index < 0 || index >= ids->length)
    return 0;
  return ids->internalArray[index].stringId.length;
}

int hit_id_string_ptr(struct Clayterm *ct, int index) {
  Clay_ElementIdArray *ids = &ct->clay->pointerOverIds;
  if (index < 0 || index >= ids->length)
    return 0;
  return (int)ids->internalArray[index].stringId.chars;
}

static int text_width(const char *p, int rem) {
  int w = 0;
  while (rem > 0) {
    uint32_t cp;
    int n = utf8_decode(&cp, p);
    if (n <= 0) {
      n = 1;
      cp = 0xfffd;
    }
    /* grapheme cluster: base codepoint + U+FE0F (variation selector-16)
     * forms a single emoji-presentation glyph of width 2 */
    if (rem - n > 0) {
      uint32_t next;
      int n2 = utf8_decode(&next, p + n);
      if (n2 > 0 && n2 <= rem - n && next == 0xfe0f) {
        w += 2;
        p += n + n2;
        rem -= n + n2;
        continue;
      }
    }
    /* Mirror draw_text: non-printables render as one U+FFFD cell, so
     * they must measure as one cell. */
    int cw = wcwidth(cp);
    if (cw < 0)
      cw = 1;
    if (cw > 0)
      w += cw;
    p += n;
    rem -= n;
  }

  return w;
}

void measure(int ret, int txt) {
  /* Read Clay_StringSlice from txt address.
   * Clay_StringSlice layout: { int32_t length, const char *chars, ... }
   * We only need length and chars. */
  int32_t slen = *(int32_t *)txt;
  const char *chars = *(const char **)(txt + 4);

  /* Write Clay_Dimensions { float width, float height } to ret */
  float *dims = (float *)ret;
  dims[0] = (float)text_width(chars, slen);
  dims[1] = 1.0f;
}
