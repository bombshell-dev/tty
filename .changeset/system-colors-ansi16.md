---
"@bomb.sh/tty": minor
---

Color fields accept colors that follow the user's terminal theme instead of a
fixed RGB value, so output matches their light or dark theme.

The sixteen ANSI palette entries are named with `-ansi-` keywords:
`-ansi-black`, `-ansi-red`, `-ansi-green`, `-ansi-yellow`, `-ansi-blue`,
`-ansi-magenta`, `-ansi-cyan`, and `-ansi-white` for entries 0–7, and
`-ansi-bright-black` through `-ansi-bright-white` for entries 8–15. They render
as SGR 30–37/90–97 (or 40–47/100–107 as a background) and match
case-insensitively. CSS named colors are unchanged: `red` is still `#ff0000`,
while `-ansi-red` is whatever red the terminal's theme uses.

The CSS system colors `Canvas` and `CanvasText` name the terminal's default
background and foreground. `text({ bg: "Canvas" })` paints the terminal default
background over any enclosing element background, while an omitted `bg` still
keeps it. Named in the other field, they paint the terminal's actual default
color once it's known: `text({ bg: "CanvasText" })` renders the terminal's real
default foreground color as an opaque truecolor background, learned from the
terminal's OSC 10/11 theme report, falling back to the default background until
that report arrives. Other CSS system colors are not supported. Packed `rgba()`
colors and other color strings render exactly as before.
