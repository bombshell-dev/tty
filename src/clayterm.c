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
 *   error_count, error_type, error_message_length, error_message_ptr
 *                   — per-render Clay error accessors
 */

#include "clayterm.h"
#include "transitions.h"
#include "../clay/clay.h"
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
#define CLAYTERM_ERR_IMAGE_NOT_FOUND 11
#define CLAYTERM_ERR_IMAGE_PLACEMENTS_EXCEEDED 12
#define CLAYTERM_ERR_IMAGE_PLACEMENT_COLLISION 13

#define CLAYTERM_STR_(x) #x
#define CLAYTERM_STR(x) CLAYTERM_STR_(x)

struct Clayterm {
  int w, h;
  uint32_t runlist_capacity;
  FrameContext frames;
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
  /* Output capacity reserved for graphics on top of the per-cell budget
   * (Graphics Specification §5.6); fixed at init by the pool size. */
  int64_t graphics_out;
  /* The graphics substrate's dimension-independent carve (Graphics
   * Specification §5.1): registry, pixel pool, placements tables, and
   * pending-deletion queue. Survives resize. */
  struct Graphics *gfx;
};

/* 128 bytes per cell: ~84 bytes worst-case for CUP + SGR sequences, plus up
 * to 4 (base SMP char) + 8×4 (combining marks) = 36 bytes of cluster text. */
#define OUT_BYTES_PER_CELL 128

/* Fixed per-frame slack on top of the per-cell budget, for output emitted
 * once per frame rather than per cell: the BSU/ESU synchronized-output pair
 * and one OSC 22 pointer shape. Keeps them from being dropped on tiny grids
 * where the per-cell budget alone is tight. */
#define OUT_FRAME_OVERHEAD 64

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

/* ── Cell buffer ops ──────────────────────────────────────────────── */

static Cell *cell_at(struct Clayterm *ct, Cell *buf, int x, int y) {
  return &buf[y * ct->w + x];
}

static int setcell(struct Clayterm *ct, int x, int y, uint32_t ch, uint32_t fg,
                   uint32_t bg) {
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
  c->ch = ch;
  c->fg = fg;
  if (!(bg & BG_KEEP)) {
    c->bg = bg;
  }
  for (int i = 0; i < CELL_MAX_COMBINING; i++)
    c->combining[i] = 0;
  return 1;
}

/* Surface a COMBINING_MARKS_EXCEEDED error once per frame. */
static void report_combining_exceeded(struct Clayterm *ct) {
  Frame *frame = ct->frames.current;
  if (frame->combining_exceeded)
    return;
  frame->combining_exceeded = true;
  if (frame->error_count >= FRAME_MAX_ERRORS)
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

static void emit_attr(struct Clayterm *ct, uint32_t fg, uint32_t bg) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;
  if (fg == frame->emission.lastfg && bg == frame->emission.lastbg)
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
    buf_str(out, "\x1b[4m");
  if (fg & ATTR_BLINK)
    buf_str(out, "\x1b[5m");
  if (fg & ATTR_REVERSE)
    buf_str(out, "\x1b[7m");
  if (fg & ATTR_STRIKEOUT)
    buf_str(out, "\x1b[9m");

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

/**
 * Diff the current frame's cells against the last frame and emit changed cells
 * using absolute CUP positioning (\x1b[row;colH). Unchanged cells are
 * skipped, making this efficient for subsequent frames where most of
 * the screen is static. Derived from termbox2 tb_present.
 */
static void present_cups(struct Clayterm *ct, int row) {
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

  /* Graphics Specification §9.2.6 phases 0–2: queued deletions, stale
   * deletions, and transmissions precede the cell writes. Graphics bytes
   * are frame content, so they sit inside the synchronized update. */
  graphics_emit_before_cells(ct);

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

      if (cell_cmp(back, front)) {
        emit_attr(ct, back->fg, back->bg);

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
        }
      }
      x += w;
    }
  }

  /* §9.2.6 phase 4: placements after the cells they overwrite. Their CUPs
   * move the cursor, so a caret-less frame restores it to where the cell
   * writes left it (Graphics Specification §10.6); a caret below does the
   * same for caret frames. */
  bool show_caret = caret->declared && caret->placed;
  graphics_emit_placements(ct, row);
  if (ct->gfx->emitted_placements && !show_caret &&
      frame->emission.lastx >= 0 && frame->emission.lasty >= 0)
    emit_cursor(ct, frame->emission.lastx + 1, frame->emission.lasty, row);

  /* Show a declared caret once its cell is resolved. Otherwise, hide the
   * cursor if the renderer previously showed it. */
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
    if (y > 0)
      buf_put(out, "\n", 1);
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

      emit_attr(ct, back->fg, back->bg);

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
        }
      }
      x += w;
    }
  }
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

