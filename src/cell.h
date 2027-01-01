/* cell.h — cell type and buffer operations */

#ifndef CELL_H
#define CELL_H

#include <stdbool.h>
#include <stdint.h>

/* Maximum combining marks stored per cell. Marks beyond this limit are
 * silently truncated from the end; the first CELL_MAX_COMBINING are kept. */
#define CELL_MAX_COMBINING 8

typedef struct {
  uint32_t ch;
  uint32_t fg; /* 0xAARRGGBB — upper byte: attribute flags */
  uint32_t bg; /* 0xAARRGGBB — upper byte: attribute flags */
  uint32_t combining[CELL_MAX_COMBINING]; /* zero-terminated combining-mark
                                             codepoints */
  /* Underline style and color (renderer-spec 7.14): the UL_STYLE_* code in
   * bits 24-26 over a cell color word, the underline color, plus UL_OVERLINE
   * for a thin top border line (renderer-spec 7.15). 0 when the cell has
   * neither. */
  uint32_t ul;
  /* Hyperlink target (renderer-spec 7.13): word index of the href's length
   * word in the owning frame's runlist, or 0 for no link. Compared by target
   * bytes, never by index, because each frame has its own runlist. */
  uint32_t link;
  /* Background a later glyph without its own takes. It differs from bg only
   * in cells on a rectangle's fractional edge (renderer-spec 7.11). */
  uint32_t kept_bg;
  bool has_text; /* text drew here, if only a space */
  /* Fractional edge still exposed in this paint pass. Only the resulting
   * glyph and colors participate in the frame diff. */
  int32_t edge_side : 3; /* 0 after any other cell write */
  uint32_t eighths : 3;  /* 0 through 7, before clamping the glyph */
  uint32_t paper_fg : 1;
  /* An ordinary edge may expose a gap later. Keep the original ink when
   * fitting blended it into the paper, otherwise keep the original paper. */
  uint32_t blended_ink : 1;
  /* One-based rectangle command for an isolated edge, even if it rounded
   * to zero or eight eighths. The command retains the exact split. */
  uint16_t edge_cmd;
  uint32_t original; /* RGB or terminal-themed paper */
} Cell;

/* Attribute flags (packed into high byte of fg) */
#define ATTR_BOLD 0x01000000
#define ATTR_DIM 0x02000000
#define ATTR_ITALIC 0x04000000
#define ATTR_UNDERLINE 0x08000000
#define ATTR_BLINK 0x10000000
#define ATTR_REVERSE 0x20000000
#define ATTR_STRIKEOUT 0x40000000
#define ATTR_DEFAULT 0x80000000 /* terminal-themed: default, or palette */
#define ATTR_PALETTE 0x00000100 /* with ATTR_DEFAULT: low byte is the index */

#define ATTR_STYLE 0x7F000000 /* the style flags above */

/* Underline styles in Cell.ul, numbered as the kitty SGR 4:N subparameters. */
#define UL_STYLE_SHIFT 24
#define UL_STYLE_MASK 0x07000000
#define UL_SOLID 1
#define UL_DOUBLE 2
#define UL_WAVY 3
#define UL_DOTTED 4
#define UL_DASHED 5
/* Cell.ul flag: the cell is overlined (SGR 53). */
#define UL_OVERLINE 0x08000000
/* Cell.ul flag: the underline is a thin bottom border's (renderer-spec 7.15),
 * which text without its own underline keeps. */
#define UL_THIN 0x10000000
/* Everything in Cell.ul but the underline color. */
#define UL_FLAGS (UL_STYLE_MASK | UL_OVERLINE | UL_THIN)

#define ATTR_MASK 0xFF000000
#define COLOR_MASK 0x00FFFFFF

void cells_fill(Cell *buf, int w, int h, uint32_t ch, uint32_t fg, uint32_t bg);
/* Compares glyph, colors, and combining marks. Links are compared by the
 * renderer, which owns the runlists they index. */
int cell_cmp(Cell *a, Cell *b);

#endif
