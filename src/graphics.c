/* graphics.c — bitmap assets and their placements (graphics-spec) */

#include "graphics.h"
#include "mem.h"
#include "wcwidth.h"

/* Depth bands, lowest first (graphics-spec 11). */
#define BAND_BELOW_BACKGROUNDS 0
#define BAND_BELOW_TEXT 1
#define BAND_TOP 2
#define GRAPHICS_BAND_LEVELS 2048

/* Images with z below this are drawn under non-default cell backgrounds. */
#define Z_BELOW_BACKGROUNDS (-1073741824)

#define CHUNK_BYTES 3072

/* ── Assets ───────────────────────────────────────────────────────── */

static uint32_t asset_size(const Asset *a) {
  return align8(sizeof(Asset)) + align8(a->length);
}

static Asset *asset_next(Asset *a) {
  return (Asset *)((char *)a + asset_size(a));
}

#define EACH_ASSET(g, a)                                                       \
  for (Asset *a = (Asset *)(g)->assets; (char *)a < (g)->assets_end;           \
       a = asset_next(a))

static Asset *asset_find(Graphics *g, uint32_t id) {
  EACH_ASSET(g, a) {
    if (a->id == id && !a->removed)
      return a;
  }
  return NULL;
}

int assets_rebase(Graphics *g, uint32_t base) {
  uint32_t used = (uint32_t)(g->assets_end - g->assets);
  if (used == 0) {
    g->assets = g->assets_end = (char *)(uintptr_t)base;
    return 1;
  }
  if (base <= (uint32_t)(uintptr_t)g->assets)
    return 1;
  if (!memory_reserve((uint64_t)base + used))
    return 0;
  char *moved = (char *)(uintptr_t)base;
  memmove(moved, g->assets, used);
  g->assets = moved;
  g->assets_end = moved + used;
  return 1;
}

int asset_add(Graphics *g, uint32_t id, double width, double height,
              uint32_t encoding, uint32_t length) {
  if (length > g->asset_limit - g->asset_bytes)
    return 0;
  uint64_t size =
      (uint64_t)align8(sizeof(Asset)) + (((uint64_t)length + 7) & ~7ull);
  if (!memory_reserve((uint64_t)(uintptr_t)g->assets_end + size))
    return -1;
  double decoded = width * height * 4;
  bool fits = decoded <= GRAPHICS_TERMINAL_BYTES;
  Asset *a = (Asset *)g->assets_end;
  *a = (Asset){
      .id = id,
      .width = fits ? (uint32_t)width : 0,
      .height = fits ? (uint32_t)height : 0,
      .encoding = encoding,
      .length = length,
      .decoded = fits ? (uint32_t)decoded : UINT32_MAX,
  };
  g->assets_end += size;
  g->asset_bytes += length;
  return 1;
}

char *asset_data(Graphics *g, uint32_t id) {
  Asset *a = asset_find(g, id);
  return a ? (char *)a + align8(sizeof(Asset)) : NULL;
}

/* Close the gap between two assets, moving everything from `from` down. */
static void assets_close_gap(Graphics *g, char *to, char *from) {
  memmove(to, from, (size_t)(g->assets_end - from));
  g->assets_end -= from - to;
}

void asset_remove(Graphics *g, uint32_t id) {
  Asset *a = asset_find(g, id);
  if (a == NULL)
    return;
  char *end = (char *)asset_next(a);
  g->asset_bytes -= a->length;
  a->removed = true;
  a->length = 0;
  assets_close_gap(g, a->resident ? (char *)asset_next(a) : (char *)a, end);
}

/* ── Frame state ──────────────────────────────────────────────────── */

void graphics_init(Graphics *g) {
  g->shown = &g->lists[0];
  g->next = &g->lists[1];
}

uint32_t graphics_paint_size(int cols, int rows) {
  return align8((uint32_t)cols * (uint32_t)rows * sizeof(CellPaint));
}

void graphics_resize(Graphics *g, int cols, int rows, char *paint) {
  g->cols = cols;
  g->rows = rows;
  g->paint = (CellPaint *)paint;
  g->stale = true;
}

