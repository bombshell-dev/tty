/* block.c — fit a rectangle corner to one terminal cell (renderer-spec 7.11) */

#include "block.h"

typedef struct {
  uint32_t ch;
  Rect mask; /* part of the cell drawn in the foreground color */
} Shape;

/* Swapping colors turns left and lower blocks into right and upper blocks.
 * Table order breaks ties. */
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

static Rect intersect(Rect a, Rect b) {
  return (Rect){a.x0 > b.x0 ? a.x0 : b.x0, a.y0 > b.y0 ? a.y0 : b.y0,
                a.x1 < b.x1 ? a.x1 : b.x1, a.y1 < b.y1 ? a.y1 : b.y1};
}

static uint32_t blend(uint32_t paper, uint32_t ink, float fraction) {
  uint32_t rgb = 0;
  for (int shift = 0; shift <= 16; shift += 8) {
    float a = (paper >> shift) & 255;
    float b = (ink >> shift) & 255;
    rgb |= (uint32_t)(a + fraction * (b - a) + 0.5f) << shift;
  }
  return rgb;
}

/* On either side of the mask, the best color is the area-weighted mean.
 * For area A containing ink area I, its squared error before rounding is
 * (I - I²/A) times the squared RGB distance between ink and paper. The
 * total ink area and color distance are fixed, so maximize the sum of I²/A
 * and mix colors only for the winning mask. */
Block fit_block(Fill fill, uint32_t paper) {
  float total = area(fill.bounds);
  float best = -1, fg = 0, bg = 0;
  uint32_t ch = 0;
  for (unsigned i = 0; i < sizeof shapes / sizeof shapes[0]; i++) {
    Rect mask = shapes[i].mask;
    float size = area(mask);
    float inside = area(intersect(mask, fill.bounds));
    float outside = total - inside;
    float score = inside * inside / size + outside * outside / (1 - size);
    if (score > best) {
      best = score;
      ch = shapes[i].ch;
      fg = inside / size;
      bg = outside / (1 - size);
    }
  }
  return (Block){ch, blend(paper, fill.color, fg),
                 blend(paper, fill.color, bg)};
}
