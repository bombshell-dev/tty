---
"@bomb.sh/tty": patch
---

Fixes slivers of background between boxes that touch at a fractional cell, which could appear in nested `grow()` layouts and during `width` and `height` transitions. Layout now rounds every edge to 1/512 of a column or 1/1024 of a row, so touching boxes always share the same edge. Values in `bounds` can differ slightly from before.
