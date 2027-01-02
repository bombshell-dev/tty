---
"@bomb.sh/tty": minor
---

Adds fractional `padding` and `gap`. Both are cells like sizes and now keep their fractions through layout, so a CSS length such as `padding: 4px` can pass straight through as half a column and a quarter row (a cell is 8 × 16 px, renderer-spec §7.17). Text and borders still snap to cells by cell coverage, and background fills get eighth-block edges. `validate()` now accepts fractional padding and gap and still rejects negative or non-finite values.
