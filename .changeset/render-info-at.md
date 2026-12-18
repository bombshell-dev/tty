---
"@bomb.sh/tty": minor
---

Adds `info.at(x, y)` to render results. It returns the ids of the elements at a cell in the last frame, topmost first, using the same hit test as pointer events (clip, floating `zIndex`, and `pointerCaptureMode`), without rendering again.
