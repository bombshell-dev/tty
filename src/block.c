/* block.c — fit visible fills to one terminal cell (renderer-spec 7.11) */

#include "block.h"
#include <stdbool.h>

typedef struct {
  uint32_t ch;
  Rect mask; /* part of the cell drawn in the foreground color */
} Shape;

/* Swapping colors turns left and lower blocks into right and upper blocks.
 * Each pair gives a left and lower block of the same size. Table order
 * breaks ties. */
static const Shape shapes[] = {
    {0x258f, {0, 0, .125f, 1}}, {0x2581, {0, .875f, 1, 1}},
    {0x258e, {0, 0, .25f, 1}},  {0x2582, {0, .75f, 1, 1}},
    {0x258d, {0, 0, .375f, 1}}, {0x2583, {0, .625f, 1, 1}},
    {0x258c, {0, 0, .5f, 1}},   {0x2584, {0, .5f, 1, 1}},
    {0x258b, {0, 0, .625f, 1}}, {0x2585, {0, .375f, 1, 1}},
    {0x258a, {0, 0, .75f, 1}},  {0x2586, {0, .25f, 1, 1}},
    {0x2589, {0, 0, .875f, 1}}, {0x2587, {0, .125f, 1, 1}},
    {0x2598, {0, 0, .5f, .5f}}, {0x259d, {.5f, 0, 1, .5f}},
    {0x2596, {0, .5f, .5f, 1}}, {0x2597, {.5f, .5f, 1, 1}},
};

static float area(Rect r) {
  if (r.x1 <= r.x0 || r.y1 <= r.y0)
    return 0;
  return (r.x1 - r.x0) * (r.y1 - r.y0);
}

static Rect block_intersect(Rect a, Rect b) {
  return (Rect){a.x0 > b.x0 ? a.x0 : b.x0, a.y0 > b.y0 ? a.y0 : b.y0,
                a.x1 < b.x1 ? a.x1 : b.x1, a.y1 < b.y1 ? a.y1 : b.y1};
}

enum { SHAPE_COUNT = sizeof shapes / sizeof shapes[0] };

/* Area-weighted RGB differences from paper. Subtract the sum inside each
 * mask from the total to get the sum outside. */
typedef struct {
  const Shape *masks;
  int count;
  float total[3], inside[SHAPE_COUNT][3];
} Coverage;

static void add_region(Coverage *c, Rect tile, uint32_t ink, uint32_t paper) {
  float difference[3], size = area(tile);
  for (int j = 0; j < 3; j++) {
    difference[j] =
        (int)((ink >> (8 * j)) & 255) - (int)((paper >> (8 * j)) & 255);
    c->total[j] += size * difference[j];
  }
  for (int i = 0; i < c->count; i++) {
    float a = area(block_intersect(tile, c->masks[i].mask));
    for (int j = 0; j < 3; j++)
      c->inside[i][j] += a * difference[j];
  }
}

static Rect transpose(Rect r) { return (Rect){r.y0, r.x0, r.y1, r.x1}; }

typedef enum { ROWS, COLUMNS } Sweep;

/* The next horizontal and vertical boundaries enclose a solid tile.
 * The last fill containing its top left point supplies its color. */
static Fill tile_at(const Fill *fills, int count, float x, float y,
                    uint32_t paper, Sweep axis) {
  Fill tile = {{x, y, 1, 1}, paper};
  for (int i = 0; i < count; i++) {
    Rect r = fills[i].bounds;
    if (axis == COLUMNS)
      r = transpose(r);
    if (r.y1 <= y)
      continue;
    float bottom = r.y0 > y ? r.y0 : r.y1;
    if (bottom < tile.bounds.y1)
      tile.bounds.y1 = bottom;
    if (r.y0 > y || r.x1 <= x)
      continue;
    float right = r.x0 > x ? r.x0 : r.x1;
    if (right < tile.bounds.x1)
      tile.bounds.x1 = right;
    if (r.x0 <= x)
      tile.color = fills[i].color;
  }
  return tile;
}

/* Locate the first band of paper between painted strips. The row pass
 * also collects colors. The column pass can stop at the first gap. */
static float sweep(const Fill *fills, int count, uint32_t paper, Sweep axis,
                   Coverage *c) {
  float last = 0, gap = 0;
  for (float y = 0, bottom; y < 1; y = bottom) {
    bool painted = false;
    for (float x = 0; x < 1;) {
      Fill tile = tile_at(fills, count, x, y, paper, axis);
      x = tile.bounds.x1;
      bottom = tile.bounds.y1;
      if (tile.color == paper)
        continue;
      painted = true;
      if (axis == COLUMNS)
        break;
      add_region(c, tile.bounds, tile.color, paper);
    }
    if (painted) {
      if (!gap && last > 0 && y > last)
        gap = (y + last) * .5f;
      if (axis == COLUMNS && gap)
        break;
      last = bottom;
    }
  }
  return gap;
}

