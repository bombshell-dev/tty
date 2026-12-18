---
"@bomb.sh/tty": minor
---

Add underline styles and underline colors to text. `text()` accepts `underline` (`"solid"`, `"double"`, `"dotted"`, `"dashed"`, or `"wavy"`) and `underlineColor`, which takes the same color values as `color`. Styles beyond solid and the underline color are emitted only when the terminal reports `styledUnderline`; otherwise every style renders as a plain underline.