void graphics_set_cell_size(Graphics *g, int w, int h) {
  if (w == g->cell_w && h == g->cell_h)
    return;
  g->cell_w = w;
  g->cell_h = h;
  g->stale = true;
}

void graphics_begin(Graphics *g, bool draws) {
  g->active = draws && g->supported && g->cell_w > 0 && g->cell_h > 0;
  g->drawn_count = 0;
  g->piece_count = 0;
  g->capacity_exceeded = false;
  g->asset_missing = false;
}

/* ── Drawing ──────────────────────────────────────────────────────── */

static int min_int(int a, int b) { return a < b ? a : b; }
static int max_int(int a, int b) { return a > b ? a : b; }

static PixelRect intersect(PixelRect a, PixelRect b) {
  int x = max_int(a.x, b.x);
  int y = max_int(a.y, b.y);
  return (PixelRect){x, y, min_int(a.x + a.w, b.x + b.w) - x,
                     min_int(a.y + a.h, b.y + b.h) - y};
}

/* Draw `source` at the top left of `target`, or cover it with copies, adding
 * a piece for each copy that shows inside `clip`. Returns 0 when the frame has
 * no room for them. */
static int add_pieces(Graphics *g, PixelRect source, PixelRect target,
                      bool repeat, PixelRect clip) {
  if (source.w <= 0 || source.h <= 0)
    return 1;
  if (!repeat) {
    target.w = min_int(target.w, source.w);
    target.h = min_int(target.h, source.h);
  }
  PixelRect visible = intersect(target, clip);
  if (visible.w <= 0 || visible.h <= 0)
    return 1;
  int left = visible.x - (visible.x - target.x) % source.w;
  int top = visible.y - (visible.y - target.y) % source.h;
  for (int y = top; y < visible.y + visible.h; y += source.h) {
    for (int x = left; x < visible.x + visible.w; x += source.w) {
      if (g->piece_count == GRAPHICS_MAX_PLACEMENTS)
        return 0;
      PixelRect part =
          intersect((PixelRect){x, y, source.w, source.h}, visible);
      g->pieces[g->piece_count++] = (Piece){
          part.x,
          part.y,
          part.w,
          part.h,
          source.x + part.x - x,
          source.y + part.y - y,
      };
    }
  }
  return 1;
}

/* Fit two opposite corners into `size`, cropping both in proportion. */
static void fit_corners(int size, int *start, int *end) {
  int64_t both = (int64_t)*start + *end;
  if (both <= size)
    return;
  *start = (int)(((int64_t)size * *start + both / 2) / both);
  *end = size - *start;
}

static int add_sliced(Graphics *g, const Graphic *graphic, PixelRect clip) {
  PixelRect s = graphic->source;
  PixelRect t = graphic->target;
  PixelInsets cut = graphic->slice;
  if (t.w <= 0 || t.h <= 0)
    return 1;

  PixelInsets in = cut;
  fit_corners(t.w, &in.left, &in.right);
  fit_corners(t.h, &in.top, &in.bottom);

  int source_x[3] = {s.x, s.x + cut.left, s.x + s.w - in.right};
  int source_y[3] = {s.y, s.y + cut.top, s.y + s.h - in.bottom};
  int source_w[3] = {in.left, s.w - cut.left - cut.right, in.right};
  int source_h[3] = {in.top, s.h - cut.top - cut.bottom, in.bottom};
  int target_x[3] = {t.x, t.x + in.left, t.x + t.w - in.right};
  int target_y[3] = {t.y, t.y + in.top, t.y + t.h - in.bottom};
  int target_w[3] = {in.left, t.w - in.left - in.right, in.right};
  int target_h[3] = {in.top, t.h - in.top - in.bottom, in.bottom};

  bool repeat = graphic->flags & GRAPHIC_FLAG_REPEAT;
  for (int row = 0; row < 3; row++) {
    for (int col = 0; col < 3; col++) {
      if (row == 1 && col == 1 && !(graphic->flags & GRAPHIC_FLAG_FILL))
        continue;
      if (!add_pieces(g,
                      (PixelRect){source_x[col], source_y[row], source_w[col],
                                  source_h[row]},
                      (PixelRect){target_x[col], target_y[row], target_w[col],
                                  target_h[row]},
                      repeat, clip))
        return 0;
    }
  }
  return 1;
}