static void render_rect(struct Clayterm *ct, int x0, int y0, int x1, int y1,
                        Clay_RectangleRenderData *r) {
  uint32_t bg = color(r->backgroundColor);
  for (int y = y0; y < y1; y++)
    for (int x = x0; x < x1; x++)
      setcell(ct, x, y, ' ', ATTR_DEFAULT, bg);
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
  uint32_t bg = (uint32_t)(uintptr_t)cmd->userData;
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
        setcell(ct, x, y0, cp, fg, ATTR_DEFAULT);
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
      last_x = setcell(ct, x, y0, cp, fg, bg) ? x : -1;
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
   * userData points at eight cell words in FrameContext.border_colors: fg/bg
   * pairs in top, right, bottom, left order, resolved by the runlist walk.
   * Fallback between shared and side values happens on the TypeScript side.
   * The scratch outlives the render pass within reduce(). Missing userData is
   * a wire-format violation.
   */
  const uint32_t *s = (const uint32_t *)cmd->userData;
  if (s == NULL) {
    __builtin_trap();
  }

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
    setcell(ct, x0, y0, tl, top_fg, top_bg);
  if (top && right)
    setcell(ct, x1 - 1, y0, tr, top_fg, top_bg);
  if (bot && left)
    setcell(ct, x0, y1 - 1, bl, bot_fg, bot_bg);
  if (bot && right)
    setcell(ct, x1 - 1, y1 - 1, br, bot_fg, bot_bg);

  /* horizontal edges */
  if (top)
    for (int x = x0 + left; x < x1 - right; x++)
      setcell(ct, x, y0, 0x2500, top_fg, top_bg);
  if (bot)
    for (int x = x0 + left; x < x1 - right; x++)
      setcell(ct, x, y1 - 1, 0x2500, bot_fg, bot_bg);

  /* vertical edges — excluding joined corner cells owned by top/bottom */
  if (left)
    for (int y = y0 + top; y < y1 - bot; y++)
      setcell(ct, x0, y, 0x2502, left_fg, left_bg);
  if (right)
    for (int y = y0 + top; y < y1 - bot; y++)
      setcell(ct, x1 - 1, y, 0x2502, right_fg, right_bg);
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
  int64_t elems = (int64_t)w * h * 2;
  if (elems < 2048)
    elems = 2048;
  if (elems > FRAME_ELEMENT_CAPACITY)
    elems = FRAME_ELEMENT_CAPACITY;
  Clay_SetMaxElementCount((int)elems);
  Clay_SetMaxMeasureTextCacheWordCount((int)elems * 2);
}

int clayterm_size(int w, int h, int runlist_capacity, int pool_bytes) {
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
  int64_t size = persistent_size((uint32_t)runlist_capacity) +
                 2 * ((cell_count * sizeof(Cell) + 7) & ~7LL) +
                 ((cell_count * OUT_BYTES_PER_CELL + OUT_FRAME_OVERHEAD +
                   graphics_output_bytes(pool_bytes) + 7) &
                  ~7LL) +
                 clay_bytes;
  return size <= INT32_MAX ? (int)size : 0;
}

