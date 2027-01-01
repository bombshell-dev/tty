---
'@bomb.sh/tty': patch
---

Draw fractional edges and corners of opaque RGB rectangles, at rest and in motion, on truecolor terminals. When boxes share a cell, ordinary block glyphs show the visible colors in paint order and preserve gaps between boxes.

Keep the same colors and boundary in either paint order when translucent boxes touch along a fractional edge.

Keep a label from covering a box's left or right edge when it fits one column inward.