/* The cells a piece touches, as a rectangle of cells. */
static PixelRect piece_cells(const Graphics *g, const Piece *p) {
  int x = p->x / g->cell_w;
  int y = p->y / g->cell_h;
  return (PixelRect){x, y, (p->x + p->w - 1) / g->cell_w - x + 1,
                     (p->y + p->h - 1) / g->cell_h - y + 1};
}

/* The depth band that puts a graphic over what a cell already shows. */
static int band_over(const Graphics *g, const Cell *cells, int x, int y) {
  const Cell *c = &cells[y * g->cols + x];
  const uint32_t lines = ATTR_UNDERLINE | ATTR_STRIKEOUT;
  if (c->ch != ' ' || (c->fg & lines) || c->ul)
    return BAND_TOP;
  int band = c->bg == ATTR_DEFAULT && !(c->fg & ATTR_REVERSE)
                 ? BAND_BELOW_BACKGROUNDS
                 : BAND_BELOW_TEXT;
  /* A wide glyph occupies the cell after its own. */
  if (x > 0 && wcwidth(c[-1].ch) > 1)
    return BAND_TOP;
  return band;
}

static bool inside_asset(const Asset *a, const Graphic *graphic) {
  if (a->decoded == UINT32_MAX)
    return true;
  PixelRect s = graphic->source;
  PixelInsets cut = graphic->slice;
  return s.x >= 0 && s.y >= 0 && s.w > 0 && s.h > 0 &&
         (int64_t)s.x + s.w <= a->width && (int64_t)s.y + s.h <= a->height &&
         cut.left >= 0 && cut.right >= 0 && cut.top >= 0 && cut.bottom >= 0 &&
         (int64_t)cut.left + cut.right <= s.w &&
         (int64_t)cut.top + cut.bottom <= s.h;
}

void graphics_draw(Graphics *g, const Graphic *graphic, PixelRect clip,
                   const Cell *cells) {
  Asset *a = asset_find(g, graphic->asset);
  if (a == NULL || !inside_asset(a, graphic)) {
    g->asset_missing = true;
    return;
  }
  clip = intersect(clip,
                   (PixelRect){0, 0, g->cols * g->cell_w, g->rows * g->cell_h});
  int first = g->piece_count;
  int fits = graphic->flags & GRAPHIC_FLAG_SLICE
                 ? add_sliced(g, graphic, clip)
                 : add_pieces(g, graphic->source, graphic->target,
                              graphic->flags & GRAPHIC_FLAG_REPEAT, clip);
  if (!fits) {
    g->piece_count = first;
    g->capacity_exceeded = true;
    return;
  }
  if (g->piece_count == first)
    return;
  if (g->drawn_count == 0)
    memset(g->paint, 0, graphics_paint_size(g->cols, g->rows));

  int level = 0;
  for (int i = first; i < g->piece_count; i++) {
    PixelRect r = piece_cells(g, &g->pieces[i]);
    for (int y = r.y; y < r.y + r.h; y++) {
      for (int x = r.x; x < r.x + r.w; x++) {
        int base = band_over(g, cells, x, y) * GRAPHICS_BAND_LEVELS;
        level = max_int(level, max_int(base, g->paint[y * g->cols + x].level));
      }
    }
  }
  level++;
  for (int i = first; i < g->piece_count; i++) {
    PixelRect r = piece_cells(g, &g->pieces[i]);
    for (int y = r.y; y < r.y + r.h; y++)
      for (int x = r.x; x < r.x + r.w; x++)
        g->paint[y * g->cols + x].level = (uint16_t)level;
  }
  g->drawn[g->drawn_count++] = (DrawnGraphic){
      .asset = graphic->asset,
      .first = first,
      .count = g->piece_count - first,
      .level = (uint16_t)level,
  };
}

