import {
  animate,
  type AnimationFrame,
  type EmulatorExecution,
} from "ghostwright";
import {
  boxGraphics,
  initialState,
  rotateGrid,
  slideDiagonal,
  view,
} from "../../examples/transitions/subcell.ts";
import "ghostwright/vitest";
import { createTerm } from "../../mod.ts";
import { TRUECOLOR_INFO } from "../caps.ts";
import { describe, expect, it } from "vitest";
import { cellSize, fixture, KITTY } from "./terminal.ts";

const VIEWPORT = { columns: 39, rows: 14 };
const MOTION = { durationMs: 500, fps: 64 };
const PAPER = "#121216";

it("keeps the hints on one row at 39 columns", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  await t.capture(async ({ draw }) => {
    await draw(view(initialState(), VIEWPORT.columns));
    expect(t.element("hintbar")).toContainText("q quit");
    expect(t.element("grid").edge("top").text().trim()).toBe("");
  });
});

describe("diagonal slide", () => {
  it("keeps the truecolor corner painted until the box settles", async (test) => {
    await using t = await fixture(test, { viewport: VIEWPORT });
    await diagonal(t, ({ timeMs, nextDeltaMs }) => {
      if (nextDeltaMs && timeMs + nextDeltaMs === MOTION.durationMs) {
        // The tan box is nearly home. Its top-left cell used to go blank.
        let bounds = t.bounds("box:5");
        expect(bounds.x).toBeGreaterThan(7);
        expect(bounds.y).toBeGreaterThan(2);
        expect(t.screen.cell(7, 2)).not.toHaveStyle({ background: PAPER });
      }
    });
  });

  it("uses the same blocks when Kitty has no reported cell size", async (test) => {
    await using t = await fixture(test, { viewport: VIEWPORT });
    t.update([KITTY]);
    let start = initialState();
    let end = view(
      { ...start, boxes: slideDiagonal(start.boxes) },
      VIEWPORT.columns,
    );
    let blocks = await createTerm({
      width: VIEWPORT.columns,
      height: VIEWPORT.rows,
      terminfo: TRUECOLOR_INFO,
    });
    blocks.render(view(start, VIEWPORT.columns));
    await diagonal(t, ({ nextDeltaMs }, bytes) => {
      // Compare all draws, including the shared corners during the crossing.
      let reference = blocks.render(end, { deltaTime: nextDeltaMs / 1000 });
      expect(bytes).toEqual(reference.output);
      expect(t.screen.current().graphics.placements).toHaveLength(0);
    });
  });

  it("keeps the hidden blue edge off the paper at the three crossings", async (test) => {
    // A 19 px cell exposes a one-pixel difference between a right-half
    // block and a bitmap at the same half-cell position.
    let viewport = { ...VIEWPORT, cellWidth: 19, cellHeight: 42 };
    await using t = await fixture(test, { viewport });
    t.update([KITTY, cellSize(19, 42)]);

    await diagonal(t, async ({ timeMs }) => {
      let images = t.screen.current().graphics.placements;
      expect(images).toHaveLength(6);
      if (timeMs !== MOTION.durationMs / 2) return;
      let left = images.filter((p) => p.viewport.column === 11).sort((a, b) =>
        b.z - a.z
      );
      expect(left).toHaveLength(2);
      for (let layer of left) {
        expect(layer.viewport.row).toBe(5);
        expect(layer.offset).toEqual({ xPixels: 10, yPixels: 0 });
        expect(layer.renderedPixels).toEqual({ width: 133, height: 210 });
      }
      let pixels = await t.graphics.copyImageData(left[0].imageId);
      expect(pixels?.slice(0, 4)).toEqual(Uint8Array.of(225, 138, 50, 255));
      // Even one underlying ▐ can show blue outside the orange image.
      let edge = t.screen.region({ column: 11, row: 5, width: 1, height: 5 });
      expect(edge.cells().map((c) => c.text)).toEqual(Array(5).fill(" "));
      expect(edge).toHaveStyle({ background: PAPER });
    });
  });
});

