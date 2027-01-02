import "ghostwright/vitest";
import { expect, it } from "vitest";
import { close, fixed, grow, open } from "../../mod.ts";
import { fixture } from "./terminal.ts";

// Red covers the left or top of the shared cell. Blue covers the rest.
// The two glyphs paint the left (red) and lower (blue) portions respectively.
const splits = [
  // Exact eighths, including the two whole-cell controls.
  [0, 8, " ", " "],
  [1, 8, "▏", "▇"],
  [2, 8, "▎", "▆"],
  [3, 8, "▍", "▅"],
  [4, 8, "▌", "▄"],
  [5, 8, "▋", "▃"],
  [6, 8, "▊", "▂"],
  [7, 8, "▉", "▁"],
  [8, 8, " ", " "],

  // At a tie, round the left or lower portion up (§7.11).
  [1, 16, "▏", "▇"],
  [3, 16, "▎", "▇"],
  [5, 16, "▍", "▆"],
  [7, 16, "▌", "▅"],
  [9, 16, "▋", "▄"],
  [11, 16, "▊", "▃"],
  [13, 16, "▉", "▂"],
  [15, 16, "▉", "▁"],

  // Either side of each tie. Even a sliver keeps one eighth.
  [1, 32, "▏", "▇"],
  [3, 32, "▏", "▇"],
  [5, 32, "▏", "▇"],
  [7, 32, "▎", "▆"],
  [9, 32, "▎", "▆"],
  [11, 32, "▍", "▅"],
  [13, 32, "▍", "▅"],
  [15, 32, "▌", "▄"],
  [17, 32, "▌", "▄"],
  [19, 32, "▋", "▃"],
  [21, 32, "▋", "▃"],
  [23, 32, "▊", "▂"],
  [25, 32, "▊", "▂"],
  [27, 32, "▉", "▁"],
  [29, 32, "▉", "▁"],
  [31, 32, "▉", "▁"],
] as const;

for (let [n, d, left, lower] of splits) {
  it(`keeps the same seam in either paint order with ${n}/${d} red on the left`, async (test) => {
    await using t = await fixture(test, { viewport: { columns: 3, rows: 1 } });

    let paper = open("paper", {
      bg: "#000000",
      layout: { width: grow(), height: grow() },
    });
    let split = 1 + n / d;
    let red = open("red", {
      bg: "#ff0000",
      layout: { width: fixed(split), height: fixed(1) },
      floating: { x: 0, attachTo: "parent" },
    });
    let blue = open("blue", {
      bg: "#0000ff80",
      layout: { width: fixed(3 - split), height: fixed(1) },
      floating: { x: split, attachTo: "parent" },
    });

    await t.capture(async ({ draw }) => {
      await draw([paper, blue, close(), red, close(), close()]);
      let blueFirst = t.screen.cell(1, 0);

      await draw([paper, red, close(), blue, close(), close()]);
      let redFirst = t.screen.cell(1, 0);

      let colors = n === 0
        ? { background: "#000080" }
        : n === d
        ? { background: "#ff0000" }
        : { foreground: "#ff0000", background: "#000080" };
      expect(blueFirst).toHaveTextStyle(left, colors);
      expect(redFirst).toHaveTextStyle(left, colors);
    });
  });

  it(`keeps the same seam in either paint order with ${n}/${d} red on top`, async (test) => {
    await using t = await fixture(test, { viewport: { columns: 1, rows: 3 } });

    let paper = open("paper", {
      bg: "#000000",
      layout: { width: grow(), height: grow() },
    });
    let split = 1 + n / d;
    let red = open("red", {
      bg: "#ff0000",
      layout: { width: fixed(1), height: fixed(split) },
      floating: { y: 0, attachTo: "parent" },
    });
    let blue = open("blue", {
      bg: "#0000ff80",
      layout: { width: fixed(1), height: fixed(3 - split) },
      floating: { y: split, attachTo: "parent" },
    });

    await t.capture(async ({ draw }) => {
      await draw([paper, blue, close(), red, close(), close()]);
      let blueFirst = t.screen.cell(0, 1);

      await draw([paper, red, close(), blue, close(), close()]);
      let redFirst = t.screen.cell(0, 1);

      let colors = n === 0
        ? { background: "#000080" }
        : n === d
        ? { background: "#ff0000" }
        : { foreground: "#000080", background: "#ff0000" };
      expect(blueFirst).toHaveTextStyle(lower, colors);
      expect(redFirst).toHaveTextStyle(lower, colors);
    });
  });
}

it("respects paint order where the boxes overlap", async (test) => {
  await using t = await fixture(test, { viewport: { columns: 3, rows: 1 } });

  let paper = open("paper", {
    bg: "#000000",
    layout: { width: grow(), height: grow() },
  });
  let red = open("red", {
    bg: "#ff0000",
    layout: { width: fixed(2), height: fixed(1) },
    floating: { x: 0, attachTo: "parent" },
  });
  let blue = open("blue", {
    bg: "#0000ff80",
    layout: { width: fixed(2), height: fixed(1) },
    floating: { x: 1, attachTo: "parent" },
  });

  await t.capture(async ({ draw }) => {
    await draw([paper, blue, close(), red, close(), close()]);
    let blueFirst = t.screen.cell(1, 0);

    await draw([paper, red, close(), blue, close(), close()]);
    let redFirst = t.screen.cell(1, 0);

    expect(blueFirst).toHaveStyle({ background: "#ff0000" });
    expect(redFirst).toHaveStyle({ background: "#7f0080" });
  });
});

