---
"@bomb.sh/tty": minor
---

**Breaking:** `term.update(events)` returns `void` instead of a `Uint8Array`.
Dimension and capability changes apply synchronously; call `term.render()` and
write its `output` to display them. Multiple updates accumulate in call order
for the next render.

Replace writes of the return value from `update()` with a render in your
application's render loop:

```diff
-let output = term.update(events);
-if (output.length) stdout.write(output);
+term.update(events);
+let { output } = term.render(ops);
+stdout.write(output);
```

Disabling pointer shape support no longer resets the terminal's pointer shape.
While support is disabled, renders emit no pointer shape changes and retain the
last emitted shape for comparison when support is re-enabled. To reset the
pointer to default, render without a `pointer` option while support is enabled
and write the result's `output`.
