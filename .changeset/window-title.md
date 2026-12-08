---
"@bomb.sh/tty": minor
---

Adds a `title` render option that sets the terminal window title.

The Term emits only when the title changes, and saves the terminal's own title on the title stack the first time a title appears. Rendering without `title`, or with an empty one, restores it. To restore the terminal's title before exit, render one frame without `title` and write its `output`.

```ts
term.render(ops, { title: "my app" });
```