describe("half-turn", () => {
  it("brings all six boxes through the center of a half-turn", async (test) => {
    await using t = await fixture(test, { viewport: VIEWPORT });
    let start = initialState();
    let end = { ...start, boxes: rotateGrid(start.boxes) };
    let positions = () =>
      start.boxes.map(({ id }) => t.element(`box:${id}`).bounds);

    await t.capture(async (scope) => {
      await scope.draw(view(start, VIEWPORT.columns));
      let slots = positions();
      let colors = [
        "#e18a32",
        "#6fada2",
        "#b85786",
        "#5786b8",
        "#86b857",
        "#b88657",
      ];
      let center = { ...slots[1], row: (slots[1].row + slots[4].row) / 2 };

      let turn = animate(
        MOTION,
        (_: EmulatorExecution, { timeMs, nextDeltaMs }) => {
          t.render(view(end, VIEWPORT.columns), nextDeltaMs / 1000);
          if (timeMs === MOTION.durationMs / 2) {
            expect(positions()).toEqual(slots.map(() => center));
            expect(t.element("box:0")).toHaveStyle({ background: colors[0] });
          }
        },
      );

      await turn(scope);
      expect(positions()).toEqual(slots.toReversed());
      for (let [id, slot] of slots.toReversed().entries()) {
        expect(t.screen.region(slot)).toHaveStyle({ background: colors[id] });
      }
    });
  });

  for (let columns of [39, 40]) {
    it(`converges all six images on orange at ${columns} columns`, async (test) => {
      let viewport = { columns, rows: 14, cellWidth: 19, cellHeight: 42 };
      await using t = await fixture(test, { viewport });
      t.update([KITTY, cellSize(19, 42)]);
      let fills = boxGraphics(t.term)(columns);
      let start = initialState();
      let end = view(
        { ...start, boxes: rotateGrid(start.boxes) },
        columns,
        fills,
      );
      let turn = animate(
        MOTION,
        async (_: EmulatorExecution, { timeMs, nextDeltaMs }) => {
          t.render(end, nextDeltaMs / 1000);
          if (timeMs !== MOTION.durationMs / 2) return;
          // The center lies on a whole cell at 39 columns and a half at 40.
          let x = (columns - 7) / 2;
          for (let { id } of start.boxes) {
            expect(t.bounds(`box:${id}`)).toEqual({
              x,
              y: 5,
              width: 7,
              height: 5,
            });
          }
          let images = t.screen.current().graphics.placements;
          expect(images).toHaveLength(6);
          for (let image of images) {
            expect(image.viewport).toMatchObject({ column: 16, row: 5 });
            expect(image.offset).toEqual({
              xPixels: columns === 39 ? 0 : 10,
              yPixels: 0,
            });
            expect(image.renderedPixels).toEqual({ width: 133, height: 210 });
          }
          let [front] = images.toSorted((a, b) => b.z - a.z);
          let pixels = await t.graphics.copyImageData(front.imageId);
          expect(pixels?.slice(0, 4)).toEqual(Uint8Array.of(225, 138, 50, 255));
        },
      );
      await t.capture(async (scope) => {
        await scope.draw(view(start, columns, fills));
        let slots = start.boxes.map(({ id }) => t.bounds(`box:${id}`));
        await turn(scope);
        expect(start.boxes.map(({ id }) => t.bounds(`box:${id}`))).toEqual(
          slots.toReversed(),
        );
      });
    });
  }
});

it("crops the same six images throughout a width transition", async (test) => {
  let viewport = { ...VIEWPORT, cellWidth: 19, cellHeight: 38 };
  await using t = await fixture(test, { viewport });
  t.update([KITTY, {
    type: "capability",
    key: "text-area-size",
    value: { width: viewport.columns * 19, height: viewport.rows * 38 },
  }]);
  let start = initialState();
  let graphics = boxGraphics(t.term);
  let scene = (wide: boolean) =>
    view({ ...start, wide }, viewport.columns, graphics(viewport.columns));
  let images = () => t.screen.current().graphics.placements;
  let generations = () =>
    new Map(images().map((p) => [p.imageId, p.imageGeneration]));
  await t.capture(async (scope) => {
    await scope.draw(scene(false));
    let first = generations();
    expect(first.size).toBe(6);
    let grow = animate(
      MOTION,
      (_: EmulatorExecution, { timeMs, nextDeltaMs }) => {
        t.render(scene(true), nextDeltaMs / 1000);
        expect(generations()).toEqual(first);
        if (timeMs !== MOTION.durationMs / 2) return;
        // The right edge moves from column 32 to 37. Halfway through,
        // 34.5 × 19 = 655.5 rounds up to 656. The left edge is at 491.
        let right = images().filter((p) => p.viewport.column === 25);
        expect(right.map((p) => p.source.width)).toEqual([165, 165]);
      },
    );
    await grow(scope);
    expect(await scope.frame(MOTION.durationMs, () => t.render(scene(true))))
      .toHaveLength(0);
  });
});

