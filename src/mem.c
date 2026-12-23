/* mem.c — memcpy/memset shims for freestanding wasm32 */

#include "mem.h"

void *memcpy(void *dst, const void *src, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  const unsigned char *s = (const unsigned char *)src;
  while (n--)
    *d++ = *s++;
  return dst;
}

void *memset(void *dst, int c, size_t n) {
  unsigned char *d = (unsigned char *)dst;
  while (n--)
    *d++ = (unsigned char)c;
  return dst;
}

void *memmove(void *dst, const void *src, size_t n) {
  __asm__("local.get %0\n"
          "local.get %1\n"
          "local.get %2\n"
          "memory.copy 0, 0\n"
          :
          : "r"(dst), "r"(src), "r"(n)
          : "memory");
  return dst;
}

size_t strlen(const char *s) {
  size_t n = 0;
  while (s[n])
    n++;
  return n;
}

uint32_t align8(uint32_t n) { return (n + 7u) & ~7u; }

int memory_reserve(uint64_t end) {
  uint64_t pages = (end + 65535) / 65536;
  uint64_t have = __builtin_wasm_memory_size(0);
  return pages <= have ||
         (pages <= 65536 &&
          __builtin_wasm_memory_grow(0, (size_t)(pages - have)) != (size_t)-1);
}
