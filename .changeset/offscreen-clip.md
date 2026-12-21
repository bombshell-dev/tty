---
"@bomb.sh/tty": patch
---

Fixes children of an off-screen `clip` element drawing unclipped where they overflow back on screen. Drawing now matches pointer events and `info.at(x, y)`.
