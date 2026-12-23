import { close, fixed, grow, type Op, open, text } from "../../mod.ts";
import "ghostwright/vitest";
import { describe, expect, it } from "vitest";
import { fixture } from "./terminal.ts";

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

  it("keeps the paper outside overlapping edges", async (test) => {
    await using t = await fixture(test);
    // Red extends farther left and stops at the same bottom edge as blue.
    let back = box("back", BLUE, { x: 1.5, y: 1.25 });
    let front = box("front", RED, { x: 1.25, y: 1.25 });
    // As in the diagonal slide, a whole-cell box draws between the two.
    let other = box("other", BLUE, { x: 7, y: 1 });

    let overlap = () =>
      t.screen.region({ column: 1, row: 1, width: 4, height: 3 });

    await t.capture(async ({ draw }) => {
      await draw(scene(front));
      let red = overlap();
      await draw(scene(back, front));
      let together = overlap();
      await draw(scene(back, other, front));
      let actual = overlap();
      expect(actual.cells()).toEqual(together.cells());
      expect(actual.edge("left").cells()).toEqual(red.edge("left").cells());
      expect(t.screen.cell(1, 2)).toHaveTextStyle("▎", {
        foreground: PAPER,
        background: RED,
      });
      expect(t.screen.cell(2, 3)).toHaveTextStyle("▆", {
        foreground: PAPER,
        background: RED,
      });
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
});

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
  },
): Op[] {
  return [
    open(id, {
      layout: {
        width: fixed(width),
        height: fixed(height),
      },
      floating: {
        x,
        y,
        attachTo: "parent",
      },
      bg,
    }),
    close(),
  ];
}
