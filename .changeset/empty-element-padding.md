---
"@bomb.sh/tty": patch
---

Fixes elements without children losing their `border` and `padding` space across their layout `direction`. An empty bordered box now draws all of its sides, and the next sibling no longer lands on its border.
