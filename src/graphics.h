/* graphics.h — bitmap assets and their placements (graphics-spec) */

#ifndef GRAPHICS_H
#define GRAPHICS_H

#include <stdbool.h>
#include <stdint.h>

#include "buffer.h"
#include "cell.h"

/* Placements in one frame (graphics-spec 9). */
#define GRAPHICS_MAX_PLACEMENTS 1024
#define GRAPHICS_MAX_IDS (2 * GRAPHICS_MAX_PLACEMENTS)

/* Decoded bytes one Term keeps in the terminal (graphics-spec 5.1). */
#define GRAPHICS_TERMINAL_BYTES (128u * 1024u * 1024u)

/* Mirrored by ENCODINGS in term-native.ts. */
#define ASSET_RGBA 0
#define ASSET_DEFLATE 1
#define ASSET_PNG 2

#define GRAPHIC_FLAG_SLICE 1u
#define GRAPHIC_FLAG_FILL 2u
#define GRAPHIC_FLAG_REPEAT 4u

typedef struct {
  int x, y, w, h;
} PixelRect;

typedef struct {
  int top, right, bottom, left;
} PixelInsets;

/* A graphic() directive with its target resolved to device pixels. */
typedef struct {
  uint32_t asset;
  PixelRect source;
  uint32_t flags;
  PixelInsets slice;
  PixelRect target;
} Graphic;

/* Header of one asset. Its stored bytes follow it, padded to 8. */
typedef struct {
  uint32_t id;
  uint32_t width, height;
  uint32_t encoding;
  /* Stored bytes; 0 once removed. */
  uint32_t length;
  /* Decoded size, saturated at UINT32_MAX. */
  uint32_t decoded;
  /* Serial of the last completed frame that drew it. */
  uint32_t last_drawn;
  /* Released by the caller; the header stays until its image is deleted. */
  bool removed;
  /* The terminal holds the image, as of the last completed frame. */
  bool resident;
  /* What the frame being written makes of it. */
  bool drawn;
  bool resident_next;
} Asset;

/* Part of a graphic at screen pixels (x, y), cropped from (sx, sy). */
typedef struct {
  int x, y, w, h;
  int sx, sy;
} Piece;

typedef struct {
  uint32_t asset;
  int first, count;
  /* Position in the stacking order: the depth band times
   * GRAPHICS_BAND_LEVELS, plus a level within the band. */
  uint16_t level;
} DrawnGraphic;

typedef struct {
  uint32_t image;
  uint32_t id;
  int32_t z;
  /* One-based cursor position, and the offset within that cell. */
  int row, col;
  int dx, dy;
  int w, h;
  int sx, sy;
  bool send;
} Placement;

typedef struct {
  Placement items[GRAPHICS_MAX_PLACEMENTS];
  int count;
} PlacementList;

/* When a cell was last painted, counted in graphics drawn before it, and the
 * highest graphic over it. Only maintained once a frame draws a graphic. */
typedef struct {
  uint16_t bg;
  uint16_t glyph;
  uint16_t level;
} CellPaint;

typedef struct {
  /* Terminal support and cell size in device pixels, pushed by the host. */
  bool supported;
  int cell_w, cell_h;
  /* Whether the frame being rendered draws graphics. */
  bool active;

  int cols, rows;
  CellPaint *paint;

  /* Assets, packed in insertion order from `assets` to `assets_end`. The
   * region lies between the host's transfer buffer and the output spill. */
  char *assets;
  char *assets_end;
  uint32_t asset_limit;
  uint32_t asset_bytes;
  uint32_t last_id;

  uint32_t frame;
  DrawnGraphic drawn[GRAPHICS_MAX_PLACEMENTS];
  int drawn_count;
  Piece pieces[GRAPHICS_MAX_PLACEMENTS];
  int piece_count;

  /* Placements on screen, and those of the frame being written. */
  PlacementList lists[2];
  PlacementList *shown;
  PlacementList *next;
  /* Shown placements the frame being written no longer draws. */
  uint32_t dropped[GRAPHICS_MAX_PLACEMENTS / 32];
  /* The grid changed under the shown placements, so all are sent again. */
  bool stale;

  /* Errors of the frame being rendered. */
  bool capacity_exceeded;
  bool asset_missing;
} Graphics;

void graphics_init(Graphics *g);

/* Bind per-cell storage for a grid: graphics_paint_size() bytes. */
uint32_t graphics_paint_size(int cols, int rows);
void graphics_resize(Graphics *g, int cols, int rows, char *paint);

void graphics_set_cell_size(Graphics *g, int w, int h);

/* Make room for the host to use memory below `base`, moving assets up when
 * they start before it. Returns 0, changing nothing, when memory cannot grow.
 */
int assets_rebase(Graphics *g, uint32_t base);

/* Store a new asset and return its id. Its bytes are uninitialized until the
 * host writes them at asset_data(). Returns 0 when they would pass the limit
 * and -1 when memory cannot grow; both change nothing. */
int asset_add(Graphics *g, double width, double height, uint32_t encoding,
              uint32_t length);
char *asset_data(Graphics *g, uint32_t id);
void asset_remove(Graphics *g, uint32_t id);

/* Start a frame. */
void graphics_begin(Graphics *g, bool draws);

/* Draw a graphic over the cells painted so far, inside `clip`. */
void graphics_draw(Graphics *g, const Graphic *graphic, PixelRect clip,
                   const Cell *cells);

/* Record that a cell was painted over the graphics drawn so far. */
void graphics_record_paint(Graphics *g, int x, int y, bool bg);
static inline void graphics_painted(Graphics *g, int x, int y, bool bg) {
  if (__builtin_expect(g->drawn_count != 0, 0))
    graphics_record_paint(g, x, y, bg);
}

/* Settle what the frame uploads, places and deletes. `default_bg` is the
 * terminal's background as 0xRRGGBB, or UINT32_MAX when unknown. */
void graphics_plan(Graphics *g, const Cell *cells, int row,
                   uint32_t default_bg);
void graphics_write_uploads(Graphics *g, Buffer *out);
void graphics_write_placements(Graphics *g, Buffer *out);

/* Make the written frame the one on screen. */
void graphics_commit(Graphics *g);

#endif