__attribute__((noinline)) void graphics_record_paint(Graphics *g, int x, int y,
                                                     bool bg) {
  if (x < 0 || x >= g->cols || y < 0 || y >= g->rows)
    return;
  CellPaint *paint = &g->paint[y * g->cols + x];
  paint->glyph = (uint16_t)g->drawn_count;
  if (bg)
    paint->bg = (uint16_t)g->drawn_count;
}

/* ── Planning ─────────────────────────────────────────────────────── */

static int32_t level_z(int level) {
  int band = level / GRAPHICS_BAND_LEVELS;
  int z = level % GRAPHICS_BAND_LEVELS;
  if (band == BAND_BELOW_BACKGROUNDS)
    return Z_BELOW_BACKGROUNDS - GRAPHICS_BAND_LEVELS + z;
  return band == BAND_BELOW_TEXT ? z - GRAPHICS_BAND_LEVELS : z;
}

/* Whether content painted after graphic `index` hides it at a cell that its
 * depth would leave it showing through. */
static bool is_hole(const Graphics *g, int index, const Cell *cells,
                    uint32_t default_bg, int x, int y) {
  const CellPaint *paint = &g->paint[y * g->cols + x];
  bool later_bg = paint->bg > index;
  switch (g->drawn[index].level / GRAPHICS_BAND_LEVELS) {
  case BAND_BELOW_BACKGROUNDS: {
    /* Terminals treat a background equal to their default as the default. */
    uint32_t bg = cells[y * g->cols + x].bg;
    return later_bg && (bg == ATTR_DEFAULT || bg == default_bg);
  }
  case BAND_BELOW_TEXT:
    return later_bg;
  default:
    return later_bg || paint->glyph > index;
  }
}

static int add_placement(Graphics *g, const DrawnGraphic *d, PixelRect r,
                         const Piece *p, int row) {
  PlacementList *list = g->next;
  if (list->count == GRAPHICS_MAX_PLACEMENTS)
    return 0;
  list->items[list->count++] = (Placement){
      .image = d->asset,
      .z = level_z(d->level),
      .row = r.y / g->cell_h + row,
      .col = r.x / g->cell_w + 1,
      .dx = r.x % g->cell_w,
      .dy = r.y % g->cell_h,
      .w = r.w,
      .h = r.h,
      .sx = p->sx + r.x - p->x,
      .sy = p->sy + r.y - p->y,
      .send = true,
  };
  return 1;
}

/* Place a piece around its holes. Rows of cells with the same holes share one
 * band of placements. */
static int place_piece(Graphics *g, int index, const Piece *p,
                       const Cell *cells, uint32_t default_bg, int row) {
  PixelRect area = piece_cells(g, p);
  PixelRect piece = {p->x, p->y, p->w, p->h};
#define HOLE(x, y) is_hole(g, index, cells, default_bg, (x), (y))
  for (int top = area.y; top < area.y + area.h;) {
    int bottom = top + 1;
    for (; bottom < area.y + area.h; bottom++) {
      int x = area.x;
      while (x < area.x + area.w && HOLE(x, bottom) == HOLE(x, top))
        x++;
      if (x < area.x + area.w)
        break;
    }
    for (int x = area.x; x < area.x + area.w;) {
      if (HOLE(x, top)) {
        x++;
        continue;
      }
      int left = x;
      while (x < area.x + area.w && !HOLE(x, top))
        x++;
      PixelRect run =
          intersect(piece, (PixelRect){left * g->cell_w, top * g->cell_h,
                                       (x - left) * g->cell_w,
                                       (bottom - top) * g->cell_h});
      if (!add_placement(g, &g->drawn[index], run, p, row))
        return 0;
    }
    top = bottom;
  }
#undef HOLE
  return 1;
}

/* Decide which images the terminal holds after this frame, deleting the ones
 * drawn longest ago while they pass the limit (graphics-spec 5.1). */
static void plan_images(Graphics *g) {
  uint64_t total = 0;
  EACH_ASSET(g, a) {
    a->resident_next = a->drawn || (g->active && a->resident && !a->removed);
    if (a->resident_next)
      total += a->decoded;
  }
  while (total > GRAPHICS_TERMINAL_BYTES) {
    Asset *oldest = NULL;
    EACH_ASSET(g, a) {
      if (a->resident_next && !a->drawn &&
          (oldest == NULL || a->last_drawn < oldest->last_drawn))
        oldest = a;
    }
    if (oldest == NULL)
      break;
    oldest->resident_next = false;
    total -= oldest->decoded;
  }
}