static void clay_error(Clay_ErrorData err) {
  struct Clayterm *ct = (struct Clayterm *)err.userData;
  if (ct->frames.current->error_count < FRAME_MAX_ERRORS) {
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
  if (frame->error_count >= FRAME_MAX_ERRORS)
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

struct Clayterm *clayterm_init(void *mem, int w, int h, int runlist_capacity,
                               struct Graphics *gfx) {
  struct Clayterm *ct = (struct Clayterm *)mem;
  *ct = (struct Clayterm){0};
  ct->runlist_capacity = (uint32_t)runlist_capacity;
  ct->gfx = gfx;
  ct->graphics_out = graphics_output_bytes((int)gfx->pool_bytes);
  ct->colors = 256; /* §7.1 baseline until the host pushes evidence */
  char *base = (char *)ct + align8(sizeof(struct Clayterm));
  frame_context_init(&ct->frames, base, ct->runlist_capacity);
  clayterm_resize(ct, w, h);
  return ct;
}

/* Rebuild viewport storage without resetting instance state such as
 * capabilities, retained directives, and emitted terminal state. */
void clayterm_resize(struct Clayterm *ct, int w, int h) {
  /* Graphics Specification §10.5: free placed images' terminal-side data
   * before the placements record goes with the rest of the diff state. */
  if (ct->clay) {
    graphics_resize(ct);
    Clay_SetCurrentContext(ct->clay);
  }
  set_clay_capacity(w, h);
  int cell_count = w * h;
  uint32_t cell_bytes = align8((uint32_t)cell_count * sizeof(Cell));
  int out_capacity = cell_count * OUT_BYTES_PER_CELL + OUT_FRAME_OVERHEAD +
                     (int)ct->graphics_out;
  uint32_t out_bytes = align8((uint32_t)out_capacity);
  char *base = (char *)ct + persistent_size(ct->runlist_capacity);

  ct->w = w;
  ct->h = h;
  ct->frames.frames[0].cells = (Cell *)base;
  ct->frames.frames[1].cells = (Cell *)(base + cell_bytes);
  ct->frames.output = (Buffer){base + cell_bytes * 2, 0, out_capacity};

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

  char *clay_mem = base + cell_bytes * 2 + out_bytes;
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
                       ((mask & CLAYTERM_PROP_CURSOR) ? 1 : 0);
      if (props > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += props;
      break;
    }
    case CLAYTERM_OP_TEXT: {
      if (end - i < 5)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t bytes = buf[i + 4];
      i += 5;
      uint32_t words = bytes / 4 + (bytes % 4 != 0);
      if (words > end - i)
        return CLAYTERM_REDUCE_INVALID;
      i += words;
      break;
    }
    case CLAYTERM_OP_CLOSE_ELEMENT:
      break;
    case CLAYTERM_OP_IMG: {
      /* [id_len][id][image][cfg][2 axes × 3][alt_len][alt][bg?] */
      if (i == end)
        return CLAYTERM_REDUCE_INVALID;
      uint32_t bytes = buf[i++];
      uint32_t words = bytes / 4 + (bytes % 4 != 0);
      if (words > end - i || end - i - words < 9)
        return CLAYTERM_REDUCE_INVALID;
      i += words;
      uint32_t cfg = buf[i + 1];
      if (cfg & ~(0xffu | CLAYTERM_IMG_BG | CLAYTERM_IMG_BG_SYMBOLIC))
        return CLAYTERM_REDUCE_INVALID;
      i += 8;
      uint32_t alt = buf[i++];
      uint32_t alt_words = alt / 4 + (alt % 4 != 0);
      uint32_t bg = (cfg & CLAYTERM_IMG_BG) ? 1 : 0;
      if (alt_words > end - i || bg > end - i - alt_words)
        return CLAYTERM_REDUCE_INVALID;
      i += alt_words + bg;
      break;
    }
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

/* The first cell whose center lies at or past a layout edge (renderer-spec
 * 7.11), so an element draws on exactly the cells the hit test gives it. */
static int cell_edge(float v) { return (int)__builtin_ceilf(v - 0.5f); }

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

/* ── Image element (Graphics Specification §7.1) ──────────────────── */

/* Rectangle userData for a pixel-tier img: Clay emits an element's
 * background rect after its custom command, so the custom handler paints
 * the background itself, under the art, and the rect is skipped. */
static const char IMG_PAINTS_OWN_BG = 0;

/* OP_IMG wire layout (packed by ops.ts):
 *   [opcode][id_len][id bytes padded][image u32, 0 = omitted]
 *   [variant u8 | CLAYTERM_IMG_* flags][width axis 3 words]
 *   [height axis 3 words][alt_len][alt bytes padded][bg word when flagged] */
struct ImgOp {
  char *id_chars;
  uint32_t id_len;
  uint32_t image_id;
  uint8_t variant;
  uint32_t flags;
  uint32_t bg;
  char *alt_chars;
  uint32_t alt_len;
  Clay_SizingAxis waxis;
  Clay_SizingAxis haxis;
};

static void decode_img_op(uint32_t *buf, uint32_t len, uint32_t *i,
                          struct ImgOp *o) {
  o->id_len = rd(buf, len, i);
  o->id_chars = (char *)&buf[*i];
  *i += (o->id_len + 3) / 4;

  o->image_id = rd(buf, len, i);
  uint32_t cfg = rd(buf, len, i);
  o->variant = cfg & 0xff;
  o->flags = cfg & ~0xffu;

  o->waxis = decode_axis(buf, len, i);
  o->haxis = decode_axis(buf, len, i);

  o->alt_len = rd(buf, len, i);
  o->alt_chars = (char *)&buf[*i];
  *i += (o->alt_len + 3) / 4;

  o->bg = (o->flags & CLAYTERM_IMG_BG) ? rd(buf, len, i) : 0;
}

/* The img element's resolved blank-state background: BG_KEEP when none is
 * declared, otherwise the cell word open({ bg }) would paint. */
static uint32_t img_bg(struct Clayterm *ct, const struct ImgOp *o,
                       ColorValue current) {
  if (!(o->flags & CLAYTERM_IMG_BG))
    return BG_KEEP;
  ColorValue bg = resolve_field(
      ct,
      wire_color(o->bg, (o->flags & CLAYTERM_IMG_BG_SYMBOLIC) != 0, current),
      1);
  return cell_color(bg);
}

static int img_msg_copy(char *dst, int n, const char *s) {
  while (*s != 0 && n < FRAME_ERROR_MESSAGE - 1)
    dst[n++] = *s++;
  return n;
}

/* Image errors name the element (§13), so their text is composed into the
 * frame's message storage. No stdio in freestanding wasm. */
static void report_img_error(struct Clayterm *ct, int code,
                             const struct ImgOp *o) {
  Frame *frame = ct->frames.current;
  if (frame->error_count >= FRAME_MAX_ERRORS)
    return;
  char *msg = frame->error_text[frame->error_count];
  int n = img_msg_copy(msg, 0, "image element '");
  for (uint32_t k = 0; k < o->id_len && n < FRAME_ERROR_MESSAGE - 1; k++)
    msg[n++] = o->id_chars[k];
  n = img_msg_copy(msg, n, "'");
  if (code == CLAYTERM_ERR_IMAGE_NOT_FOUND) {
    n = img_msg_copy(msg, n, " references unknown registry id ");
    char dec[10];
    int m = 0;
    uint32_t v = o->image_id;
    do {
      dec[m++] = (char)('0' + (v % 10));
      v /= 10;
    } while (v > 0);
    for (int k = m - 1; k >= 0 && n < FRAME_ERROR_MESSAGE - 1; k--)
      msg[n++] = dec[k];
  } else if (code == CLAYTERM_ERR_IMAGE_PLACEMENTS_EXCEEDED) {
    n = img_msg_copy(msg, n, " exceeds placement table capacity");
  } else {
    n = img_msg_copy(msg, n, " placement id collision");
  }
  frame->errors[frame->error_count++] = (Clay_ErrorData){
      .errorType = (Clay_ErrorType)code,
      .errorText = {.isStaticallyAllocated = false, .length = n, .chars = msg},
      .userData = ct,
  };
}

/* Expand the img directive into its Clay element (§15 transfer note): a
 * balanced open/close pair; the alt tier adds a wrapped text child, the
 * pixel tiers attach the op's runlist address as customData for the
 * render-command walk. Tier resolution here reads only inputs stable within
 * a frame (variant, omission, registry liveness, evidence, line mode); the
 * demotions that need layout or clip state happen in the walk and keep the
 * painted footprint (§8.5), so the sizing decided here stays valid. */
static void decode_img_element(struct Clayterm *ct, uint32_t *buf, uint32_t len,
                               uint32_t *i, uint32_t offset, ColorValue current,
                               int mode) {
  struct ImgOp o;
  decode_img_op(buf, len, i, &o);

  struct ImageEntry *entry =
      o.image_id != 0 ? graphics_entry(ct->gfx, o.image_id) : NULL;
  uint8_t tier = graphics_resolve_tier(ct, o.image_id, o.variant, mode);
  if (o.image_id != 0 && (entry == NULL || !entry->live)) {
    report_img_error(ct, CLAYTERM_ERR_IMAGE_NOT_FOUND, &o);
    tier = IMG_TIER_ALT;
  }

  Clay_ElementId eid = {0};
  int open_depth = ct->clay->openLayoutElementStack.length;
  if (o.id_len > 0) {
    Clay_String str = {.length = (int32_t)o.id_len, .chars = o.id_chars};
    eid = Clay__HashString(str, 0);
    Clay__OpenElementWithId(eid);
  } else {
    Clay__OpenElement();
  }
  int opened = ct->clay->openLayoutElementStack.length > open_depth;
  record_open(ct, opened ? eid : (Clay_ElementId){0}, offset);

  if (opened) {
    Clay_ElementDeclaration decl = {0};
    decl.layout.sizing.width = o.waxis;
    decl.layout.sizing.height = o.haxis;
    if (tier != IMG_TIER_ALT && entry != NULL) {
      /* fit() resolves to the intrinsic cell size under the half-row pixel
       * convention (§8.3): W columns × ceil(H/2) rows */
      if (o.waxis.type == CLAY__SIZING_TYPE_FIT) {
        decl.layout.sizing.width.type = CLAY__SIZING_TYPE_FIXED;
        decl.layout.sizing.width.size.minMax.min = (float)entry->width;
        decl.layout.sizing.width.size.minMax.max = (float)entry->width;
      }
      if (o.haxis.type == CLAY__SIZING_TYPE_FIT) {
        float rows = (float)((entry->height + 1) / 2);
        decl.layout.sizing.height.type = CLAY__SIZING_TYPE_FIXED;
        decl.layout.sizing.height.size.minMax.min = rows;
        decl.layout.sizing.height.size.minMax.max = rows;
      }
    }
    uint32_t bg = img_bg(ct, &o, current);
    if (bg != BG_KEEP) {
      /* Clay skips a=0 rectangles; cells cannot be transparent, so a
       * declared bg always paints */
      decl.backgroundColor =
          (bg & ATTR_DEFAULT) ? unpack_terminal_color(bg) : unpack_color(bg);
      decl.backgroundColor.a = 255;
    }
    if (tier == IMG_TIER_ALT) {
      /* the box clips its own alt-text child at the box height (§9.4) */
      decl.clip.vertical = 1;
    } else {
      decl.custom.customData = (void *)&buf[offset / 4];
      decl.userData = (void *)&IMG_PAINTS_OWN_BG;
    }
    Clay__ConfigureOpenElement(decl);

    if (tier == IMG_TIER_ALT) {
      /* unstyled alt text inherits the foreground like text() (§9.4) */
      ColorValue fg = resolve_field(ct, current, 0);
      Clay_String alt = {.length = (int32_t)o.alt_len, .chars = o.alt_chars};
      Clay_TextElementConfig config = {0};
      config.userData = (void *)(uintptr_t)BG_KEEP;
      config.textColor = unpack_color(cell_color(fg));
      config.textColor.a = fg.symbolic ? 0x80 : 0;
      config.wrapMode = CLAY_TEXT_WRAP_WORDS;
      Clay__OpenTextElement(alt, config);
    }
  }
  Clay__CloseElement();
  record_close(ct, *i * 4);
}

/* The render-command walk's img handler: demotions first (containment §8.5,
 * collision §9.2.1, capacity §5.4 — each keeps the footprint), then the
 * kitty record or the ascii art. customData is the op's runlist address;
 * the declared bg rides the command's backgroundColor, already resolved. */
static void render_custom_img(struct Clayterm *ct, Clay_CustomRenderData *r,
                              int x0, int y0, int x1, int y1, int mode) {
  Frame *frame = ct->frames.current;
  struct ImgOp o;
  uint32_t oi = 1; /* skip the opcode word */
  decode_img_op((uint32_t *)r->customData, 0, &oi, &o);

  struct ImageEntry *entry =
      o.image_id != 0 ? graphics_entry(ct->gfx, o.image_id) : NULL;
  uint8_t tier = graphics_resolve_tier(ct, o.image_id, o.variant, mode);
  if (entry == NULL || !entry->live)
    return; /* the alt tier never reaches CUSTOM (no custom config) */

  if (r->backgroundColor.a > 0)
    render_rect(
        ct, x0, y0, x1, y1,
        &(Clay_RectangleRenderData){.backgroundColor = r->backgroundColor});

  struct ImagePlacement fp = graphics_contain_fit(x0, y0, x1 - x0, y1 - y0,
                                                  entry->width, entry->height);
  if (fp.w <= 0 || fp.h <= 0)
    return; /* an empty footprint paints nothing (§8.2) */

  if (tier == IMG_TIER_KITTY && frame->clip.enabled) {
    /* containment gate (§8.5): the terminal cannot clip a placement */
    ClipRect c = frame->clip.active;
    if (fp.x < c.x || fp.y < c.y || fp.x + fp.w > c.x + c.w ||
        fp.y + fp.h > c.y + c.h)
      tier = IMG_TIER_ASCII;
  }
  uint32_t pid = 0;
  if (tier == IMG_TIER_KITTY) {
    pid = graphics_placement_id(o.id_chars, o.id_len, o.image_id);
    if (graphics_placement_collision(ct, pid)) {
      report_img_error(ct, CLAYTERM_ERR_IMAGE_PLACEMENT_COLLISION, &o);
      tier = IMG_TIER_ASCII;
    }
  }
  if (tier == IMG_TIER_KITTY) {
    struct ImagePlacement *p =
        graphics_add_placement(ct, o.image_id, pid, entry->data_version);
    if (p == NULL) {
      report_img_error(ct, CLAYTERM_ERR_IMAGE_PLACEMENTS_EXCEEDED, &o);
      tier = IMG_TIER_ASCII;
    } else {
      p->x = fp.x;
      p->y = fp.y;
      p->w = fp.w;
      p->h = fp.h;
      p->blank_bg =
          r->backgroundColor.a > 0 ? color(r->backgroundColor) : BG_KEEP;
    }
  }
  if (tier == IMG_TIER_ASCII)
    graphics_paint_ascii(ct, entry, &fp);
}

static Clay_RenderCommandArray
execute_current_runlist(struct Clayterm *ct, float deltaTime, int mode) {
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
  uint32_t border_count = 0;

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
        if (border_count < FRAME_ELEMENT_CAPACITY) {
          uint32_t *sides = context->border_colors[border_count++];
          for (int k = 0; k < 8; k++)
            sides[k] = resolve_attr(ct, rd(buf, len, &i), k & 1, own);
          decl.userData = sides;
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

      if (!opened)
        break;
      Clay__ConfigureOpenElement(decl);

      if (cursor < POINTER_SHAPE_COUNT && (ct->caps & RENDER_CAP_POINTER_SHAPE))
        Clay_OnHover(cursor_hover, (void *)(uintptr_t)cursor);
      break;
    }

    case CLAYTERM_OP_TEXT: {
      uint32_t col = rd(buf, len, &i);
      uint32_t bg = rd(buf, len, &i);
      uint32_t cfg = rd(buf, len, &i);
      uint32_t caret_offset = rd(buf, len, &i);
      uint32_t str_len = rd(buf, len, &i);
      uint32_t str_words = (str_len + 3) / 4;
      char *str_chars = (char *)&buf[i];
      i += str_words;
      Clay_String text = {.isStaticallyAllocated = false,
                          .length = (int32_t)str_len,
                          .chars = str_chars};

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

      Clay_TextElementConfig config = {0};
      config.userData = (void *)(uintptr_t)resolve_attr(ct, bg, 1, own);
      config.textColor = unpack_color(cell_color(fg));
      config.fontSize = cfg & 0xff;
      config.fontId = (cfg >> 8) & 0xff;
      config.wrapMode = (cfg >> 16) & 0xff;
      /* attrs byte -> alpha channel for render_text to extract; its top bit
       * is ATTR_DEFAULT for a terminal-themed resolved fg. */
      config.textColor.a = (float)((attrs & 0x7f) | (fg.symbolic ? 0x80 : 0));

      Clay__OpenTextElement(text, config);
      break;
    }

    case CLAYTERM_OP_IMG:
      decode_img_element(ct, buf, len, &i, offset,
                         color_depth ? colors[color_depth - 1] : ROOT_COLOR,
                         mode);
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
    for (int i = 0; i < ids.length; i++) {
      Clay_String id = ids.internalArray[i].stringId;
      if (!id.length)
        continue;
      if (frame->pointer_count == FRAME_ELEMENT_CAPACITY) {
        report_element_capacity_exceeded(ct);
        break;
      }
      frame->pointer_ids[frame->pointer_count++] = id;
    }
  }
}

static void draw_current_frame(struct Clayterm *ct,
                               Clay_RenderCommandArray cmds, int mode) {
  Frame *frame = ct->frames.current;
  CaretState *caret = &frame->caret;
  cells_fill(frame->cells, ct->w, ct->h, ' ', ATTR_DEFAULT, ATTR_DEFAULT);

  /* walk Clay render commands into back buffer */
  for (int32_t j = 0; j < cmds.length; j++) {
    Clay_RenderCommand *cmd = Clay_RenderCommandArray_Get(&cmds, j);
    Clay_BoundingBox box = cmd->boundingBox;
    int x0 = cell_edge(box.x);
    int y0 = cell_edge(box.y);
    int x1 = cell_edge(box.x + box.width);
    int y1 = cell_edge(box.y + box.height);

    switch (cmd->commandType) {
    case CLAY_RENDER_COMMAND_TYPE_RECTANGLE:
      if (cmd->userData == &IMG_PAINTS_OWN_BG)
        break;
      render_rect(ct, x0, y0, x1, y1, &cmd->renderData.rectangle);
      break;
    case CLAY_RENDER_COMMAND_TYPE_TEXT:
      render_text(ct, x0, y0, cmd);
      break;
    case CLAY_RENDER_COMMAND_TYPE_BORDER:
      render_border(ct, x0, y0, x1, y1, cmd);
      break;
    case CLAY_RENDER_COMMAND_TYPE_CUSTOM:
      render_custom_img(ct, &cmd->renderData.custom, x0, y0, x1, y1, mode);
      break;
    case CLAY_RENDER_COMMAND_TYPE_SCISSOR_START: {
      /* intersect the child box with the current active rect (if any) */
      int nx0 = x0, ny0 = y0, nx1 = x1, ny1 = y1;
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
      }
      int nw = nx1 - nx0;
      int nh = ny1 - ny0;
      if (nw < 0)
        nw = 0;
      if (nh < 0)
        nh = 0;
      if (frame->clip.depth < FRAME_CLIP_STACK_MAX) {
        ClipRect r = {nx0, ny0, nw, nh};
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

static void write_current_frame(struct Clayterm *ct, int mode, int row) {
  Frame *frame = ct->frames.current;
  Buffer *out = &frame->context->output;

  /* A tier change forces a complete redraw (color-encoding-spec CI-5):
   * zeroing the diff baseline makes every cell diff as changed. */
  frame->color_tier = resolve_tier(ct);
  if (frame->color_tier != ct->frames.previous->color_tier)
    cells_fill(ct->frames.previous->cells, ct->w, ct->h, 0, 0, 0);

  /* Graphics Specification §10.3: pixel-tier coverage asserts its blanks
   * over whatever the walk drew. Line mode caps the ladder at ascii (§12),
   * records no placements, and leaves the placements tables and queue for
   * the next cursor-mode render. */
  graphics_cover(ct);
  if (mode == 1) {
    present_lines(ct);
  } else {
    present_cups(ct, row);
    graphics_frame_end(ct->gfx);
  }

  if ((ct->caps & RENDER_CAP_POINTER_SHAPE) &&
      frame->hover_shape != frame->pointer_shape) {
    frame->pointer_shape = frame->hover_shape;
    buf_str(out, "\x1b]22;");
    buf_str(out, POINTER_SHAPES[frame->pointer_shape]);
    buf_str(out, "\x1b\\");
  }
}

int reduce(struct Clayterm *ct, uint32_t *buf, int len, int mode, int row,
           float deltaTime, float px, float py, int pointer) {

  // set up the current frame's runlist
  int status = prepare_current_frame(ct, buf, len);
  if (status != CLAYTERM_REDUCE_OK)
    return status;

  // run directives to receive render commands
  ct->gfx->emitted_placements = 0;
  graphics_frame_begin(ct->gfx);
  Clay_RenderCommandArray commands =
      execute_current_runlist(ct, deltaTime, mode);

  // compute final book keeping
  commit_current_frame(ct, px, py, pointer);

  // draw the cells for this frame
  draw_current_frame(ct, commands, mode);

  // perform diff and copy any changes to output buffer
  write_current_frame(ct, mode, row);

  /* Unreachable by the §5.6 sizing; a truncated frame must never reach the
   * terminal, so report it rather than return partial bytes. */
  if (ct->frames.output.overflow)
    return CLAYTERM_REDUCE_OUTPUT;

  // render complete, current becomes previous
  frame_context_swap_frames(&ct->frames);

  return CLAYTERM_REDUCE_OK;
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

void measure(int ret, int txt) {
  /* Read Clay_StringSlice from txt address.
   * Clay_StringSlice layout: { int32_t length, const char *chars, ... }
   * We only need length and chars. */
  int32_t slen = *(int32_t *)txt;
  const char *chars = *(const char **)(txt + 4);

  int w = 0;
  const char *p = chars;
  int rem = slen;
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

  /* Write Clay_Dimensions { float width, float height } to ret */
  float *dims = (float *)ret;
  dims[0] = (float)w;
  dims[1] = 1.0f;
}
