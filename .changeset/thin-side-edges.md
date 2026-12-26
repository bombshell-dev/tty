---
"@bomb.sh/tty": minor
---

Draws `"thin"` left and right border sides as `▏` and `▕`, at the outer edge of their cell, instead of `│`. With thin top and bottom sides they close a one-row box. Next to a one-cell top or bottom side they stay `│`, so corners still join.

A `bg` on a thin left or right side, or shared by the border, no longer fills its cell. The element's own background shows through.
