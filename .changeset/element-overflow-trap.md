---
"@bomb.sh/tty": patch
---

Fixes `render()` throwing `unreachable` when a frame has too many elements. The frame renders blank and reports `ELEMENTS_CAPACITY_EXCEEDED` in `errors`, as it did before 0.14.0.
