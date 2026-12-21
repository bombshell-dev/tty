import { animate, regionLocator, type TerminalColor } from "ghostwright";
import {
  initialState,
  rotateGrid,
  slideDiagonal,
  view,
} from "../../examples/transitions/subcell.ts";
import { close, fixed, grow, type Op, open, text } from "../../mod.ts";
import { TRUECOLOR_INFO } from "../caps.ts";
import { describe, it } from "../suite.ts";
import { expect, fixture } from "./terminal.ts";

const ROOT = { width: grow(), height: grow() };
const PAPER = "#121216";
const RED = "#ff0000";
const BLUE = "#0000ff";

describe("sub-cell edges in a terminal", () => {
  it("keeps a half-cell gap between two boxes", async (test) => {
    await using t = await fixture(test);
    let left = box("left", RED, { x: 0.25, y: 1 });
    let right = box("right", BLUE, { x: 3.75, y: 1 });

    await t.capture(async ({ draw }) => {
      // The shared cell is ¼ red, ½ paper, ¼ blue.
      await draw(scene(right, left));
      let gap = t.between("left", "right");
      expect(gap).toHaveTextStyle("▎", { foreground: RED, background: PAPER });
      expect(t.element("right")).toHaveEdgeStyle("left", { background: BLUE });

      await draw(scene(left, right));
      expect(t.between("left", "right").cells()).toEqual(gap.cells());
      expect(t.element("right")).toHaveEdgeStyle("left", { background: BLUE });
    });
  });

  it("keeps a half-cell gap between stacked boxes", async (test) => {
    await using t = await fixture(test);
    let top = box("top", RED, { x: 2, y: 0.25 });
    let bottom = box("bottom", BLUE, { x: 2, y: 2.75 });

    await t.capture(async ({ draw }) => {
      await draw(scene(top, bottom));
      let gap = t.between("top", "bottom");
      expect(gap).toHaveTextStyle("▆", { foreground: PAPER, background: RED });
      expect(t.element("bottom")).toHaveEdgeStyle("top", { background: BLUE });

      await draw(scene(bottom, top));
      expect(t.between("top", "bottom").cells()).toEqual(gap.cells());
      expect(t.element("bottom")).toHaveEdgeStyle("top", { background: BLUE });
    });
  });

  it("shows both colors when the rows meet", async (test) => {
    await using t = await fixture(test);
    let top = box("top", RED, { x: 2, y: 0.5 });
    let bottom = box("bottom", BLUE, { x: 2, y: 2.5 });

    await t.capture(async ({ draw }) => {
      await draw(scene(top, bottom));
      let seam = t.between("top", "bottom");
      expect(seam).toHaveTextStyle("▄", { foreground: BLUE, background: RED });
    });
  });

  it("keeps the gap when one box sits lower", async (test) => {
    await using t = await fixture(test);
    let left = box("left", RED, { x: 2.25, y: 2.5 });
    let right = box("right", BLUE, { x: 5.75, y: 2 });

    await t.capture(async ({ draw }) => {
      await draw(scene(right, left));
      let gap = t.between("left", "right");
      expect(gap).toHaveTextStyle("▎", { foreground: RED, background: PAPER });
      expect(t.element("right")).toHaveEdgeStyle("left", { background: BLUE });

      await draw(scene(left, right));
      expect(t.between("left", "right").cells()).toEqual(gap.cells());
      expect(t.element("right")).toHaveEdgeStyle("left", { background: BLUE });
    });
  });

  it("keeps the gap when stacked boxes are offset sideways", async (test) => {
    await using t = await fixture(test);
    let top = box("top", RED, { x: 1.5, y: 0.25 });
    let bottom = box("bottom", BLUE, { x: 2.5, y: 2.75 });

    await t.capture(async ({ draw }) => {
      await draw(scene(top, bottom));
      let gap = t.between("top", "bottom");
      expect(gap).toHaveTextStyle("▆", { foreground: PAPER, background: RED });
      expect(t.element("bottom")).toHaveEdgeStyle("top", { background: BLUE });

      await draw(scene(bottom, top));
      expect(t.between("top", "bottom").cells()).toEqual(gap.cells());
      expect(t.element("bottom")).toHaveEdgeStyle("top", { background: BLUE });
    });
  });
});