#define BIT_GET(set, i) ((set)[(i) / 32] >> ((i) % 32) & 1u)
#define BIT_SET(set, i) ((set)[(i) / 32] |= 1u << ((i) % 32))

static bool same_place(const Placement *a, const Placement *b) {
  return a->image == b->image && a->z == b->z && a->row == b->row &&
         a->col == b->col && a->dx == b->dx && a->dy == b->dy && a->w == b->w &&
         a->h == b->h && a->sx == b->sx && a->sy == b->sy;
}

/* Take over the ids of shown placements: first those that did not change, then
 * any other of the same image, which the terminal moves in place. */
static void plan_ids(Graphics *g) {
  const PlacementList *shown = g->shown;
  PlacementList *next = g->next;
  uint32_t claimed[GRAPHICS_MAX_PLACEMENTS / 32] = {0};
  uint32_t used[GRAPHICS_MAX_IDS / 32 + 1] = {0};
  for (int i = 0; i < shown->count; i++)
    BIT_SET(used, shown->items[i].id);

  for (int pass = 0; pass < 2; pass++) {
    int from = 0;
    for (int i = 0; i < next->count; i++) {
      Placement *p = &next->items[i];
      if (p->id)
        continue;
      for (int k = 0; k < shown->count; k++) {
        int j = (from + k) % shown->count;
        const Placement *old = &shown->items[j];
        if (BIT_GET(claimed, j) ||
            (pass == 0 ? !same_place(p, old) : p->image != old->image))
          continue;
        BIT_SET(claimed, j);
        p->id = old->id;
        p->send = pass == 1 || g->stale;
        from = j + 1;
        break;
      }
    }
  }

  uint32_t id = 1;
  for (int i = 0; i < next->count; i++) {
    if (next->items[i].id)
      continue;
    while (BIT_GET(used, id))
      id++;
    next->items[i].id = id++;
  }

  for (int i = 0; i < GRAPHICS_MAX_PLACEMENTS / 32; i++)
    g->dropped[i] = ~claimed[i];
}

void graphics_plan(Graphics *g, const Cell *cells, int row,
                   uint32_t default_bg) {
  PlacementList *next = g->next;
  next->count = 0;
  EACH_ASSET(g, a) { a->drawn = false; }

  uint64_t drawn_bytes = 0;
  for (int i = 0; i < g->drawn_count; i++) {
    const DrawnGraphic *d = &g->drawn[i];
    int start = next->count;
    int fits = 1;
    for (int k = 0; fits && k < d->count; k++)
      fits =
          place_piece(g, i, &g->pieces[d->first + k], cells, default_bg, row);
    Asset *a = asset_find(g, d->asset);
    if (fits && next->count > start && !a->drawn) {
      fits = drawn_bytes + a->decoded <= GRAPHICS_TERMINAL_BYTES;
      if (fits) {
        drawn_bytes += a->decoded;
        a->drawn = true;
      }
    }
    if (!fits) {
      next->count = start;
      g->capacity_exceeded = true;
    }
  }
  plan_images(g);
  plan_ids(g);
}

/* ── Output ───────────────────────────────────────────────────────── */

static void write_key(Buffer *out, const char *key, int value) {
  buf_str(out, key);
  buf_num(out, value);
}

static void write_id(Buffer *out, const char *key, uint32_t id) {
  char digits[10];
  int n = 0;
  do {
    digits[sizeof digits - ++n] = (char)('0' + id % 10);
    id /= 10;
  } while (id);
  buf_str(out, key);
  buf_put(out, digits + sizeof digits - n, n);
}

