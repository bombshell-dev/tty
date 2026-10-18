/* clayterm.h — WASM terminal rendering engine for Clay UI */

#ifndef CLAYTERM_H
#define CLAYTERM_H

#include <stdint.h>

#include "cell.h"

struct Clayterm;

/* Capability bits for set_capabilities(). */
#define RENDER_CAP_SYNC_OUTPUT (1u << 0)
#define RENDER_CAP_POINTER_SHAPE (1u << 1)

/* Packed directives and their property-group masks. */
#define CLAYTERM_OP_OPEN_ELEMENT 0x02
#define CLAYTERM_OP_TEXT 0x03
#define CLAYTERM_OP_CLOSE_ELEMENT 0x04
#define CLAYTERM_OP_REPLAY 0x05
#define CLAYTERM_PROP_LAYOUT 0x01
#define CLAYTERM_PROP_BG_COLOR 0x02
#define CLAYTERM_PROP_CORNER_RADIUS 0x04
#define CLAYTERM_PROP_BORDER 0x08
#define CLAYTERM_PROP_CLIP 0x10
#define CLAYTERM_PROP_FLOATING 0x20
#define CLAYTERM_PROP_TRANSITION 0x40
#define CLAYTERM_PROP_CURSOR 0x80
#define CLAYTERM_PROP_BG_TERMINAL 0x100

#define CLAYTERM_REDUCE_OK 0
#define CLAYTERM_REDUCE_CAPACITY 1
#define CLAYTERM_REDUCE_INVALID 2

/* WASM exports */
int clayterm_size(int w, int h, int runlist_capacity);
struct Clayterm *clayterm_init(void *mem, int w, int h, int runlist_capacity);
void clayterm_resize(struct Clayterm *ct, int w, int h);
void set_capabilities(struct Clayterm *ct, uint32_t caps);
int reduce(struct Clayterm *ct, uint32_t *buf, int len, int mode, int row,
           float deltaTime, float px, float py, int pointer);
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

#endif
