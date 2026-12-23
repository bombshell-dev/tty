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
#include <float.h>

/* ── Instance state ───────────────────────────────────────────────── */

/* Clayterm-specific error codes, numbered past Clay's error enum (0..8).
 * Mirrored by ERROR_TYPES in term.ts. */
#define CLAYTERM_ERR_CLIP_DEPTH_EXCEEDED 9
#define CLAYTERM_ERR_COMBINING_MARKS_EXCEEDED 10
#define CLAYTERM_ERR_TITLE_TOO_LONG 11
#define CLAYTERM_ERR_INVALID_HREF 12
#define CLAYTERM_ERR_GRAPHICS_CAPACITY 13
#define CLAYTERM_ERR_GRAPHICS_ASSET 14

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
  /* max_colors evidence; the terminfo-spec §7.1 baseline is 256. */
  uint32_t colors;
  Graphics graphics;
  /* Address just past the assets, set by each reduce(). Linear memory from
   * here up is the renderer's, for output that outgrows the fixed output
   * storage (see output_grow). */
  uint32_t spill;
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

/* A fitted ▐ puts the box color in the foreground. Later paint inherits
 * that color just as it does for the other left edges. Ordinary ▐ on the
 * terminal's default background and literal text keep their background. */
static uint32_t inherited_bg(const Cell *c) {
  if (c->ch == 0x2590 && c->edge_side && !(c->bg & ATTR_DEFAULT))
    return c->fg;
  return c->bg;
}

/* Write one cell. `link` is the cell's hyperlink (see Cell.link), 0 for
 * every writer but linked text, so any write replaces the link beneath it. */
static int setcell(struct Clayterm *ct, int x, int y, uint32_t ch, uint32_t fg,
                   uint32_t bg, uint32_t link) {
  Frame *frame = ct->frames.current;
  if (x < 0 || x >= ct->w || y < 0 || y >= ct->h)
    return 0;
  if (frame->clip.enabled) {
    if (x < frame->clip.active.x ||
        x >= frame->clip.active.x + frame->clip.active.w)
      return 0;
    if (y < frame->clip.active.y ||
        y >= frame->clip.active.y + frame->clip.active.h)
      return 0;
  }
  Cell *c = cell_at(ct, frame->cells, x, y);
  c->bg = (bg & BG_KEEP) ? inherited_bg(c) : bg;
  c->edge_side = 0;
  c->ch = ch;
  c->fg = fg;
  c->ul = 0;
  for (int i = 0; i < CELL_MAX_COMBINING; i++)
    c->combining[i] = 0;
  c->link = link;
  graphics_painted(&ct->graphics, x, y, !(bg & BG_KEEP));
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
  uint32_t c = ul & ~(UL_STYLE_MASK | UL_OVERLINE | UL_THIN);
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

static uint32_t color(Clay_Color c) {
  if (ct_color_is_terminal(c))
    return c.g < 0 ? ATTR_DEFAULT : ATTR_DEFAULT | ATTR_PALETTE | (uint8_t)c.g;
  uint8_t r = (uint8_t)c.r;
  uint8_t g = (uint8_t)c.g;
  uint8_t b = (uint8_t)c.b;
  return ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
}

/* ── Clay render backend ──────────────────────────────────────────── */

/* The cell at (x, y) if it is on screen and inside the active clip. */
static Cell *visible_cell(struct Clayterm *ct, int x, int y) {
  Frame *frame = ct->frames.current;
  if (x < 0 || x >= ct->w || y < 0 || y >= ct->h)
    return NULL;
  if (frame->clip.enabled &&
      (x < frame->clip.active.x ||
       x >= frame->clip.active.x + frame->clip.active.w ||
       y < frame->clip.active.y ||
       y >= frame->clip.active.y + frame->clip.active.h))
    return NULL;
  return cell_at(ct, frame->cells, x, y);
}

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
    if (paint->ul != 0 && (c = visible_cell(ct, x, y1 - 1)) != NULL) {
      c->edge_side = 0;
      c->fg |= ATTR_UNDERLINE;
      c->ul = paint->ul | UL_THIN | (c->ul & UL_OVERLINE);
      graphics_painted(&ct->graphics, x, y1 - 1, false);
      /* Without styled underlines the terminal draws the line in the cell
       * foreground, so blank cells take its color, as on a thin top side. */
      uint32_t color = paint->ul & ~UL_STYLE_MASK;
      if (!(ct->caps & RENDER_CAP_STYLED_UNDERLINE) && c->ch == ' ' &&
          (color & (ATTR_DEFAULT | ATTR_PALETTE)) != ATTR_DEFAULT)
        c->fg = (c->fg & ATTR_MASK & ~ATTR_DEFAULT) | color;
    }
    if (paint->overline && (c = visible_cell(ct, x, y0)) != NULL) {
      c->edge_side = 0;
      c->ul |= UL_OVERLINE;
      graphics_painted(&ct->graphics, x, y0, false);
      if (c->ch == ' ')
        c->fg = (c->fg & ATTR_MASK & ~ATTR_DEFAULT) | paint->overline_fg;
    }
  }
}

