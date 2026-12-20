---
"@bomb.sh/tty": patch
---

Fixes pointer events, pointer shapes, and `info.at(x, y)` finding elements that an outer clip hides. With nested clips, such as a list inside a scroll container, rows scrolled out of view no longer receive the pointer.
