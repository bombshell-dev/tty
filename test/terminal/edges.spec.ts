import { animate, type EmulatorExecution } from "ghostwright";
import { describe, expect, it, type TestContext } from "vitest";
import {
  close,
  fixed,
  graphic,
  grow,
  type Op,
  open,
  type Term,
} from "../../mod.ts";
import { cellSize, fixture, KITTY } from "./terminal.ts";

describe("shared image edges", () => {
  for (let axis of ["row", "column"] as const) {
    it(`joins two groups when six images fill the first half of a ${axis}`, async (test) => {
      let row = axis === "row";
      await using t = await images(test, row ? 25 : 2, row ? 2 : 25, 9, 9);
      let layout = {
        width: grow(),
        height: grow(),
        direction: row ? "ltr" : "ttb",
      } as const;
      await t.capture(async ({ draw }) => {
        await draw([
          open("strip", { layout }),
          open("first", { layout }),
          ...t.tiles.flatMap((asset, i) => [
            open("tile" + i, { layout }),
            graphic({ asset }),
            close(),
          ]),
          close(),
          open("second", { layout }),
          graphic({ asset: t.tiles[0] }),
          close(),
          close(),
        ]);
        // Both groups meet at 12.5 cells, or 112.5 pixels.
        expect(t.spans(axis).slice(-2)).toEqual([[94, 113], [113, 225]]);
      });
    });

    for (let kind of ["direct", "wrapped", "split"]) {
      let name = kind === "split"
        ? `joins a nested image to the next tile in an inset ${axis}`
        : `joins six ${kind} images in an inset ${axis}`;
      it(name, async (test) => {
        let row = axis === "row";
        await using t = await images(
          test,
          row ? 31 : 4,
          row ? 4 : 31,
          row ? 19 : 42,
          row ? 42 : 19,
        );
        let layout = row
          ? { width: grow(), height: fixed(2) }
          : { width: fixed(2), height: grow() };
        await t.capture(async ({ draw }) => {
          await draw([
            open("strip", {
              layout: {
                width: fixed(row ? 23 : 2),
                height: fixed(row ? 2 : 23),
                direction: row ? "ltr" : "ttb",
              },
              floating: { x: row ? 4 : 1, y: row ? 1 : 4, attachTo: "root" },
            }),
            ...t.tiles.flatMap((asset, i) => [
              open("tile" + i, {
                layout: { ...layout, direction: row ? "ltr" : "ttb" },
                clip: { horizontal: row, vertical: !row },
              }),
              ...(kind === "split" && i === 2
                ? [
                  open("inset", {
                    layout: { width: fixed(1), height: fixed(1) },
                  }),
                  close(),
                ]
                : []),
              ...(kind === "direct" ? [graphic({ asset })] : [
                open("wrapper" + i, { layout }),
                graphic({ asset }),
                close(),
              ]),
              close(),
            ]),
            close(),
          ]);
          // Both sides of 15.5 cells × 19 px must round to 295.
          expect(t.spans(axis)).toEqual([
            [76, 149],
            [149, 222],
            [kind === "split" ? 241 : 222, 295],
            [295, 367],
            [367, 440],
            [440, 513],
          ]);
        });
      });
    }
  }

  it("clips a floating overlay to the same edge as its tile", async (test) => {
    await using t = await images(test, 31, 4, 19, 42);
    let overlay = bitmap(t.term, [134, 184, 87]);
    await t.capture(async ({ draw }) => {
      await draw([
        open("strip", {
          layout: { width: fixed(23), height: fixed(2) },
          floating: { x: 4, y: 1, attachTo: "root" },
        }),
        ...t.tiles.flatMap((asset, i) => [
          open("tile" + i, {
            layout: { width: grow(), height: fixed(2) },
            clip: { horizontal: true },
          }),
          graphic({ asset }),
          ...(i === 2
            ? [
              open("overlay", {
                layout: { width: fixed(10), height: fixed(1) },
                floating: { attachTo: "parent", clipTo: "attached-parent" },
              }),
              graphic({ asset: overlay }),
              close(),
            ]
            : []),
          close(),
        ]),
        close(),
      ]);
      let tileAndOverlay = t.spans("row").filter(([x]) => x === 222);
      expect(tileAndOverlay).toEqual([[222, 295], [222, 295]]);
    });
  });

  for (let [parentZ, imageZ] of [[0, -1], [2, 1]]) {
    it(`clips an image at z=${imageZ} behind its moving parent at z=${parentZ}`, async (test) => {
      await using t = await images(test, 31, 7, 19, 19);
      // The strip clips rows, the third tile clips columns. The image is
      // larger than both and paints before either clip owner.
      let scene = (x: number, width: number, height: number) => [
        open("strip", {
          layout: { width: fixed(width), height: fixed(height) },
          floating: { x, y: 1, attachTo: "root", zIndex: parentZ },
          clip: { vertical: true },
        }),
        ...t.tiles.flatMap((asset, i) => [
          open("tile" + i, {
            layout: { width: grow(), height: grow() },
            clip: { horizontal: true },
          }),
          ...(i === 2
            ? [
              open("image", {
                layout: { width: fixed(8), height: fixed(6) },
                floating: {
                  attachTo: "parent",
                  clipTo: "attached-parent",
                  zIndex: imageZ,
                },
              }),
              graphic({ asset }),
              close(),
            ]
            : []),
          close(),
        ]),
        close(),
      ];
      await t.capture(async ({ frame }) => {
        for (
          let [ms, x, width, height, left, right, bottom] of [
            [0, 4, 23, 2, 222, 295, 57],
            [50, 4, 23, 2, 222, 295, 57],
            [100, 3, 23, 2, 203, 276, 57],
            [150, 3, 24, 3, 209, 285, 76],
          ]
        ) {
          await frame(ms, () => t.render(scene(x, width, height)));
          expect(t.spans("row"), `at ${ms} ms`).toEqual([[left, right]]);
          expect(t.spans("column"), `at ${ms} ms`).toEqual([[19, bottom]]);
        }
      });
    });
  }

  for (let property of ["bg", "height", "position"] as const) {
    it(`an idle ${property} transition keeps a scrolled seam in place`, async (test) => {
      await using t = await images(test, 30, 4, 10, 20);
      let scene = [
        open("strip", {
          layout: { width: fixed(25), height: fixed(2) },
          floating: { x: -10, y: 1, attachTo: "root" },
        }),
        open("spacer", { layout: { width: fixed(10) } }),
        close(),
        open("left", {
          layout: { width: fixed(1.15), height: fixed(2) },
          transition: { duration: 0.5, properties: [property] },
        }),
        graphic({ asset: t.tiles[0] }),
        close(),
        open("right", { layout: { width: fixed(2), height: fixed(2) } }),
        graphic({ asset: t.tiles[1] }),
        close(),
        close(),
      ];
      await t.capture(async ({ draw }) => {
        await draw(scene);
        // 1.15 cells rounds up on the layout grid, to just past 11.5 px.
        expect(t.spans("row")).toEqual([[0, 12], [12, 32]]);
      });
    });
  }

  it("keeps a one-cell gutter between tiles", async (test) => {
    await using t = await images(test, 12, 4, 19, 42);
    await t.capture(async ({ draw }) => {
      await draw([
        open("strip", {
          layout: { width: fixed(12), height: fixed(2), gap: 1 },
        }),
        ...t.tiles.slice(0, 2).flatMap((asset, i) => [
          open("tile" + i, { layout: { width: grow(), height: fixed(2) } }),
          graphic({ asset }),
          close(),
        ]),
        close(),
      ]);
      expect(t.spans("row")).toEqual([[0, 105], [124, 228]]);
    });
  });

  it("rounds an isolated edge just below a half pixel down", async (test) => {
    await using t = await images(test, 12, 4, 10, 20);
    await t.capture(async ({ draw }) => {
      // 21.49 px is close to a tie but still rounds to 21.
      await draw([
        open("tile", { layout: { width: fixed(2.149), height: fixed(2) } }),
        graphic({ asset: t.tiles[0] }),
        close(),
      ]);
      expect(t.spans("row")).toEqual([[0, 21]]);
    });
  });

  for (let width of [37, 43]) {
    it(`joins six images on every frame as they grow to ${width} columns`, async (test) => {
      await using t = await images(test, width + 8, 4, 19, 42);
      let strip = (wide: boolean): Op[] => [
        open("strip", {
          layout: { width: fixed(width), height: fixed(2), alignX: "center" },
          floating: { x: 4, y: 1, attachTo: "root" },
        }),
        ...t.tiles.flatMap((asset, i) => [
          open("tile" + i, {
            layout: { width: wide ? grow() : fixed(5), height: fixed(2) },
            transition: {
              duration: 0.5,
              easing: "easeInOut",
              properties: ["width", "position"],
            },
          }),
          graphic({ asset }),
          close(),
        ]),
        close(),
      ];
      await t.capture(async (scope) => {
        await scope.draw(strip(false));
        let growTiles = animate(
          { durationMs: 500, fps: 64 },
          (_: EmulatorExecution, { timeMs, nextDeltaMs }) => {
            t.render(strip(true), nextDeltaMs / 1000);
            let spans = t.spans("row");
            expect(spans).toHaveLength(6);
            for (let i = 1; i < 6; i++) {
              expect(spans[i - 1][1], `edge ${i} at ${timeMs} ms`).toBe(
                spans[i][0],
              );
            }
            if (timeMs === 0) {
              expect(spans[0][0]).toBe(width === 37 ? 143 : 200);
            }
            if (timeMs === 500) expect(spans[0][0]).toBe(76);
          },
        );
        await growTiles(scope);
      });
    });
  }

  it("keeps three growing images together at 125 ms", async (test) => {
    await using t = await images(test, 4, 23, 19, 9);
    let column = (tall: boolean): Op[] => [
      open("strip", {
        layout: {
          width: fixed(2),
          height: grow(),
          direction: "ttb",
          alignY: "center",
        },
      }),
      ...t.tiles.slice(0, 3).flatMap((asset, i) => [
        open("tile" + i, {
          layout: { width: fixed(2), height: tall ? grow() : fixed(5) },
          transition: {
            duration: 0.5,
            easing: "easeInOut",
            properties: ["height", "position"],
          },
        }),
        graphic({ asset }),
        close(),
      ]),
      close(),
    ];
    await t.capture(async ({ draw, frame }) => {
      await draw(column(false));
      await frame(0, () => t.render(column(true), 0.125));
      await frame(125, () => t.render(column(true)));
      // The first seam is at 79.5 px before it rounds to the layout grid.
      expect(t.spans("column")).toEqual([[32, 79], [79, 128], [128, 176]]);
    });
  });

  it("uses the painted width when an image moves to a wider parent", async (test) => {
    await using t = await images(test, 12, 4, 10, 20);
    let tile = [
      open("tile", {
        layout: { width: grow(), height: fixed(2) },
        transition: { duration: 0.5, properties: ["width", "position"] },
      }),
      graphic({ asset: t.tiles[0] }),
      close(),
    ];
    let scene = (moved: boolean) => [
      open("left", { layout: { width: fixed(2), height: fixed(2) } }),
      ...(moved ? [] : tile),
      close(),
      open("right", { layout: { width: fixed(6), height: fixed(2) } }),
      ...(moved ? tile : []),
      close(),
    ];
    await t.capture(async ({ draw, frame }) => {
      await draw(scene(false));
      await frame(0, () => t.render(scene(true), 0.25));
      await frame(250, () => t.render(scene(true)));
      expect(t.spans("row")).toEqual([[10, 50]]);
    });
  });

  for (
    let { name, from, to, positions } of [
      { name: "gap", from: 3, to: 1, positions: [30, 25, 20, 15, 10] },
      { name: "overlap", from: 1, to: 3, positions: [10, 15, 20, 25, 30] },
    ]
  ) {
    it(`preserves a real ${name} as a neighbor slides into place`, async (test) => {
      await using t = await images(test, 12, 4, 10, 20);
      let scene = (width: number) => [
        open("strip", { layout: { direction: "ltr" } }),
        open("left", { layout: { width: fixed(width), height: fixed(2) } }),
        graphic({ asset: t.tiles[0] }),
        close(),
        open("right", {
          layout: { width: fixed(2), height: fixed(2) },
          transition: { duration: 0.5, properties: ["position"] },
        }),
        graphic({ asset: t.tiles[1] }),
        close(),
        close(),
      ];
      await t.capture(async ({ draw, frame }) => {
        await draw(scene(from));
        for (let [i, x] of positions.entries()) {
          await frame(i * 125, () => t.render(scene(to), 0.125));
          expect(t.spans("row")).toEqual([[0, to * 10], [x, x + 20]]);
        }
      });
    });
  }
});

