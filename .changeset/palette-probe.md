---
"@bomb.sh/tty": minor
---

Adds the terminal's 16 ANSI palette colors to the terminal probe. Replies surface as `palette-color` capability events, and `term.capabilities.theme.palette` holds each reported color. Once the terminal has reported them, `bg` transitions to or from an `-ansi-*` color or the terminal's default background fade smoothly instead of switching halfway through.
