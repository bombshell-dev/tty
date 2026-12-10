/* buffer.h — byte buffer with a fixed capacity its owner may grow */

#ifndef BUFFER_H
#define BUFFER_H

#include <stdint.h>

typedef struct Buffer Buffer;

struct Buffer {
  char *data;
  int length;
  int capacity;
  /* Set when a write did not fit and was dropped whole. The contents are
   * then incomplete, and later writes are dropped too. The owner resets it
   * along with length. */
  int overflow;
  /* Optional. Called when a write needs `needed` more bytes than capacity
   * leaves; returns nonzero after making room, possibly by moving data.
   * Without it, or when it returns 0, the write overflows. */
  int (*grow)(Buffer *b, int needed);
  /* The instance grow() belongs to. */
  void *owner;
};

void buf_put(Buffer *b, const char *s, int n);
void buf_str(Buffer *b, const char *s);
void buf_num(Buffer *b, int n);
void buf_char(Buffer *b, uint32_t ch);

#endif
