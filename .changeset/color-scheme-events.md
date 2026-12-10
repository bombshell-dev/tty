---
'@bomb.sh/tty': minor
---
Adds a `color-scheme` capability event that reports whether the terminal is in dark or light mode, and a `colorSchemeTracking()` setting that keeps it current.

`TerminalInfo.probe` now asks for the current scheme (`CSI ? 996 n`). `input.scan()` turns each `CSI ? 997 ; Ps n` reply into `{ type: "capability", key: "color-scheme", value: "dark" | "light" }`, and `term.update()` folds it into `term.capabilities.theme.scheme`. To hear about later switches, apply `colorSchemeTracking()` (mode 2031); its `revert` unsubscribes, so the terminal stops sending notices once your app exits.

```ts
import { colorSchemeTracking, settings } from "@bomb.sh/tty";

const tty = settings(colorSchemeTracking());
process.stdout.write(tty.apply);
process.stdout.write(terminfo.probe);
// ...on exit
process.stdout.write(tty.revert);
```
