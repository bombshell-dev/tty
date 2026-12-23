import {
  animate,
  type AnimationFrame,
  type EmulatorExecution,
} from "ghostwright";
import {
  initialState,
  rotateGrid,
  slideDiagonal,
  view,
} from "../../examples/transitions/subcell.ts";
import "ghostwright/vitest";
import { describe, expect, it } from "vitest";
import { fixture } from "./terminal.ts";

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
});

async function diagonal(
  t: Awaited<ReturnType<typeof fixture>>,
  check: (frame: AnimationFrame) => void | Promise<void>,
) {
  let start = initialState();
  let end = view(
    { ...start, boxes: slideDiagonal(start.boxes) },
    VIEWPORT.columns,
  );
  let slide = animate(
    MOTION,
    (_: EmulatorExecution, frame) => {
      t.render(end, frame.nextDeltaMs / 1000);
      if (frame.timeMs === MOTION.durationMs / 2) {
        // The diagonal crosses in three pairs. Only the half-turn meets in one spot.
        let positions = start.boxes.map(({ id }) => t.bounds(`box:${id}`));
        expect(positions.slice(0, 3)).toEqual(positions.slice(3));
        expect(new Set(positions.map((b) => b.x)).size).toBe(3);
      }
      return check(frame);
    },
  );
  await t.capture(async (scope) => {
    await scope.draw(view(start, VIEWPORT.columns));
    let destination = t.element("box:0").bounds;
    await slide(scope);
    expect(t.element("box:5").bounds).toEqual(destination);
    expect(t.element("box:5")).toHaveStyle({ background: "#b88657" });
    expect(t.screen.current().graphics.placements).toHaveLength(0);
  });
}
