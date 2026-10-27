---
"@bomb.sh/tty": patch
---

Fixes `result.info.get(id)` returning stale bounds for elements omitted from the
latest render, including an empty render. These lookups return `undefined`.

Fixes a visible caret remaining on screen after a resize when the next render in
the default mode has no `text()` directive declaring a `caret`.
