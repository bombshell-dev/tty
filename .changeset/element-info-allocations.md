---
"@bomb.sh/tty": patch
---

Improves `result.info.get()` performance by reusing the encoder and memory views across lookups instead of allocating per call
