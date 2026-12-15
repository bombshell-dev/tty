---
"@bomb.sh/tty": patch
---

Fix incorrect text widths and wrapping caused by cache collisions. The renderer now reuses a cached measurement only when the 128-bit xxHash fingerprint, text length, font ID, font size, and letter spacing all match.