describe("repainting sub-cell edges", () => {
  it("clears and restores a marked link as an edge passes", async (test) => {
    await using t = await fixture(test);
    let href = "https://example.com/";
    let link = [text("cafe\u0301 menu", { href, underline: "solid" })];
    let card = box("card", RED, { x: 3.5 });

    await t.capture(async ({ draw }) => {
      await draw(scene(link));
      let before = t.element("root").edge("top");
      let prefix = t.screen.getByText("caf");
      let marked = before.cells()[prefix.bounds.width];
      expect(marked.text.normalize("NFC")).toBe("é");
      expect(marked.hyperlink).toBe(href);
      expect(marked.style.underline).toBe(1);

      await draw(scene(link, card));
      expect(t.screen.getByText("caf").cells()).toEqual(prefix.cells());
      let covered = t.element("card").edge("top").edge("left");
      expect(covered).toHaveTextStyle("▌", { underline: 0 });
      expect(covered.cells()[0].hyperlink).toBeUndefined();

      await draw(scene(link));
      expect(t.element("root").edge("top").cells()).toEqual(before.cells());
    });
  });

  it("clears old edges when a box shrinks and disappears", async (test) => {
    await using t = await fixture(test);
    let origin = { x: 2.5, y: 1.5 };
    let card = box("card", RED, origin);
    let small = box("card", RED, { ...origin, width: 1, height: 1 });
    let dot = box("dot", RED, { x: 2, y: 1, width: 1, height: 1 });

    await t.capture(async ({ draw }) => {
      await draw(scene());
      let empty = t.screen.current().lines;
      await draw(scene(dot));
      let oneCell = t.screen.current().lines;
      expect(t.element("dot")).toHaveStyle({ background: RED });

      await draw(scene(card));
      expect(t.element("card").edge("top")).toContainText("▄");

      await draw(scene(small));
      expect(t.screen.current().lines).toEqual(oneCell);
      await draw(scene());
      expect(t.screen.current().lines).toEqual(empty);
    });
  });

  it("keeps a nearly full corner painted until the box settles", async (test) => {
    await using t = await fixture(test);
    let size = { width: 4, height: 4 };
    let position = (x: number) =>
      scene(box("moving", RED, { ...size, x, y: x, moving: true }));
    let still = box("still", RED, { ...size, x: 1, y: 1 });

    await t.capture(async ({ draw, frame }) => {
      await draw(scene(still));
      let settled = t.screen.current().lines;
      await draw(position(1.01));
      let corner = t.element("moving").cells()[0];
      // Over 98% of the cell is red, including most of either side of the block.
      expect(redChannel(corner.style.background)).toBeGreaterThan(200);
      if (corner.text !== " ") {
        expect(redChannel(corner.style.foreground)).toBeGreaterThan(200);
      }

      await frame(0, () => t.render(position(1), 0.5));
      await frame(500, () => t.render(position(1)));
      expect(t.screen.current().lines).toEqual(settled);
    });
  });

  it("keeps the seam beside a moving label", async (test) => {
    await using t = await fixture(test);
    await slideLabel(t, { inset: 0, columns: [0, 1, 2] });
  });

  it("keeps the edge beside an inset label", async (test) => {
    await using t = await fixture(test);
    await slideLabel(t, { inset: 1, columns: [1, 2, 3] });
  });

  it("interrupts a shared edge only where a letter lands", async (test) => {
    await using t = await fixture(test);
    let left = box("left", RED, {
      y: 1,
      width: 3.3125,
      height: 3,
      moving: true,
    });
    let right = (label: string) =>
      box("right", "#00ff00", {
        x: 3.25,
        y: 1,
        height: 3,
        moving: true,
        label,
      });

    await t.capture(async ({ draw }) => {
      await draw(scene(right(""), left));
      let plain = t.element("right").edge("left");
      await draw(scene(right("X"), left));
      expect(t.element("right").edge("left").cells()).toEqual(plain.cells());
      expect(t.screen.getByText("X").bounds.column).toBe(
        plain.bounds.column + 1,
      );

      // With only two whole columns, a three-letter label must stay put.
      await draw(scene(right("XYZ"), left));
      let labelled = t.element("right").edge("left");

      expect(labelled.cells()[0]).not.toEqual(plain.cells()[0]);
      expect(labelled.edge("top")).toHaveTextStyle("▍", {
        foreground: RED,
        background: "#00ff00",
      });
      expect(labelled.cells().slice(1)).toEqual(plain.cells().slice(1));
    });
  });

  it("gives overlapping corners to the last box", async (test) => {
    await using t = await fixture(test);
    let red = box("red", RED, { x: 1.5, y: 1.5, moving: true });
    let blue = box("blue", BLUE, { x: 1.5, y: 1.5, moving: true });
    await t.capture(async ({ draw }) => {
      await draw(scene(red, blue));
      let corner = t.element("blue").edge("top").edge("left");
      expect(corner).toHaveTextStyle("▗", {
        foreground: BLUE,
        background: PAPER,
      });

      await draw(scene(blue, red));
      corner = t.element("red").edge("top").edge("left");
      expect(corner).toHaveTextStyle("▗", {
        foreground: RED,
        background: PAPER,
      });
    });
  });

  let moving = box("moving", RED, { x: 1.5, y: 1.5, moving: true });

  it("leaves a corner on the terminal's default background", async (test) => {
    await using t = await fixture(test);
    await t.capture(async ({ draw }) => {
      await draw([open("root", { layout: ROOT }), ...moving, close()]);
      let card = t.element("moving");
      expect(card.edge("top").edge("left")).toHaveTextStyle(" ", {
        background: "default",
      });
      expect(card.edge("bottom")).toHaveTextStyle(" ", { background: RED });
    });
  });

  it("uses ordinary edges on a 256-color terminal", async (test) => {
    await using t = await fixture(test, {
      terminfo: {
        ...TRUECOLOR_INFO,
        capabilities: { ...TRUECOLOR_INFO.capabilities, trueColor: false },
      },
    });
    await t.capture(async ({ draw }) => {
      await draw(scene(moving));
      let top = t.element("moving").edge("top");
      let paper = t.element("root").cells()[0].style.background;
      expect(top.edge("left")).toHaveTextStyle(" ", { background: paper });
      expect(top.cells()[1]).toMatchObject({
        text: "▄",
        style: {
          foreground: { kind: "palette" },
          background: { kind: "palette" },
        },
      });
    });
  });

  it("keeps fractional edges inside their clip", async (test) => {
    await using t = await fixture(test);
    await t.capture(async ({ draw }) => {
      await draw(scene([
        open("clip", {
          layout: { width: fixed(4), height: grow() },
          clip: { horizontal: true },
        }),
        ...box("moving", RED, {
          x: 1.5,
          y: 1.5,
          moving: true,
          clipped: true,
        }),
        close(),
      ]));
      let edge = t.element("clip").edge("right");
      expect(t.element("moving").edge("bottom").edge("right")).toHaveStyle({
        background: RED,
      });
      let outside = t.screen.getBy(regionLocator({
        ...edge.bounds,
        column: edge.bounds.column + 1,
      }));
      expect(outside).toHaveStyle({ background: PAPER });
      expect(outside.text().trim()).toBe("");
    });
  });
});

