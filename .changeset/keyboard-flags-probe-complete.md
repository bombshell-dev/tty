---
"@bomb.sh/tty": minor
---

Specify the Kitty keyboard flags report and the probe fence. A `CSI ? flags u` reply now also emits a `kitty-keyboard-flags` capability event that lists the progressive-enhancement flags in effect, folded into `term.capabilities.kittyKeyboardFlags`. The DA1 reply that ends a probe batch emits a `probe-complete` event, so a host can tell when no more probe replies will arrive.