it("composites two translucent edges over the same paper", async (test) => {
  await using t = await fixture(test, { viewport: { columns: 3, rows: 1 } });

  let paper = open("paper", {
    bg: "#202020",
    layout: { width: grow(), height: grow() },
  });
  let red = open("red", {
    bg: "#ff000080",
    layout: { width: fixed(1 + 7 / 16), height: fixed(1) },
    floating: { x: 0, attachTo: "parent" },
  });
  let blue = open("blue", {
    bg: "#0000ff80",
    layout: { width: fixed(1 + 9 / 16), height: fixed(1) },
    floating: { x: 1 + 7 / 16, attachTo: "parent" },
  });

  await t.capture(async ({ draw }) => {
    await draw([paper, blue, close(), red, close(), close()]);
    let blueFirst = t.screen.cell(1, 0);

    await draw([paper, red, close(), blue, close(), close()]);
    let redFirst = t.screen.cell(1, 0);

    expect(blueFirst).toHaveTextStyle("▌", {
      foreground: "#901010",
      background: "#101090",
    });
    expect(redFirst.cells()).toEqual(blueFirst.cells());
  });
});

it("keeps the red fill where five nested boxes meet translucent blue in a row", async (test) => {
  await using t = await fixture(test, { viewport: { columns: 37, rows: 2 } });
  let layout = { direction: "ltr", width: grow(), height: grow() } as const;
  let ops = [
    open("row", { layout, bg: "#000000" }),
    open("group", { layout }),
    ...[1, 2, 3, 4, 5].flatMap((i) => [
      open("red" + i, { layout, bg: "#ff0000" }),
      close(),
    ]),
    close(),
    open("blue", { layout, bg: "#0000ff80" }),
    close(),
    open("spacer", { layout }),
    close(),
    close(),
  ];

  await t.capture(async ({ draw }) => {
    await draw(ops);
    expect(t.bounds("blue").x).toBe(12 + 171 / 512);
    expect(t.screen.cell(12, 0)).toHaveTextStyle("▍", {
      foreground: "#ff0000",
      background: "#000080",
    });
  });
});

it("keeps the red fill where five nested boxes meet translucent blue in a column", async (test) => {
  await using t = await fixture(test, { viewport: { columns: 2, rows: 37 } });
  let layout = { direction: "ttb", width: grow(), height: grow() } as const;
  let ops = [
    open("column", { layout, bg: "#000000" }),
    open("group", { layout }),
    ...[1, 2, 3, 4, 5].flatMap((i) => [
      open("red" + i, { layout, bg: "#ff0000" }),
      close(),
    ]),
    close(),
    open("blue", { layout, bg: "#0000ff80" }),
    close(),
    open("spacer", { layout }),
    close(),
    close(),
  ];

  await t.capture(async ({ draw }) => {
    await draw(ops);
    expect(t.bounds("blue").y).toBe(12 + 171 / 512);
    expect(t.screen.cell(0, 12)).toHaveTextStyle("▅", {
      foreground: "#000080",
      background: "#ff0000",
    });
  });
});

for (let axis of ["row", "column"] as const) {
  it(`keeps both solid colors where nested groups meet in a ${axis}`, async (test) => {
    let row = axis === "row";
    await using t = await fixture(test, {
      viewport: { columns: row ? 19 : 1, rows: row ? 1 : 19 },
    });
    let layout = {
      direction: row ? "ltr" : "ttb",
      width: grow(),
      height: grow(),
    } as const;
    let box = (id: string, bg: string) => [open(id, { layout, bg }), close()];

    await t.capture(async ({ draw }) => {
      await draw([
        open("paper", { layout, bg: "#101418" }),
        open("a", { layout }),
        ...box("a1", "#ff0000"),
        close(),
        open("b", { layout }),
        ...box("b1", "#0000ff"),
        ...box("b2", "#ff0000"),
        ...box("b3", "#0000ff"),
        close(),
        open("c", { layout }),
        ...box("c1", "#ff0000"),
        close(),
        close(),
      ]);
      // b3 ends and c1 starts two thirds of the way into this cell.
      let seam = t.screen.cell(row ? 12 : 0, row ? 0 : 12);
      if (row) {
        expect(seam).toHaveTextStyle("▋", {
          foreground: "#0000ff",
          background: "#ff0000",
        });
      } else {
        expect(seam).toHaveTextStyle("▃", {
          foreground: "#ff0000",
          background: "#0000ff",
        });
      }
    });
  });
}

it("uses the right box's start at a rounding tie in either paint order", async (test) => {
  await using t = await fixture(test, { viewport: { columns: 3, rows: 1 } });
  let paper = open("paper", {
    bg: "#000000",
    layout: { width: grow(), height: grow() },
  });
  // The accumulated end is one float below the start at 7/16.
  let red = open("red", {
    bg: "#ff0000",
    layout: { width: fixed(1 + 7 / 16 - 2 ** -23), height: fixed(1) },
    floating: { x: 0, attachTo: "parent" },
  });
  let blue = open("blue", {
    bg: "#0000ff80",
    layout: { width: fixed(1 + 9 / 16), height: fixed(1) },
    floating: { x: 1 + 7 / 16, attachTo: "parent" },
  });

  await t.capture(async ({ draw }) => {
    await draw([paper, blue, close(), red, close(), close()]);
    let blueFirst = t.screen.cell(1, 0);

    await draw([paper, red, close(), blue, close(), close()]);
    let redFirst = t.screen.cell(1, 0);

    expect(blueFirst).toHaveTextStyle("▌", {
      foreground: "#ff0000",
      background: "#000080",
    });
    expect(redFirst.cells()).toEqual(blueFirst.cells());
  });
});