/* The best color on either side of a mask is its mean. Minimize squared
 * error by maximizing sum² / area. Leave the side containing a gap on paper. */
static Block choose(const Coverage *c, uint32_t paper, float row, float col) {
  float best = -1;
  Block result = {0};
  for (int i = 0; i < c->count; i++) {
    /* A row gap breaks ties from the top, a column gap from the left. */
    int k = row ? c->count - 1 - i : i;
    Rect mask = c->masks[k].mask;
    if (row && mask.x1 - mask.x0 != 1)
      continue;
    if (col && mask.y1 - mask.y0 != 1)
      continue;
    float size = area(mask), score = 0;
    float fg_score = 0, bg_score = 0;
    uint32_t fg = 0, bg = 0;
    for (int j = 0; j < 3; j++) {
      float a = c->inside[k][j], b = c->total[j] - a;
      float inside = a * a / size, outside = b * b / (1 - size);
      score += inside + outside;
      fg_score += inside;
      bg_score += outside;
      float origin = (paper >> (8 * j)) & 255;
      fg |= (uint32_t)(origin + a / size + .5f) << (8 * j);
      bg |= (uint32_t)(origin + b / (1 - size) + .5f) << (8 * j);
    }
    if (row || col) {
      /* At a boundary either side can show paper. Keep the better ink,
       * preferring the top (background) or left (foreground) on a tie. */
      bool paper_fg = row ? mask.y0 < row : mask.x1 > col;
      if ((row && mask.y0 == row) || (col && mask.x1 == col))
        paper_fg = row ? fg_score <= bg_score : fg_score < bg_score;
      if (paper_fg) {
        fg = paper;
        score = bg_score;
      } else {
        bg = paper;
        score = fg_score;
      }
    }
    if (score > best) {
      best = score;
      result = (Block){c->masks[k].ch, fg, bg};
    }
  }
  return result;
}

static int nearest_eighth(float amount) {
  int n = (int)(amount * 8 + .5f);
  return n < 1 ? 1 : n > 7 ? 7 : n;
}

/* The top two fills suffice when they cover opposite sides of the cell.
 * The last fill determines where the seam falls, even in an overlap. */
bool fit_seam(const Fill *fills, int count, Block *block) {
  if (count < 2)
    return false;
  Fill front = fills[count - 1], back = fills[count - 2];
  Rect a = front.bounds, b = back.bounds;
  bool column = a.y0 == 0 && a.y1 == 1;
  if (!column) {
    a = transpose(a);
    b = transpose(b);
  }
  if (a.y0 != 0 || a.y1 != 1 || b.y0 != 0 || b.y1 != 1)
    return false;

  bool front_first = a.x0 == 0;
  Rect first = front_first ? a : b, last = front_first ? b : a;
  if (first.x0 != 0 || last.x1 != 1 || first.x1 < last.x0)
    return false;

  *block = seam_block(column, front_first ? a.x1 : a.x0,
                      front_first ? front.color : back.color,
                      front_first ? back.color : front.color);
  return true;
}

/* The glyph paints the left part of a column or the lower part of a row. */
Block seam_block(bool column, float split, uint32_t first, uint32_t last) {
  int n = nearest_eighth(column ? split : 1 - split);
  return (Block){shapes[2 * (n - 1) + (column ? 0 : 1)].ch,
                 column ? first : last, column ? last : first};
}

/* A single edge needs only its nearest eighth. The same color calculation
 * applies to that mask, the corners, and the visible parts of several fills. */
Block fit_block(const Fill *fills, int count, uint32_t paper) {
  Coverage c = {.masks = shapes, .count = SHAPE_COUNT};
  float row = 0, col = 0;
  if (count == 1) {
    Rect r = fills->bounds;
    bool column = r.y1 - r.y0 == 1;

    if (column || r.x1 - r.x0 == 1) {
      int n = nearest_eighth(area(r));
      if (column ? r.x0 > 0 : r.y0 == 0)
        n = 8 - n;
      c.masks = &shapes[2 * (n - 1) + (column ? 0 : 1)];
      c.count = 1;
    }
    add_region(&c, r, fills->color, paper);
  } else {
    row = sweep(fills, count, paper, ROWS, &c);
    if (!row)
      col = sweep(fills, count, paper, COLUMNS, &c);
  }
  return choose(&c, paper, row, col);
}
