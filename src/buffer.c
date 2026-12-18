/* buffer.c — byte buffer with a fixed capacity its owner may grow */

#include "buffer.h"
#include "mem.h"
#include "utf8.h"

void buf_put(Buffer *b, const char *s, int n) {
  if (n > b->capacity - b->length) {
    if (b->overflow || !b->grow || !b->grow(b, n)) {
      b->overflow = 1;
      return;
    }
  }
  memcpy(b->data + b->length, s, n);
  b->length += n;
}

void buf_str(Buffer *b, const char *s) { buf_put(b, s, strlen(s)); }

void buf_num(Buffer *b, int n) {
  char tmp[12];
  int i = 0;
  if (n < 0) {
    buf_put(b, "-", 1);
    n = -n;
  }
  if (n == 0) {
    buf_put(b, "0", 1);
    return;
  }
  while (n > 0) {
    tmp[i++] = '0' + (n % 10);
    n /= 10;
  }
  for (int j = i - 1; j >= 0; j--)
    buf_put(b, &tmp[j], 1);
}

void buf_char(Buffer *b, uint32_t ch) {
  char u[8];
  int n = utf8_encode(u, ch);
  buf_put(b, u, n);
}