static void write_base64(Buffer *out, const uint8_t *bytes, uint32_t length) {
  static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                               "abcdefghijklmnopqrstuvwxyz0123456789+/";
  char text[CHUNK_BYTES / 3 * 4];
  int n = 0;
  for (uint32_t i = 0; i < length; i += 3) {
    uint32_t left = length - i;
    uint32_t v = (uint32_t)bytes[i] << 16;
    if (left > 1)
      v |= (uint32_t)bytes[i + 1] << 8;
    if (left > 2)
      v |= bytes[i + 2];
    text[n++] = digits[v >> 18];
    text[n++] = digits[v >> 12 & 63];
    text[n++] = left > 1 ? digits[v >> 6 & 63] : '=';
    text[n++] = left > 2 ? digits[v & 63] : '=';
  }
  buf_put(out, text, n);
}

static void write_upload(Buffer *out, const Asset *a) {
  const uint8_t *bytes = (const uint8_t *)a + align8(sizeof(Asset));
  uint32_t at = 0;
  do {
    uint32_t left = a->length - at;
    uint32_t n = left < CHUNK_BYTES ? left : CHUNK_BYTES;
    if (at == 0) {
      write_id(out, "\x1b_Ga=t,i=", a->id);
      if (a->encoding == ASSET_PNG) {
        buf_str(out, ",f=100");
      } else {
        write_key(out, ",f=32,s=", (int)a->width);
        write_key(out, ",v=", (int)a->height);
        if (a->encoding == ASSET_DEFLATE)
          buf_str(out, ",o=z");
      }
      buf_str(out, ",q=2,m=");
    } else {
      buf_str(out, "\x1b_Gq=2,m=");
    }
    buf_str(out, n < left ? "1;" : "0;");
    write_base64(out, bytes + at, n);
    buf_str(out, "\x1b\\");
    at += n;
  } while (at < a->length);
}

void graphics_write_uploads(Graphics *g, Buffer *out) {
  EACH_ASSET(g, a) {
    if (a->drawn && !a->resident)
      write_upload(out, a);
  }
}

static void write_placement(Buffer *out, const Placement *p) {
  buf_str(out, "\x1b[");
  buf_num(out, p->row);
  buf_put(out, ";", 1);
  buf_num(out, p->col);
  write_id(out, "H\x1b_Ga=p,i=", p->image);
  write_key(out, ",p=", (int)p->id);
  if (p->sx)
    write_key(out, ",x=", p->sx);
  if (p->sy)
    write_key(out, ",y=", p->sy);
  write_key(out, ",w=", p->w);
  write_key(out, ",h=", p->h);
  if (p->dx)
    write_key(out, ",X=", p->dx);
  if (p->dy)
    write_key(out, ",Y=", p->dy);
  write_key(out, ",z=", p->z);
  buf_str(out, ",C=1,q=2\x1b\\");
}

static bool stays_resident(Graphics *g, uint32_t id) {
  EACH_ASSET(g, a) {
    if (a->id == id)
      return a->resident_next;
  }
  return false;
}

void graphics_write_placements(Graphics *g, Buffer *out) {
  for (int i = 0; i < g->next->count; i++) {
    if (g->next->items[i].send)
      write_placement(out, &g->next->items[i]);
  }
  /* Deleting an image deletes its placements. */
  for (int i = 0; i < g->shown->count; i++) {
    const Placement *p = &g->shown->items[i];
    if (!BIT_GET(g->dropped, i) || !stays_resident(g, p->image))
      continue;
    write_id(out, "\x1b_Ga=d,d=i,i=", p->image);
    write_key(out, ",p=", (int)p->id);
    buf_str(out, ",q=2\x1b\\");
  }
  EACH_ASSET(g, a) {
    if (a->resident && !a->resident_next) {
      write_id(out, "\x1b_Ga=d,d=I,i=", a->id);
      buf_str(out, ",q=2\x1b\\");
    }
  }
}

void graphics_commit(Graphics *g) {
  PlacementList *shown = g->next;
  g->next = g->shown;
  g->shown = shown;
  g->stale = false;
  g->frame++;
  for (Asset *a = (Asset *)g->assets; (char *)a < g->assets_end;) {
    a->resident = a->resident_next;
    if (a->drawn)
      a->last_drawn = g->frame;
    if (a->removed && !a->resident)
      assets_close_gap(g, (char *)a, (char *)asset_next(a));
    else
      a = asset_next(a);
  }
}
