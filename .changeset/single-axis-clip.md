---
"@bomb.sh/tty": minor
---

Changes `clip` to clip only the axes it selects. Before, setting one axis clipped both. `clip: { vertical: true }` now lets content overflow horizontally, and `clip: { horizontal: true }` vertically, for drawing, pointer events, and `info.at(x, y)`.

#### Migration

If you set one axis and relied on both being clipped, set both:

```diff
- clip: { vertical: true }
+ clip: { vertical: true, horizontal: true }
```
