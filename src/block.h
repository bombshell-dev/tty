/* block.h — cell-local geometry and block glyphs (renderer-spec 7.11) */

#ifndef BLOCK_H
#define BLOCK_H

#include <stdint.h>

/* (0, 0) is the cell's top left, (1, 1) its bottom right. */
typedef struct {
  float x0, y0, x1, y1;
} Rect;

typedef struct {
  Rect bounds;
  uint32_t color;
} Fill;

typedef struct {
  uint32_t ch, fg, bg;
} Block;

/* Fit one opaque rectangle over uniform paper. Both colors are 0xRRGGBB. */
Block fit_block(Fill fill, uint32_t paper);

#endif
