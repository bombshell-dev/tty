---
"@bomb.sh/tty": minor
---

Adds an `href` option to `text()` that turns the text into a terminal hyperlink (OSC 8).

The link covers exactly the text's glyph cells, including every line of wrapped text, and takes no width. Changing only `href` redraws those cells, and anything drawn over part of a link stops linking there. No link stays open after a render's output, and line mode closes links at the end of each row.

A target must be printable ASCII, so percent-encode anything else. A target with any other character renders as plain text and reports an `INVALID_HREF` render error.

```ts
text("docs", { href: "https://example.com" });
```
