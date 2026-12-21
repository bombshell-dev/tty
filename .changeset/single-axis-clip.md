---
"@bomb.sh/tty": patch
---

Fixes `clip` with one axis clipping both. `clip: { vertical: true }` now lets content overflow horizontally, and `clip: { horizontal: true }` vertically, for drawing, pointer events, and `info.at(x, y)`. If you relied on the old behavior, set both axes.