static void render_rect(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                        Clay_RenderCommand *cmd) {
  uint32_t bg = color(cmd->renderData.rectangle.backgroundColor);
  for (int y = y0; y < y1; y++)
    for (int x = x0; x < x1; x++)
      setcell(ct, x, y, ' ', ATTR_DEFAULT, bg, 0);
  render_thin_lines(ct, x0, x1, y0, y1, cmd->userData);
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

/* Opposite sides have opposite signs. A right or bottom box edge paints
 * the left or upper portion of the cell, respectively. */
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

/* cov in (0,1): the fraction of this cell the fill covers, measured inward
 * from the box edge. The paper starts as the cell's current bg.
 *
 * The preferred form draws a left or lower eighth-block, whose fg is the
 * paper for LEFT and BOTTOM edges and the fill for RIGHT and TOP edges. The
 * terminal's default background has no fg form, so when that color is the
 * default the cell uses the other color as fg with an upper or right glyph,
 * rounded to the amounts those families have. When neither color has an fg
 * form, both are the default background and the cell snaps the way cell
 * coverage would (renderer-spec 7.11). */
static void edge_cell(struct Clayterm *ct, int x, int y, EdgeSide side,
                      float cov, uint32_t fill) {
  Cell *cell = visible_cell(ct, x, y);
  int n = (int)(cov * 8.0f + 0.5f);
  if (!cell || n <= 0)
    return;
  if (n >= 8) {
    setcell(ct, x, y, ' ', ATTR_DEFAULT, fill, 0);
    return;
  }

  /* A later edge that covers the earlier one leaves the same paper
   * exposed. The old glyph's background may be the hidden fill. */
  uint32_t paper = inherited_bg(cell);
  bool gap = cell->edge_side == -side && cell->eighths + n < 8;
  bool covers_edge = cell->edge_side == side && n >= cell->eighths;
  if (gap || covers_edge) {
    paper = cell->paper_fg ? cell->fg : cell->bg;
    if (!cell->blended_ink && !(paper & ATTR_DEFAULT))
      paper = cell->original_rgb;
  }

  /* A block has room for one ink and the paper between the boxes. Keep
   * the larger portion, preferring the upper or left one on a tie. */
  if (gap && (cell->eighths > n || (cell->eighths == n && side < 0))) {
    side = cell->edge_side;
    n = cell->eighths;
    fill = cell->blended_ink ? cell->original_rgb
                             : (cell->paper_fg ? cell->bg : cell->fg);
  }

  int horizontal = side == EDGE_LEFT || side == EDGE_RIGHT;
  int swap = side == EDGE_LEFT || side == EDGE_BOTTOM;
  uint32_t glyph;
  if (fg_able(swap ? paper : fill)) {
    int k = swap ? 8 - n : n;
    glyph = horizontal ? block_left(k) : block_lower(k);
  } else {
    if (!fg_able(swap ? fill : paper)) {
      if (n >= 4)
        setcell(ct, x, y, ' ', ATTR_DEFAULT, fill, 0);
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
  setcell(ct, x, y, glyph, swap ? paper : fill, swap ? fill : paper, 0);
  cell->edge_side = side;
  cell->eighths = n;
  cell->paper_fg = swap;
  cell->blended_ink = false;
  cell->original_rgb = paper;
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

static bool plain_box(const struct Clayterm *ct,
                      const Clay_RenderCommand *cmd) {
  if (cmd->commandType != CLAY_RENDER_COMMAND_TYPE_RECTANGLE ||
      cmd->userData != &ct->plain_paint || ct->frames.current->clip.enabled ||
      !(ct->caps & RENDER_CAP_TRUE_COLOR))
    return false;
  Clay_BoundingBox b = cmd->boundingBox;
  Clay_Color bg = cmd->renderData.rectangle.backgroundColor;
  return bg.a == 255 && !ct_color_is_terminal(bg) && b.x >= 0 && b.y >= 0 &&
         b.x + b.width <= ct->w && b.y + b.height <= ct->h &&
         covers_whole_cell(b);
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
        *label = style->bg == BG_KEEP;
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
    run->fills[count++] =
        (Fill){bounds, color(p->renderData.rectangle.backgroundColor)};
  }
  return count;
}

/* A blank cell can still be the trailing half of a wide glyph.
 * Return false when the ordinary edge rules apply. */
static bool fit_cell(struct Clayterm *ct, const PaintRun *run, int x, int y,
                     EdgeSide side, float amount) {
  Cell *c = visible_cell(ct, x, y);
  if (!c || (c->bg & ATTR_DEFAULT) || c->edge_side ||
      (x > 0 && wcwidth(c[-1].ch) > 1))
    return false;
  bool plain = c->ch == ' ' && c->fg == ATTR_DEFAULT && !c->combining[0] &&
               !c->link && !c->ul;
  /* Corners and edges that round away leave the letter visible. */
  int n = (int)(amount * 8 + .5f);
  if (!plain && (!side || n == 0))
    return false;

  bool label = false;
  int count = collect_fills(run, x, y, &label);
  if (!plain && !label)
    return false;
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
      setcell(ct, x, y, ' ', ATTR_DEFAULT, block.bg, 0);
    else
      setcell(ct, x, y, block.ch, block.fg, block.bg, 0);

    /* Even a sliver rounded to zero can put blended ink in the background.
     * An opposite edge still needs the paper from before this fit. */
    if (count == 1 && side && n < 8) {
      c->edge_side = side;
      c->eighths = n;
      /* A solid cell keeps only its background color. */
      c->paper_fg = block.fg != block.bg && paper_fg;
      c->blended_ink = block.fg == block.bg || n == 0 || amount < n / 8.f;
      c->original_rgb = c->blended_ink ? run->fills[0].color : paper;
    }
  }
  return true;
}

static void paint_edge(struct Clayterm *ct, const PaintRun *run, int x, int y,
                       EdgeSide side, float amount, uint32_t ink) {
  if (!run || !fit_cell(ct, run, x, y, side, amount))
    edge_cell(ct, x, y, side, amount, ink);
}

static void render_rect_cov(struct Clayterm *ct, Clay_BoundingBox b,
                            uint32_t fill, const PaintRun *run) {
  float l = b.x, r = b.x + b.width;
  float t = b.y, btm = b.y + b.height;

  /* floor==trunc and ceil==trunc+frac for the non-negative coords Clay emits,
   * so we avoid libm. xi0/yi0 = ceil (first fully-covered), xi1/yi1 = floor. */
  int xi0 = (int)l + (l > (float)(int)l ? 1 : 0);
  int yi0 = (int)t + (t > (float)(int)t ? 1 : 0);
  int xi1 = (int)r;
  int yi1 = (int)btm;

  for (int y = yi0; y < yi1; y++) /* interior */
    for (int x = xi0; x < xi1; x++)
      setcell(ct, x, y, ' ', ATTR_DEFAULT, fill, 0);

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
      paint_edge(ct, run, x, yi0 - 1, EDGE_TOP, tf, fill);
    if (bf > 0.0f)
      paint_edge(ct, run, x, yi1, EDGE_BOTTOM, bf, fill);
  }
  for (int y = yi0; y < yi1; y++) {
    if (lf > 0.0f)
      paint_edge(ct, run, xi0 - 1, y, EDGE_LEFT, lf, fill);
    if (rf > 0.0f)
      paint_edge(ct, run, xi1, y, EDGE_RIGHT, rf, fill);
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

/* Adjust the paint command before both text_covers and render_text read it.
 * The layout and hit-test bounds stay where Clay placed them. */
static void place_label(struct Clayterm *ct, const Clay_RenderCommand *box,
                        Clay_RenderCommand *line) {
  Clay_BoundingBox b = box->boundingBox;
  int left = (int)__builtin_ceilf(b.x);
  int right = (int)(b.x + b.width);
  int y = cell_edge(line->boundingBox.y);
  if ((left == b.x && right == b.x + b.width) || y < b.y ||
      y + 1 > b.y + b.height)
    return;

  int x = cell_edge(line->boundingBox.x);
  Clay_StringSlice text = line->renderData.text.stringContents;
  int width = text_width(text.chars, text.length);
  if (width > right - left || x < cell_edge(b.x) ||
      x + width > cell_edge(b.x + b.width))
    return;
  int shift = x < left ? 1 : x + width > right ? -1 : 0;
  if (!shift)
    return;

  /* Adjacent paint commands need not be parent and child. */
  Clay_LayoutElement *parent = Clay__GetHashMapItem(box->id)->layoutElement;
  if (!parent || parent->isTextElement || parent->children.length != 1)
    return;
  Clay_LayoutElement *child =
      &ct->clay->layoutElements.internalArray[parent->children.elements[0]];
  if (child->isTextElement && child->textConfig.userData == line->userData)
    line->boundingBox.x = x + shift;
}

static bool begin_paint_run(struct Clayterm *ct, PaintRun *run,
                            Clay_RenderCommand *first,
                            const Clay_RenderCommand *limit) {
  run->first = first;
  run->end = first + 1;
  int count = 1;
  for (Clay_RenderCommand *p = first + 1; p < limit; p++) {
    if (p->commandType == CLAY_RENDER_COMMAND_TYPE_TEXT) {
      place_label(ct, run->end - 1, p);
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

/* The underline a text without its own keeps in a glyph cell: a thin border
 * line painted there (renderer-spec 7.15), the way an omitted bg keeps the
 * cell background, and never another text's underline. A thin top line's
 * overline is kept even under a text with its own underline. 0 when the cell
 * keeps neither. */
static uint32_t kept_underline(struct Clayterm *ct, int x, int y, uint32_t ul) {
  if (x < 0 || x >= ct->w || y < 0 || y >= ct->h)
    return 0;
  const Cell *c = cell_at(ct, ct->frames.current->cells, x, y);
  uint32_t kept = c->ul & UL_OVERLINE;
  if (ul == 0 && (c->fg & ATTR_UNDERLINE) && (c->ul & UL_THIN))
    kept |= c->ul;
  return kept;
}

/* A later glyph can displace the lead of a wide character. Clear
 * earlier paint in its second cell so it cannot look like a later glyph. */
static void cover_tail(struct Clayterm *ct, int x, int y, uint32_t bg) {
  if (setcell(ct, x + 1, y, ' ', ATTR_DEFAULT, BG_KEEP, 0) && !(bg & BG_KEEP))
    graphics_painted(&ct->graphics, x + 1, y, true);
}

static void render_text(struct Clayterm *ct, int x0, int y0,
                        Clay_RenderCommand *cmd) {
  CaretState *caret = &ct->frames.current->caret;
  Clay_TextRenderData *t = &cmd->renderData.text;
  /* userData points at this text's TextStyle in FrameContext.text_styles,
   * resolved by the runlist walk. The scratch outlives the render pass within
   * reduce(). Missing userData is a wire-format violation. */
  const TextStyle *style = (const TextStyle *)cmd->userData;
  if (style == NULL) {
    __builtin_trap();
  }
  uint32_t bg = style->bg;
  uint32_t link = style->link;
  if (link)
    ct->frames.current->has_links = true;
  uint32_t ul = style->ul;
  uint32_t fg = color(t->textColor);

  /* text attrs are packed into the alpha channel by reduce() */
  uint32_t attrs = ((uint32_t)(uint8_t)t->textColor.a) << 24;
  fg |= attrs;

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
        uint32_t kept = kept_underline(ct, x, y0, ul);
        if (setcell(ct, x, y0, cp,
                    (kept & ~UL_OVERLINE) ? fg | ATTR_UNDERLINE : fg,
                    ATTR_DEFAULT, link)) {
          cell_at(ct, ct->frames.current->cells, x, y0)->ul = ul | kept;
          cover_tail(ct, x, y0, ATTR_DEFAULT);
        }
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
      uint32_t kept = kept_underline(ct, x, y0, ul);
      last_x =
          setcell(ct, x, y0, cp,
                  (kept & ~UL_OVERLINE) ? fg | ATTR_UNDERLINE : fg, bg, link)
              ? x
              : -1;
      if (last_x >= 0) {
        cell_at(ct, ct->frames.current->cells, x, y0)->ul = ul | kept;
        if (cw == 2)
          cover_tail(ct, x, y0, bg);
      }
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

  /* corners — rounded when corner radius > 0. Drawn only when both adjacent
   * sides are enabled; a terminal cell holds a single fg/bg, so top corners
   * take the top side attributes and bottom corners take the bottom side
   * attributes (deterministic approximation of CSS split corners). */
  uint32_t tl = b->cornerRadius.topLeft > 0 ? 0x256d : 0x250c;
  uint32_t tr = b->cornerRadius.topRight > 0 ? 0x256e : 0x2510;
  uint32_t bl = b->cornerRadius.bottomLeft > 0 ? 0x2570 : 0x2514;
  uint32_t br = b->cornerRadius.bottomRight > 0 ? 0x256f : 0x2518;

  if (top && left)
    setcell(ct, x0, y0, tl, top_fg, top_bg, 0);
  if (top && right)
    setcell(ct, x1 - 1, y0, tr, top_fg, top_bg, 0);
  if (bot && left)
    setcell(ct, x0, y1 - 1, bl, bot_fg, bot_bg, 0);
  if (bot && right)
    setcell(ct, x1 - 1, y1 - 1, br, bot_fg, bot_bg, 0);

  /* horizontal edges */
  if (top)
    for (int x = x0 + left; x < x1 - right; x++)
      setcell(ct, x, y0, 0x2500, top_fg, top_bg, 0);
  if (bot)
    for (int x = x0 + left; x < x1 - right; x++)
      setcell(ct, x, y1 - 1, 0x2500, bot_fg, bot_bg, 0);

  /* vertical edges — excluding joined corner cells owned by top/bottom */
  if (left)
    for (int y = y0 + top; y < y1 - bot; y++)
      setcell(ct, x0, y, 0x2502, left_fg, left_bg, 0);
  if (right)
    for (int y = y0 + top; y < y1 - bot; y++)
      setcell(ct, x1 - 1, y, 0x2502, right_fg, right_bg, 0);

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

static Clay_Color unpack_terminal_color(uint32_t c) {
  return (Clay_Color){
      .r = -1,
      .g = (c & ATTR_PALETTE) ? (float)(c & 0xff) : -1,
      .b = 0,
      .a = 255,
  };
}

static Clay_Color unpack_color(uint32_t c) {
  return (Clay_Color){
      .r = (float)((c >> 16) & 0xff),
      .g = (float)((c >> 8) & 0xff),
      .b = (float)(c & 0xff),
      .a = (float)((c >> 24) & 0xff),
  };
}

/* ── Color resolution (renderer-spec 8.5) ─────────────────────────── */

static const ColorValue ROOT_COLOR = {
    .word = CLAYTERM_COLOR_SYMBOLIC | CLAYTERM_COLOR_FG_DEFAULT,
    .symbolic = true,
};

/* A packed color word as written, with currentcolor replaced by `current`,
 * the directive's own color. */
static ColorValue wire_color(uint32_t word, bool symbolic, ColorValue current) {
  if (symbolic && (word & CLAYTERM_COLOR_CURRENT))
    return current;
  return (ColorValue){.word = word, .symbolic = symbolic};
}

/* Resolve a color for a foreground (bg == 0) or background (bg != 0) field.
 * Palette entries and same-field default keywords stay terminal-themed; a
 * cross-field default keyword takes the probed theme color, or the field's
 * own default until the theme reports it. sRGB passes through. */
static ColorValue resolve_field(struct Clayterm *ct, ColorValue c, int bg) {
  if (!c.symbolic)
    return c;
  if (c.word & CLAYTERM_COLOR_PALETTE)
    return (ColorValue){.word = ATTR_DEFAULT | ATTR_PALETTE | (c.word & 0xff),
                        .symbolic = true};
  int names_bg = (c.word & CLAYTERM_COLOR_BG_DEFAULT) != 0;
  uint32_t probed = names_bg ? ct->theme_bg : ct->theme_fg;
  if (names_bg != (bg != 0) && (probed & CLAYTERM_THEME_KNOWN))
    return (ColorValue){.word = 0xff000000u | (probed & COLOR_MASK),
                        .symbolic = false};
  return (ColorValue){.word = ATTR_DEFAULT, .symbolic = true};
}

/* The cell word for a resolved color; alpha does not reach cells. */
static uint32_t cell_color(ColorValue c) {
  return c.symbolic ? c.word : c.word & COLOR_MASK;
}

/* Resolve a text or border attribute word to its cell word. Bit 31 marks a
 * symbolic word; an omitted background keeps BG_KEEP for setcell(). */
static uint32_t resolve_attr(struct Clayterm *ct, uint32_t word, int bg,
                             ColorValue current) {
  if (bg && word == BG_KEEP)
    return BG_KEEP;
  ColorValue c = wire_color(word & COLOR_MASK,
                            (word & CLAYTERM_COLOR_SYMBOLIC) != 0, current);
  return cell_color(resolve_field(ct, c, bg));
}

/* Resolve a text's underline word (renderer-spec 7.14) to its Cell.ul word.
 * currentcolor, the omitted color, resolves to the terminal's own underline
 * color, which follows the foreground. Both default keywords take the probed
 * theme color, or that default until the theme reports it. */
static uint32_t resolve_underline(struct Clayterm *ct, uint32_t word,
                                  uint32_t style) {
  if (style == 0)
    return 0;
  uint32_t c = word & ~UL_STYLE_MASK;
  uint32_t resolved = ATTR_DEFAULT;
  if (!(c & CLAYTERM_COLOR_SYMBOLIC)) {
    resolved = c & COLOR_MASK;
  } else if (c & CLAYTERM_COLOR_PALETTE) {
    resolved = ATTR_DEFAULT | ATTR_PALETTE | (c & 0xff);
  } else if (c & (CLAYTERM_COLOR_FG_DEFAULT | CLAYTERM_COLOR_BG_DEFAULT)) {
    uint32_t probed =
        (c & CLAYTERM_COLOR_BG_DEFAULT) ? ct->theme_bg : ct->theme_fg;
    if (probed & CLAYTERM_THEME_KNOWN)
      resolved = probed & COLOR_MASK;
  }
  return (style << UL_STYLE_SHIFT) | resolved;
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

int clayterm_size(int w, int h, int runlist_capacity) {
  if (w <= 0 || h <= 0 || runlist_capacity < 0 ||
      runlist_capacity > INT32_MAX / 4)
    return 0;
  int64_t cell_count = (int64_t)w * h;
  if (cell_count > INT32_MAX / (2 * sizeof(Cell) + OUT_BYTES_PER_CELL))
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
      graphics_paint_size(w, h) + clay_bytes;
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

  char *clay_mem = paint + graphics_paint_size(w, h);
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
                       ((mask & CLAYTERM_PROP_BORDER) ? 9 : 0) +
                       ((mask & CLAYTERM_PROP_CLIP) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_FLOATING) ? 7 : 0) +
                       ((mask & CLAYTERM_PROP_TRANSITION) ? 2 : 0) +
                       ((mask & CLAYTERM_PROP_CURSOR) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_THIN_BOTTOM) ? 1 : 0) +
                       ((mask & CLAYTERM_PROP_THIN_TOP) ? 1 : 0);
      if (props > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += props;
      break;
    }
    case CLAYTERM_OP_TEXT:
    case CLAYTERM_OP_LINKED_TEXT: {
      /* color, bg, cfg, caret, underline, then the string length */
      if (end - i < 6)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t bytes = buf[i + 5];
      i += 6;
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
  ColorValue *colors = context->open_colors;
  uint32_t color_depth = 0;
  uint32_t color_overflow = 0;
  uint32_t paint_count = 0;
  uint32_t text_count = 0;

  Clay_BeginLayout();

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

      ColorValue parent = color_depth ? colors[color_depth - 1] : ROOT_COLOR;
      ColorValue own = parent;
      if (mask & CLAYTERM_PROP_COLOR)
        own = wire_color(rd(buf, len, &i),
                         (mask & CLAYTERM_PROP_COLOR_SYMBOLIC) != 0, parent);
      if (color_depth < FRAME_ELEMENT_CAPACITY)
        colors[color_depth++] = own;
      else
        color_overflow++;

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
        ColorValue bg = resolve_field(
            ct, wire_color(word, (mask & CLAYTERM_PROP_BG_SYMBOLIC) != 0, own),
            1);
        decl.backgroundColor = bg.symbolic ? unpack_terminal_color(bg.word)
                                           : unpack_color(bg.word);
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
            paint->border[k] = resolve_attr(ct, rd(buf, len, &i), k & 1, own);
          paint->ul = 0;
          paint->overline = 0;
          decl.userData = paint;
        } else {
          i += 8;
          decl.border.width = (Clay_BorderWidth){0};
          report_element_capacity_exceeded(ct);
        }
      }

      if (mask & CLAYTERM_PROP_CLIP) {
        uint32_t cl = rd(buf, len, &i);
        decl.clip.horizontal = cl & 0xff;
        decl.clip.vertical = (cl >> 8) & 0xff;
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
      }

      uint32_t cursor = POINTER_SHAPE_COUNT;
      if (mask & CLAYTERM_PROP_CURSOR)
        cursor = rd(buf, len, &i);

      /* Thin top and bottom border lines (renderer-spec 7.15) ride the
       * element's paint slot, shared with its border. They resolve like border
       * colors, so currentcolor is the element's own foreground. The custom
       * config only makes Clay emit a command for an element that has no
       * background to carry them. */
      uint32_t thin_ul = 0;
      if (mask & CLAYTERM_PROP_THIN_BOTTOM) {
        uint32_t ul_word = rd(buf, len, &i);
        uint32_t ul_style = (ul_word & UL_STYLE_MASK) >> UL_STYLE_SHIFT;
        if (ul_style > UL_DASHED)
          ul_style = 0;
        if (ul_style)
          thin_ul = (ul_style << UL_STYLE_SHIFT) |
                    resolve_attr(ct, ul_word & ~UL_STYLE_MASK, 0, own);
      }
      int thin_top = (mask & CLAYTERM_PROP_THIN_TOP) != 0;
      uint32_t thin_top_fg =
          thin_top ? resolve_attr(ct, rd(buf, len, &i), 0, own) : 0;
      if (thin_ul || thin_top) {
        ElementPaint *paint = decl.userData;
        if (paint == NULL && paint_count < FRAME_ELEMENT_CAPACITY) {
          paint = &context->element_paints[paint_count++];
          for (int k = 0; k < 8; k++)
            paint->border[k] = 0;
          decl.userData = paint;
        }
        if (paint != NULL) {
          paint->ul = thin_ul;
          paint->overline = thin_top;
          paint->overline_fg = thin_top_fg;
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
          !(mask & (CLAYTERM_PROP_CLIP | CLAYTERM_PROP_CORNER_RADIUS |
                    CLAYTERM_PROP_BG_SYMBOLIC)))
        decl.userData = &ct->plain_paint;
      Clay__ConfigureOpenElement(decl);
      if (decl.floating.attachTo == CLAY_ATTACH_TO_NONE)
        paint_before(Clay__GetOpenLayoutElement(), container);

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
        caret->text = text;
        caret->byte_offset =
            utf8_bytes_for_cps(text.chars, caret_offset, text.length);
        caret->declared = true;
      }

      /* The fg word's bit 31 travels in the attrs byte. An omitted color
       * packs as currentcolor, which inherits. */
      uint32_t attrs = (cfg >> 24) & 0xff;
      ColorValue parent = color_depth ? colors[color_depth - 1] : ROOT_COLOR;
      ColorValue own =
          wire_color(col & COLOR_MASK, (attrs & 0x80) != 0, parent);
      ColorValue fg = resolve_field(ct, own, 0);

      /* An underline style without the underline attribute bit sets it, and
       * the bit alone means solid, so the two always agree in a cell. */
      uint32_t ul_style = (ul_word & UL_STYLE_MASK) >> UL_STYLE_SHIFT;
      if (ul_style > UL_DASHED)
        ul_style = 0;
      if (ul_style)
        attrs |= ATTR_UNDERLINE >> 24;
      else if (attrs & (ATTR_UNDERLINE >> 24))
        ul_style = UL_SOLID;

      /* Resolved bg, underline, and link reach render_text via userData. The
       * runlist keeps the bg and underline words unresolved for replay. */
      TextStyle *style = &context->text_styles[text_count++];
      style->bg = resolve_attr(ct, bg, 1, own);
      style->ul = resolve_underline(ct, ul_word, ul_style);
      style->link = link;

      Clay_TextElementConfig config = {0};
      config.userData = style;
      config.textColor = unpack_color(cell_color(fg));
      config.fontSize = cfg & 0xff;
      config.fontId = (cfg >> 8) & 0xff;
      config.wrapMode = (cfg >> 16) & 0xff;
      /* attrs byte -> alpha channel for render_text to extract; its top bit
       * is ATTR_DEFAULT for a terminal-themed resolved fg. */
      config.textColor.a = (float)((attrs & 0x7f) | (fg.symbolic ? 0x80 : 0));

      int elements = ct->clay->layoutElements.length;
      Clay__OpenTextElement(text, config);
      if (ct->clay->layoutElements.length > elements)
        paint_before(&ct->clay->layoutElements.internalArray[elements],
                     Clay__GetOpenLayoutElement());
      break;
    }

    case CLAYTERM_OP_GRAPHIC:
      if (ct->graphics.active && len - i >= CLAYTERM_GRAPHIC_WORDS)
        record_graphic(buf, i);
      i += CLAYTERM_GRAPHIC_WORDS;
      break;

    case CLAYTERM_OP_CLOSE_ELEMENT:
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

  return Clay_EndLayout(deltaTime);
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

/* Clay accumulates child offsets relative to their parent. Adding a child's
 * width to its absolute x can miss the next child's x by a float rounding
 * error. Index zero-gap siblings in Clay's idle traversal buffer after layout.
 * A positive index points right, a negative one down. Index 0 is the root. */
static int32_t *index_neighbors(Clay_Context *clay) {
  Clay_LayoutElement *elements = clay->layoutElements.internalArray;
  int32_t *next = clay->layoutElementChildrenBuffer.internalArray;
  memset(next, 0, clay->layoutElements.length * sizeof(*next));
  for (int i = 0; i < clay->layoutElements.length; i++) {
    Clay_LayoutElement *parent = &elements[i];
    if (parent->isTextElement || parent->config.layout.childGap)
      continue;
    bool row = parent->config.layout.layoutDirection == CLAY_LEFT_TO_RIGHT;
    for (int j = 1; j < parent->children.length; j++) {
      int a = parent->children.elements[j - 1];
      int b = parent->children.elements[j];
      if (!elements[a].isTextElement && !elements[b].isTextElement &&
          !elements[a].exiting && !elements[b].exiting)
        next[a] = row ? b : -b;
    }
  }
  return next;
}

/* Static siblings share an edge by construction, even if a negative
 * parent offset cancels most of the child offset. During transitions,
 * positions and sizes can move independently. Only reconcile roundoff
 * there, and never bridge half a pixel of motion. */
static float shared_edge(float end, float start, int cell_size,
                         bool transitioning) {
  if (!transitioning)
    return start;
  float delta = __builtin_fabsf(end - start);
  float error = FLT_EPSILON * (__builtin_fabsf(end) + __builtin_fabsf(start));
  return delta <= error && delta * cell_size < .5f ? start : end;
}

static PixelRect pixel_box(const struct Clayterm *ct, Clay_BoundingBox box,
                           const Clay_LayoutElementHashMapItem *owner,
                           const int32_t *neighbors) {
  int cw = ct->graphics.cell_w;
  int ch = ct->graphics.cell_h;
  int x = pixel_edge(box.x, cw);
  int y = pixel_edge(box.y, ch);
  float right = box.x + box.width, bottom = box.y + box.height;
  Clay_LayoutElement *elements = ct->clay->layoutElements.internalArray;
  /* A floating subtree can have a synthetic clip with no owning element. */
  int next = neighbors && owner && owner->generation > ct->clay->generation
                 ? neighbors[owner->layoutElement - elements]
                 : 0;
  if (next) {
    Clay_LayoutElement *sibling = &elements[next > 0 ? next : -next];
    Clay_LayoutElementHashMapItem *item = Clay__GetHashMapItem(sibling->id);
    if (item->layoutElement == sibling) {
      Clay_BoundingBox origin = item->boundingBox;
      bool transitioning = owner->layoutElement->config.transition.handler ||
                           sibling->config.transition.handler;
      if (next > 0)
        right = shared_edge(right, origin.x, cw, transitioning);
      else
        bottom = shared_edge(bottom, origin.y, ch, transitioning);
    }
  }
  return (PixelRect){x, y, pixel_edge(right, cw) - x,
                     pixel_edge(bottom, ch) - y};
}

static int graphic_offset(int32_t v, int32_t min) {
  const int32_t limit = 1 << 24;
  return v < min ? min : v > limit ? limit : v;
}

static void render_graphics(struct Clayterm *ct, uint32_t last,
                            const int32_t *neighbors) {
  Frame *frame = ct->frames.current;
  uint32_t i = last;
  do {
    i = frame->runlist[i + CLAYTERM_GRAPHIC_NEXT];
    const uint32_t *w = &frame->runlist[i];
    Clay_LayoutElementHashMapItem *owner =
        Clay__GetHashMapItem(w[CLAYTERM_GRAPHIC_PARENT]);
    PixelRect box = pixel_box(ct, owner->boundingBox, owner, neighbors);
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

static void draw_current_frame(struct Clayterm *ct,
                               Clay_RenderCommandArray cmds) {
  Frame *frame = ct->frames.current;
  CaretState *caret = &frame->caret;
  cells_fill(frame->cells, ct->w, ct->h, ' ', ATTR_DEFAULT, ATTR_DEFAULT);

  /* Without a layout, Clay's only command is its own error text, which
   * carries no userData. The error channel already reports the overflow. */
  if (!frame->layout_valid)
    return;
  const int32_t *neighbors = ct->graphics.active && ct->graphics.asset_bytes
                                 ? index_neighbors(ct->clay)
                                 : NULL;

  /* walk Clay render commands into back buffer */
  PaintRun run = {0};
  for (int32_t j = 0; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    Clay_BoundingBox box = cmd->boundingBox;
    int x0 = cell_edge(box.x);
    int y0 = cell_edge(box.y);
    int x1 = cell_edge(box.x + box.width);
    int y1 = cell_edge(box.y + box.height);

    switch (cmd->commandType) {
    case CLAY_RENDER_COMMAND_TYPE_RECTANGLE:
      if (fractional_box(ct, cmd)) {
        if ((!run.end || cmd >= run.end) &&
            !begin_paint_run(ct, &run, cmd, cmds.internalArray + cmds.length))
          return;
        run.at = cmd;
        render_rect_cov(ct, box,
                        color(cmd->renderData.rectangle.backgroundColor), &run);
      } else if (covers_whole_cell(box)) {
        Clay_Color bg = cmd->renderData.rectangle.backgroundColor;
        render_rect_cov(ct, box, color(bg), NULL);
        if (cmd->userData != &ct->plain_paint)
          render_thin_lines(ct, x0, x1, y0, y1, cmd->userData);
      } else
        render_rect(ct, x0, y0, x1, y1, cmd);
      break;
    case CLAY_RENDER_COMMAND_TYPE_CUSTOM:
      if (cmd->renderData.custom.customData == NULL) {
        render_graphics(ct, (uint32_t)(uintptr_t)cmd->userData, neighbors);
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
      PixelRect px = pixel_box(
          ct, box, neighbors ? Clay__GetHashMapItem(cmd->id) : NULL, neighbors);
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
