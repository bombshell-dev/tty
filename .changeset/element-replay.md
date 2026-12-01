---
"@bomb.sh/tty": minor
---

Adds `result.info.get(id).replay` to reuse an entire rendered element, including
its descendants, in the next `render()` call without rebuilding or repacking its
directives. Layout, pointer handling, caret placement, and transitions use the
new render's context and options.

**Breaking:** removes `snapshot()`. Give the reusable subtree a named root,
render its directives once, then obtain its replay from the result:

```ts
let result = term.render([
  open("sidebar"),
  text("Navigation"),
  close(),
]);

result = term.render([result.info.get("sidebar")!.replay]);
```

Each completed render expires previous replays, even if it emits no output.
Obtain a fresh replay from each new result. `update()` calls, including resizes
and capability changes, and renders that throw preserve existing replays. An
older result's `info.get()` returns `undefined` after another render completes.

`validate()` and `assert()` now reject unbalanced `open()`/`close()` directives.
The optional `validated(term)` wrapper also rejects expired replays obtained
through the wrapper.