describe("sub-cell demo", () => {
  it("keeps the hints clear of a diagonal slide at 39 columns", async (test) => {
    let viewport = { columns: 39, rows: 14 };
    await using t = await fixture(test, { viewport });
    let start = initialState();
    let end = { ...start, boxes: slideDiagonal(start.boxes) };
    let topLeft = `box:${end.boxes[0].id}`;

    let slide = animate({ durationMs: 500, fps: 64 }, (_, { nextDeltaMs }) => {
      t.render(view(end, viewport.columns), nextDeltaMs / 1000);
      return t.element(topLeft).edge("top").edge("left");
    });

    await t.capture(async (scope) => {
      await scope.draw(view(start, viewport.columns));
      let corners = await slide(scope);
      let lastMoving = corners[corners.length - 2];
      expect(lastMoving).not.toHaveStyle({ background: PAPER });
      expect(t.element("grid").edge("top").text().trim()).toBe("");
      expect(t.element("hintbar")).toContainText("q quit");
    });
  });

  it("brings all six boxes through the center of a half-turn", async (test) => {
    let viewport = { columns: 39, rows: 14 };
    await using t = await fixture(test, { viewport });
    let start = initialState();
    let end = { ...start, boxes: rotateGrid(start.boxes) };
    let positions = () =>
      start.boxes.map(({ id }) => t.element(`box:${id}`).bounds);

    await t.capture(async (scope) => {
      await scope.draw(view(start, viewport.columns));
      let slots = positions();
      let orange = t.element("box:0").cells()[0].style.background;
      let center = { ...slots[1], row: (slots[1].row + slots[4].row) / 2 };

      let turn = animate(
        { durationMs: 500, fps: 64 },
        (_, { timeMs, nextDeltaMs }) => {
          t.render(view(end, viewport.columns), nextDeltaMs / 1000);
          if (timeMs === 250) {
            expect(positions()).toEqual(slots.map(() => center));
            expect(t.element("box:0")).toHaveStyle({ background: orange });
          }
        },
      );

      await turn(scope);
      expect(positions()).toEqual(slots.toReversed());
    });
  });
});

