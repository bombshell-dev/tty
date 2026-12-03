---
"@bomb.sh/tty": patch
---

Improves `term.render()` and `result.info.get()` memory use by encoding element ids and text directly into the transfer buffer instead of allocating per string
