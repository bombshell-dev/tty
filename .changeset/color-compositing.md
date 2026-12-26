---
"@bomb.sh/tty": minor
---

Adds color compositing: every color's alpha is now meaningful. Translucent backgrounds tint what is beneath them, including text and underlines, and translucent text, border and underline colors blend over the cell background. Blends over a terminal default color use the color the terminal reported (OSC 10/11); over a palette color or an unreported default, a background at least 50% opaque paints solid and a fainter one leaves the cell alone, and text in a color that is not known keeps it. Background transitions between alpha values now fade. A translucent box at a fractional position gets smooth edges over empty cells and leaves text beneath its edges readable.

**Breaking:** a raw `0xRRGGBB` number now has alpha 0 and is fully transparent in every color field. Element backgrounds already treated it that way; text and border colors given as raw numbers stop drawing, and so does the `transparent` keyword in a text color. Use `rgba()` or a color string for opaque colors.

```diff
- text("hi", { color: 0xff8800 });
+ text("hi", { color: rgba(255, 136, 0) });
+ text("hi", { color: "#ff8800" });
```
