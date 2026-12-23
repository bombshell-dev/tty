/* block.h — cell-local geometry and block glyphs (renderer-spec 7.11) */

#ifndef BLOCK_H
#define BLOCK_H

#include <stdbool.h>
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

/* Two solid colors meeting along a straight boundary, with no paper. */
bool fit_seam(const Fill *fills, int count, Block *block);

/* One or more opaque RGB fills clipped to this cell, in paint order. */
Block fit_block(const Fill *fills, int count, uint32_t paper);

#endif