function redChannel(color: TerminalColor) {
  return color.kind === "rgb" ? color.red : 0;
}

// Draw the same boxes twice. Only the four cells spelling Save may differ.
async function slideLabel(
  t: Awaited<ReturnType<typeof fixture>>,
  { inset, columns }: { inset: number; columns: number[] },
) {
  function pair(x: number, y: number, label: string) {
    let left = box("left" + y, RED, {
      x,
      y,
      width: 5.5,
      moving: true,
      label,
      inset,
    });
    let right = box("right" + y, BLUE, { x: x + 5.5, y, moving: true });
    return [...left, ...right];
  }

  let at = (x: number) => scene(pair(x, 0, ""), pair(x, 3, "Save"));
  function checkLabel() {
    let rows = t.screen.current().lines;
    let plain = rows[0].cells;
    let labelled = rows[3].cells;
    let label = t.screen.getByText("Save", {
      within: t.element("left3").edge("top").bounds,
    });
    let start = label.bounds.column;
    let end = start + label.bounds.width;
    // A letter must not replace either edge of the unlabelled box.
    expect(plain[start].text).toBe(" ");
    expect(plain[end - 1].text).toBe(" ");
    expect(labelled.slice(0, start)).toEqual(plain.slice(0, start));
    expect(labelled.slice(end)).toEqual(plain.slice(end));
    expect(rows[4].cells).toEqual(rows[1].cells);
    return start;
  }

  let slide = animate({ durationMs: 500, fps: 64 }, (_, { nextDeltaMs }) => {
    // TTY advances its clock after painting each draw.
    t.render(at(2), nextDeltaMs / 1000);
    return checkLabel();
  });

  await t.capture(async (scope) => {
    await scope.draw(at(0));
    expect(checkLabel()).toBe(inset);
    let positions = await slide(scope);
    expect([...new Set(positions)]).toEqual(columns);
  });
}

function scene(...children: Op[][]): Op[] {
  return [
    open("root", { layout: ROOT, bg: PAPER }),
    ...children.flat(),
    close(),
  ];
}

function box(
  id: string,
  bg: string,
  {
    x = 0,
    y = 0,
    width = 3,
    height = 2,
    moving = false,
    label = "",
    inset = 0,
    clipped = false,
  },
): Op[] {
  return [
    open(id, {
      layout: {
        width: fixed(width),
        height: fixed(height),
        padding: { left: inset },
      },
      floating: {
        x,
        y,
        attachTo: "parent",
        clipTo: clipped ? "attached-parent" : undefined,
      },
      bg,
      transition: moving
        ? { duration: 0.5, properties: ["position"] }
        : undefined,
    }),
    ...(label ? [text(label)] : []),
    close(),
  ];
}