async function images(
  test: TestContext,
  columns: number,
  rows: number,
  cellWidth: number,
  cellHeight: number,
) {
  let viewport = { columns, rows, cellWidth, cellHeight };
  let t = await fixture(test, { viewport });
  t.update([KITTY, cellSize(cellWidth, cellHeight)]);
  let tiles = Array.from(
    { length: 6 },
    (_, i) => bitmap(t.term, i % 2 ? [87, 134, 184] : [225, 138, 50]),
  );
  return {
    ...t,
    tiles,
    spans(axis: "row" | "column") {
      return t.screen.current().graphics.placements.map((p) => {
        if (
          p.viewport.column === undefined || p.viewport.row === undefined ||
          !p.renderedPixels
        ) {
          throw new Error(
            "Expected an on-screen image with known pixel dimensions",
          );
        }
        let x = p.viewport.column * cellWidth + p.offset.xPixels;
        let y = p.viewport.row * cellHeight + p.offset.yPixels;
        return axis === "row"
          ? [x, x + p.renderedPixels.width]
          : [y, y + p.renderedPixels.height];
      }).sort((a, b) => a[0] - b[0]);
    },
  };
}

function bitmap(term: Term, rgb: number[]) {
  // Kitty crops the source. It must cover even a 43-column strip's widest tile.
  let pixels = new Uint8Array(160 * 128 * 4);
  let color = [...rgb, 255];
  for (let i = 0; i < pixels.length; i += 4) pixels.set(color, i);
  return term.addAsset({ width: 160, height: 128, pixels });
}
