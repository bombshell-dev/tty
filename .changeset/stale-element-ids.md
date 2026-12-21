---
"@bomb.sh/tty": patch
---

Fixes hit testing going dead until the next resize: pointer events, pointer shapes and `info.at()` found no elements once enough distinct element ids had been rendered (about a hundred frames of fresh ids on a small grid), or in the frame after one that exceeded the element capacity. Ids that the previous frame didn't declare are now forgotten.
