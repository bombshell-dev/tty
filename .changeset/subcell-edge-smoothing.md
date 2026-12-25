---
"@bomb.sh/tty": minor
---

Renders fractional rectangle background edges as eighth-block glyphs (▏▎▍▌▋▊▉ horizontally, ▁▂▃▄▅▆▇ vertically) instead of snapping to cell boundaries, so rectangles at fractional positions show their true extent and animated ones slide smoothly through the shallow ends of an ease curve. Edge glyphs composite over whatever they slide across, and boxes that share a fractional edge show both of their colors there. Over the terminal's default background, which has no foreground form, edges round to the one-eighth and half blocks that can show the fill as the foreground. Corner cells stay blank where a horizontal and vertical edge meet mid-cell; a single block glyph can't express an L-corner and finer mosaic glyphs aren't reliable across terminal fonts. A rectangle that covers no whole cell or has a border, and borders, text and pointer hit testing, still follow cell coverage (renderer-spec §7.11). Text on a fractional edge keeps its box's background.

Also fixes position transitions not animating when an element moves between layout containers while keeping the same position relative to its new parent (e.g. a box swapped between two rows of a grid): such moves now slide instead of teleporting.
