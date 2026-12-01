---
'@bomb.sh/tty': minor
---

Adds CSS color string support to every color field in `@bomb.sh/tty`.

`open({ bg })`, `border.color`, `border.bg`, per-side `color`/`bg`, and `text({ color, bg })` now accept CSS Color 4 strings in addition to packed ARGB numbers from `rgba()`.

#### Accepted forms

- **Hex** — `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`
- **Named colors** — `rebeccapurple`, `transparent`, all CSS named color keywords
- **Functions** — `rgb()`, `rgba()`, `hsl()`, `hsla()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`

Colors are resolved to sRGB at the transfer-encoding boundary; the wire format, snapshot encoding, and renderer are unchanged. Out-of-gamut colors (common with `lab()`/`oklch()`) clip per channel. Invalid strings are rejected by `validate()` and throw a `TypeError` from the packer before any bytes are produced.

String literals assigned to color fields are also checked at compile time in TypeScript: invalid hex digit counts, misspelled named colors, and unsupported function names are type errors.

#### Migration

Color fields were previously typed `number`; they are now typed `number | string`. Existing `rgba()` calls and numeric color values are unaffected.

```diff
-open("box", { bg: rgba(255, 136, 0) });
+open("box", { bg: "#ff8800" });          // CSS string — new
+open("box", { bg: rgba(255, 136, 0) }); // packed number — still valid
```
