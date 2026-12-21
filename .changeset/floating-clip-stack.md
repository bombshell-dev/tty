---
"@bomb.sh/tty": patch
---

Fixes elements after a `floating` element with `clip` being clipped to the wrong region. Pointer events, pointer shapes, and `info.at(x, y)` now match what is drawn, and a later floating element with `clipTo: "attached-parent"` is no longer hidden.
