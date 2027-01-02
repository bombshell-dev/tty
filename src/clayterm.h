/* clayterm.h — WASM terminal rendering engine for Clay UI */

#ifndef CLAYTERM_H
#define CLAYTERM_H

#include <stdint.h>

#include "cell.h"

struct Clayterm;

/* Capability bits for set_capabilities(). */
#define RENDER_CAP_SYNC_OUTPUT (1u << 0)
#define RENDER_CAP_POINTER_SHAPE (1u << 1)
#define RENDER_CAP_TRUE_COLOR (1u << 2)
#define RENDER_CAP_STYLED_UNDERLINE (1u << 3)
#define RENDER_CAP_KITTY_GRAPHICS (1u << 4)

/* Packed directives and their property-group masks. */
#define CLAYTERM_OP_OPEN_ELEMENT 0x02
#define CLAYTERM_OP_TEXT 0x03
#define CLAYTERM_OP_CLOSE_ELEMENT 0x04
#define CLAYTERM_OP_REPLAY 0x05
#define CLAYTERM_OP_LINKED_TEXT 0x06
#define CLAYTERM_OP_GRAPHIC 0x07

/* Words of a graphic after its opcode. The last two are the renderer's, for
 * the id of the containing element and the list of graphics around it. */
#define CLAYTERM_GRAPHIC_PARENT 16
#define CLAYTERM_GRAPHIC_NEXT 17
#define CLAYTERM_GRAPHIC_WORDS 18

#define CLAYTERM_PROP_LAYOUT 0x01
#define CLAYTERM_PROP_BG_COLOR 0x02
#define CLAYTERM_PROP_CORNER_RADIUS 0x04
#define CLAYTERM_PROP_BORDER 0x08
#define CLAYTERM_PROP_CLIP 0x10
/* Clip word flag: two float words, the offset's x and y, follow. */
#define CLAYTERM_CLIP_OFFSET 0x10000
#define CLAYTERM_PROP_FLOATING 0x20
#define CLAYTERM_PROP_TRANSITION 0x40
#define CLAYTERM_PROP_CURSOR 0x80
#define CLAYTERM_PROP_COLOR 0x200
#define CLAYTERM_PROP_THIN_BOTTOM 0x800
#define CLAYTERM_PROP_THIN_TOP 0x1000
#define CLAYTERM_PROP_THIN_LEFT 0x2000
#define CLAYTERM_PROP_THIN_RIGHT 0x4000
#define CLAYTERM_PROP_OPACITY 0x8000
#define CLAYTERM_PROP_MASK 0xfaffu

/* Symbolic color words, resolved while rendering the frame (renderer-spec
 * 8.5, 12.1). A zero alpha byte with these low bits marks the word symbolic. */
#define CLAYTERM_COLOR_PALETTE 0x100u /* low byte is the palette index */
#define CLAYTERM_COLOR_FG_DEFAULT 0x200u
#define CLAYTERM_COLOR_BG_DEFAULT 0x400u
#define CLAYTERM_COLOR_CURRENT 0x800u

/* Theme words for set_theme() and set_palette_color(): THEME_KNOWN | 0xRRGGBB,
 * or 0 when unprobed. */
#define CLAYTERM_THEME_KNOWN 0x01000000u

#define CLAYTERM_REDUCE_OK 0
#define CLAYTERM_REDUCE_CAPACITY 1
#define CLAYTERM_REDUCE_INVALID 2
/* Memory could not grow to hold the frame's output; the frame is not
 * committed. */
#define CLAYTERM_REDUCE_MEMORY 3

/* WASM exports */
int clayterm_size(int w, int h, int runlist_capacity);
struct Clayterm *clayterm_init(void *mem, int w, int h, int runlist_capacity);
void clayterm_resize(struct Clayterm *ct, int w, int h);
void set_capabilities(struct Clayterm *ct, uint32_t caps, uint32_t colors);
/* One cell in device pixels, or 0 by 0 while unknown. */
void set_cell_size(struct Clayterm *ct, int w, int h);
void set_theme(struct Clayterm *ct, uint32_t fg, uint32_t bg);
/* An index above 15 is ignored. */
void set_palette_color(struct Clayterm *ct, uint32_t index, uint32_t color);
/* Assets live right above the transfer buffer. The host calls set_assets_base()
 * with the address past that buffer after clayterm_init() and before every
 * clayterm_resize(); it returns 0 when memory cannot grow. */
void set_asset_limit(struct Clayterm *ct, uint32_t bytes);
int set_assets_base(struct Clayterm *ct, uint32_t base);
/* Stores a new asset under `id`. Returns 1, 0 when its bytes would pass the
 * limit, or -1 when memory cannot grow. The host writes the bytes at
 * asset_ptr(). Adding an asset may grow memory and overwrites output above the
 * assets. */
int add_asset(struct Clayterm *ct, uint32_t id, double width, double height,
              uint32_t encoding, uint32_t length);
int asset_ptr(struct Clayterm *ct, uint32_t id);
void remove_asset(struct Clayterm *ct, uint32_t id);
/* `buf` is the host's transfer buffer: runlist_capacity bytes, with `len`
 * words of packed directives. Linear memory above the assets belongs to the
 * renderer, which may grow memory there when a frame's output outgrows the
 * fixed output storage; growing detaches the host's views of the memory. */
int reduce(struct Clayterm *ct, uint32_t *buf, int len, int mode, int row,
           float deltaTime, float px, float py, int pointer);
/* Clear the next render's title. Call once per render, before title_append().
 */
void title_reset(struct Clayterm *ct);
/* Append UTF-8 to the next render's title (renderer-spec 7.12). Returns 0
 * once the title is full. */
int title_append(struct Clayterm *ct, const char *s, int len);
char *output(struct Clayterm *ct);
int length(struct Clayterm *ct);
uint32_t animating(struct Clayterm *ct);
void measure(int ret, int txt);

/* Output: four float32 bounds followed by uint32 byte offset and length. */
int get_element_info(struct Clayterm *ct, const char *name, int name_len,
                     uint32_t *out);

int pointer_over_count(struct Clayterm *ct);
int pointer_over_id_string_length(struct Clayterm *ct, int index);
int pointer_over_id_string_ptr(struct Clayterm *ct, int index);
int hit_test(struct Clayterm *ct, float x, float y);
int hit_id_string_length(struct Clayterm *ct, int index);
int hit_id_string_ptr(struct Clayterm *ct, int index);

#endif
