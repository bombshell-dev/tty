---
"@bomb.sh/tty": minor
---

Adds `clip.offset` to `open()`, which scrolls a clip's content by whole cells. The renderer clamps it to the content's overflow and moves it the least distance that keeps the frame's caret inside, and `info.get(id).offset` reports the offset it applied, so a text field can keep its caret in view by passing that back on the next frame
