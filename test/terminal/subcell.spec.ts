import {
  animate,
  type EmulatorExecution,
  type TerminalColor,
} from "ghostwright";
import { close, fit, fixed, grow, type Op, open, text } from "../../mod.ts";
import { TRUECOLOR_INFO } from "../caps.ts";
import "ghostwright/vitest";
import { afterAll, describe, expect, it, type TestContext } from "vitest";
import { cellSize, fixture, KITTY } from "./terminal.ts";

const ROOT = { width: grow(), height: grow() };
const PAPER = "#121216";
const RED = "#ff0000";
const BLUE = "#0000ff";

describe("sub-cell edges in a terminal", () => {
  it("keeps the seams of three equal columns crisp", async (test) => {
    await using t = await fixture(test, { viewport: { columns: 80, rows: 3 } });
    let columns = (moving: boolean) => [
      open("row", { layout: { ...ROOT, direction: "ltr" }, bg: PAPER }),
      ...[RED, "#00ff00", BLUE].flatMap((bg, i) => [
        open("column" + i, {
          layout: ROOT,
          bg,
          transition: moving
            ? { duration: 0.5, properties: ["width"] }
            : undefined,
        }),
        close(),
      ]),
      close(),
    ];

    await t.capture(async ({ draw }) => {
      await draw(columns(true));
      expect(await draw(columns(false))).toHaveLength(0);
      // Clay divides 80 into thirds. Each seam cell must show both neighbors.
      expect(t.screen.cell(26, 1)).toHaveTextStyle("▋", {
        foreground: RED,
        background: "#00ff00",
      });
      expect(t.screen.cell(53, 1)).toHaveTextStyle("▍", {
        foreground: "#00ff00",
        background: BLUE,
      });
    });
  });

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
    let left = (moving = false) =>
      box("left", RED, { x: 2.25, y: 2.5, moving });
    let right = (moving = false) =>
      box("right", BLUE, { x: 5.75, y: 2, moving });

    await t.capture(async ({ draw }) => {
      await draw(scene(left(true), right(true)));
      let reference = t.screen.current().lines;
      let bounds = [t.bounds("left"), t.bounds("right")];
      await draw(scene(right(), left()));
      expect([t.bounds("left"), t.bounds("right")]).toEqual(bounds);
      expect(t.screen.current().lines).toEqual(reference);
      let gap = t.between("left", "right");
      expect(gap).toHaveTextStyle("▎", { foreground: RED, background: PAPER });
      expect(t.element("right")).toHaveEdgeStyle("left", { background: BLUE });
      // The lower half of the corner is three quarters red.
      expect(t.screen.cell(2, 2)).toHaveTextStyle("▄", {
        foreground: "#c40506",
        background: PAPER,
      });

      await draw(scene(left(), right()));
      expect(t.screen.current().lines).toEqual(reference);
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
      let edge = t.element("bottom").edge("top");
      expect(edge.edge("left")).toHaveTextStyle("▐", {
        foreground: BLUE,
        background: PAPER,
      });
      expect(edge.edge("right")).toHaveStyle({ background: BLUE });

      await draw(scene(bottom, top));
      expect(t.between("top", "bottom").cells()).toEqual(gap.cells());
      expect(t.element("bottom").edge("top").cells()).toEqual(edge.cells());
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

  it("keeps the seam when the red edge erases a letter", async (test) => {
    await using t = await fixture(test);
    let left = box("left", RED, { y: 1, width: 3.3125, height: 3 });
    let right = (label: string) =>
      box("right", "#00ff00", { x: 3.25, y: 1, height: 3, label });

    await t.capture(async ({ draw }) => {
      await draw(scene(right(""), left));
      let seam = t.element("right").edge("left");
      expect(seam).toHaveTextStyle("▍", {
        foreground: RED,
        background: "#00ff00",
      });

      await draw(scene(right("X"), left));
      expect(t.element("right").edge("left").cells()).toEqual(seam.cells());
      expect(t.screen.getByText("X").bounds.column).toBe(
        seam.bounds.column + 1,
      );

      // Only two whole columns fit. Red paints over X in the shared cell.
      await draw(scene(right("XYZ"), left));
      expect(t.screen.getByText("YZ").bounds.column).toBe(
        seam.bounds.column + 1,
      );
      expect(t.element("right").edge("left").cells()).toEqual(seam.cells());
    });
  });

  it("keeps a wide character over a fractional corner in its second cell", async (test) => {
    await using t = await fixture(test);
    let corner = box("corner", RED, { x: 1.5, y: 0.5 });
    let label = [
      open("label", {
        layout: { width: fixed(2), height: fixed(1) },
        floating: { x: 0, y: 0, attachTo: "parent" },
      }),
      text("中"),
      close(),
    ];

    await t.capture(async ({ draw }) => {
      await draw(scene(corner));
      expect(t.screen.cell(1, 0)).toHaveTextStyle("▗", {
        foreground: RED,
        background: PAPER,
      });
      for (let layers of [[corner, label], [label, corner]]) {
        await draw(scene(...layers));
        expect(t.element("label").cells()).toMatchObject([
          { text: "中", width: 2 },
          { width: 0 },
        ]);
      }
    });
  });

  it("draws the same outline with a second box hidden underneath", async (test) => {
    await using t = await fixture(test);
    let red = box("red", RED, { x: 1.5, y: 1.5 });
    let blue = box("blue", BLUE, { x: 1.5, y: 1.5 });

    let orders = [[blue, red, BLUE], [red, blue, RED]] as const;
    await t.capture(async ({ draw }) => {
      for (let [front, back, color] of orders) {
        await draw(scene(front));
        let alone = t.screen.current().lines;
        await draw(scene(back, front));
        expect(t.screen.current().lines).toEqual(alone);
        for (let [row, glyph] of ["▗", "▐", "▝"].entries()) {
          expect(t.screen.cell(1, 1 + row)).toHaveTextStyle(glyph, {
            foreground: color,
            background: PAPER,
          });
        }
      }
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
      let outside = t.screen.region({
        ...edge.bounds,
        column: edge.bounds.column + 1,
      });
      expect(outside).toHaveStyle({ background: PAPER });
      expect(outside.text().trim()).toBe("");
    });
  });
});

describe("ordinary backgrounds with Kitty enabled", () => {
  it("fits a wide character and keeps the gap clear with padding", async (test) => {
    expect(await slideFittedLabel(test, "中", 1)).toEqual([]);
  });

  describe("fitted labels without padding", () => {
    // it.fails inverts every error. Check the same capture promises outside
    // it.fails so only the final edge assertion can fail without breaking CI.
    let captures: Promise<number[]>[] = [];
    afterAll(async () => {
      await Promise.all(captures);
    });

    it.fails.for([
      { kind: "ASCII label", label: "Hi" },
      { kind: "wide character", label: "中" },
    ])(
      "keeps a fitted $kind inside fractional edges",
      async ({ label }, test) => {
        let capture = slideFittedLabel(test, label, 0);
        captures.push(capture);
        let changed = await capture;
        expect(changed, "Frames where the label replaces an edge").toEqual([]);
      },
    );
  });

  it("keeps the paper below overlapping boxes without a cell size", async (test) => {
    await using t = await fixture(test);
    t.update([KITTY]);
    let back = box("back", BLUE, { x: 3, y: 1.25 });
    let front = box("front", RED, { x: 1, y: 1.25 });

    await t.capture(async ({ draw }) => {
      await draw(scene(back, front));
      // Both boxes stop a quarter of the way down row 3.
      expect(t.screen.cell(3, 3)).toHaveTextStyle("▆", {
        foreground: PAPER,
        background: RED,
      });
      expect(t.screen.cell(4, 3)).toHaveTextStyle("▆", {
        foreground: PAPER,
        background: BLUE,
      });
      expect(t.screen.current().graphics.placements).toHaveLength(0);
    });
  });
});

function redChannel(color: TerminalColor) {
  return color.kind === "rgb" ? color.red : 0;
}

// The lower row is the same rectangle without text. A label can replace
// solid red cells without changing the outline, but it erases a block edge.
async function slideFittedLabel(test: TestContext, label: string, pad: number) {
  await using t = await fixture(test);
  t.update([KITTY, cellSize(10, 20)]);
  let changed: number[] = [];
  let width = 2 + 2 * pad;

  function pair(edge: number) {
    return scene([
      open("card", {
        layout: {
          width: fit(),
          height: fit(),
          padding: { left: pad, right: pad, bottom: 1 },
        },
        floating: { x: edge - width, y: 1, attachTo: "parent" },
        bg: RED,
      }),
      text(label),
      close(),
    ], box("neighbor", BLUE, { x: edge + 0.5, y: 1 }));
  }

  await t.capture(async ({ frame }) => {
    for (let step = 0; step < 16; step++) {
      let edge = 4 + step / 4;
      await frame(step * 100, () => t.render(pair(edge)));
      expect(t.bounds("card").width).toBe(width);
      let top = t.element("card").edge("top");
      let ink = t.screen.getByText(label, { within: top.bounds });
      expect(ink.cells().map((c) => c.width)).toEqual(
        label === "中" ? [2, 0] : [1, 1],
      );

      let { lines, graphics } = t.screen.current();
      let start = ink.bounds.column;
      let drawn = lines[1].cells;
      let plain = lines[2].cells;
      expect(drawn.slice(0, start)).toEqual(plain.slice(0, start));
      expect(drawn.slice(start + 2)).toEqual(plain.slice(start + 2));
      expect(start).toBe(Math.ceil(edge - width - 0.5) + pad);
      // A wide glyph uses the lead cell's background in both columns.
      let inkCells = ink.cells();
      for (let i = 0; i < 2; i++) {
        let under = plain[start + (label === "中" ? 0 : i)];
        // The right half block keeps its fill in the foreground.
        let color = under.text === "▐"
          ? under.style.foreground
          : under.style.background;
        expect(inkCells[i].style.background).toEqual(color);
      }
      let replacesEdge = plain.slice(start, start + 2).some((c) =>
        c.text !== " "
      );
      if (replacesEdge) changed.push(step + 1);
      // Never let the expected failure hide damage on a whole-cell draw.
      if (pad || Number.isInteger(edge)) {
        expect(replacesEdge).toBe(false);
        expect(ink).toHaveStyle({ background: RED });
      }

      let column = Math.floor(edge);
      if (edge % 1 === 0.25) {
        expect(graphics.placements).toHaveLength(0);
        expect(t.screen.cell(column, 2)).toHaveTextStyle("▎", {
          foreground: RED,
          background: PAPER,
        });
        continue;
      }

      expect(graphics.placements).toHaveLength(0);
      // Check the bare gap even when the label overwrote part of it above.
      if (edge % 1 === 0.75) {
        expect(t.screen.cell(column, 2)).toHaveTextStyle("▊", {
          foreground: RED,
          background: PAPER,
        });
        expect(t.screen.cell(column + 1, 2)).toHaveTextStyle("▎", {
          foreground: PAPER,
          background: BLUE,
        });
      } else {
        let right = edge % 1 === 0;
        expect(t.screen.cell(column, 2)).toHaveTextStyle(right ? "▐" : "▌", {
          foreground: right ? BLUE : RED,
          background: PAPER,
        });
      }
    }
  });
  if (test.task.fails && changed.length) {
    // A different set of affected frames needs a fresh look at the trace.
    expect(changed).toEqual([2, 3, 4, 6, 7, 8, 10, 11, 12, 14, 15, 16]);
    await test.annotate(
      `Known defect — ${label} replaces a fractional edge in frames ${
        changed.join(", ")
      }.`,
    );
  }
  return changed;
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

  let slide = animate(
    { durationMs: 500, fps: 64 },
    (_: EmulatorExecution, { nextDeltaMs }) => {
      // TTY advances its clock after painting each draw.
      t.render(at(2), nextDeltaMs / 1000);
      return checkLabel();
    },
  );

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
