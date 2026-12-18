---
"@bomb.sh/tty": patch
---

Fixes pointer events reporting Clay's internal `Clay__RootContainer` id. `pointerenter`, `pointerleave`, and `pointerclick` now carry only ids from `open()` directives.
