---
"@bomb.sh/tty": minor
---

Adds `graphic()`, `term.addAsset()` and `term.removeAsset()` for drawing bitmaps at device pixel precision in terminals that support the Kitty graphics protocol. Graphics can be cropped, repeated or cut into nine slices, which makes it possible to draw rounded, dashed and pixel-wide borders that stretch with their element.

```ts
let asset = term.addAsset({ width: 32, height: 32, pixels });

term.render([
  open("card", { layout: { width: grow(), height: fixed(5) } }),
  graphic({ asset, slice: 12 }),
  text("Hello"),
  close(),
]);
```

The new `assetBytes` option of `createTerm()` limits the memory assets may take. Output from `render()` is now only valid until the next `render()`, `update()` or `addAsset()` call.