it("refreshes the images on resize and returns to blocks on capability loss", async (test) => {
  await using t = await fixture(test, {
    viewport: { ...VIEWPORT, cellWidth: 9, cellHeight: 19 },
  });
  let graphics = boxGraphics(t.term);
  let state = { ...initialState(), wide: true };
  let scene = (columns: number) => view(state, columns, graphics(columns));
  let placements = () => t.screen.current().graphics.placements;
  t.update([KITTY, cellSize(9, 19)]);
  await t.capture(async ({ draw, frame }) => {
    await draw(scene(39));
    let original = placements();
    expect(original).toHaveLength(6);
    await t.resize({ columns: 80, rows: 14, cellWidth: 19, cellHeight: 38 });
    await frame(100, () => t.render(scene(80)));
    expect(placements()).toHaveLength(6);
    for (let p of placements()) {
      expect(p.renderedPixels).toEqual({ width: 456, height: 190 });
    }
    for (let p of original) {
      expect(await t.graphics.copyImageData(p.imageId)).toBeUndefined();
    }
    t.update([{ ...KITTY, value: false }]);
    await frame(200, () => t.render(scene(80)));
    expect(placements()).toHaveLength(0);
    expect(t.element("box:0")).toHaveStyle({ background: "#e18a32" });
    t.update([KITTY]);
    await frame(300, () => t.render(scene(80)));
    expect(placements()).toHaveLength(6);
    // The demo falls back when its six source images would exceed the budget.
    t.update([cellSize(256, 256)]);
    await frame(400, () => t.render(scene(80)));
    expect(placements()).toHaveLength(0);
    expect(t.element("box:0")).toHaveStyle({ background: "#e18a32" });
  });
});

async function diagonal(
  t: Awaited<ReturnType<typeof fixture>>,
  check: (frame: AnimationFrame, bytes: Uint8Array) => void | Promise<void>,
) {
  let start = initialState();
  let fills = boxGraphics(t.term)(VIEWPORT.columns);
  let end = view(
    { ...start, boxes: slideDiagonal(start.boxes) },
    VIEWPORT.columns,
    fills,
  );
  let slide = animate(
    MOTION,
    (_: EmulatorExecution, frame) => {
      let bytes = t.render(end, frame.nextDeltaMs / 1000);
      if (frame.timeMs === MOTION.durationMs / 2) {
        // The diagonal crosses in three pairs. Only the half-turn meets in one spot.
        let positions = start.boxes.map(({ id }) => t.bounds(`box:${id}`));
        expect(positions.slice(0, 3)).toEqual(positions.slice(3));
        expect(new Set(positions.map((b) => b.x)).size).toBe(3);
      }
      return check(frame, bytes);
    },
  );
  await t.capture(async (scope) => {
    await scope.draw(view(start, VIEWPORT.columns, fills));
    let destination = t.element("box:0").bounds;
    await slide(scope);
    expect(t.element("box:5").bounds).toEqual(destination);
    if (fills) {
      let tan = t.screen.current().graphics.placements.find((p) =>
        p.imageId === fills[5].asset.id
      );
      expect(tan?.viewport).toMatchObject({
        column: destination.column,
        row: destination.row,
      });
      return;
    }
    expect(t.element("box:5")).toHaveStyle({ background: "#b88657" });
    expect(t.screen.current().graphics.placements).toHaveLength(0);
  });
}
