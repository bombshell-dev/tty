---
"@bomb.sh/tty": patch
---

Fixes floating elements with `clipTo: "attached-parent"` drawing outside an
outer clip. A menu inside nested clips, such as a list in a scroll container, is
now bounded by all of them, including when the nearest clip is scrolled off
screen. Pointer events and `info.at(x, y)` match what is drawn.
