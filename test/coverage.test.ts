import { describe, expect, it } from "./suite.ts";
import { createTerm } from "../term.ts";
import {
  close,
  fixed,
  grow,
  type Op,
  open,
  percent,
  type Text,
  text,
  type Transition,
} from "../ops.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { print } from "./print.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

const LABELS = ["zero", "one", "two-long", "three"];

// a 4-row panel floating at y over a 12×4 grid, one label per row
function panel(y: number): Op[] {
  return [
    open("root", { layout: { width: grow(), height: grow() } }),
    open("panel", {
      layout: { width: fixed(10), height: fixed(4), direction: "ttb" },
      floating: { x: 0, y, attachTo: "root" },
    }),
    ...LABELS.flatMap((label, i) => [
      open(`row${i}`, { layout: { width: grow(), height: fixed(1) } }),
      text(label),
      close(),
    ]),
    close(),
    close(),
  ];
}

async function draw(ops: Op[], width: number, height: number) {
  let term = await createTerm({ width, height });
  return trim(print(decode(term.render(ops).output), width, height));
}

async function over(
  ops: Op[],
  [width, height]: [number, number],
  [x, y]: [number, number],
  ids: string[],
) {
  let term = await createTerm({ width, height });
  return term.render(ops, { pointer: { x, y, down: false } }).events
    .map((event) => event.id)
    .filter((id) => ids.includes(id));
}

describe("cell coverage", () => {
  it("clips the rows of a panel that sit above the top edge", async () => {
    expect(await draw(panel(-2.5), 12, 4)).toEqual(
      ["three", "", "", ""].join("\n"),
    );
  });

  it("draws an edge more than halfway into a cell from the next cell", async () => {
    expect(await draw(panel(0.7), 12, 4)).toEqual(
      ["", "zero", "one", "two-long"].join("\n"),
    );
  });

  it("draws an edge exactly halfway into a cell from that cell", async () => {
    expect(await draw(panel(0.5), 12, 4)).toEqual(
      ["zero", "one", "two-long", "three"].join("\n"),
    );
  });

  it("fits all four corners of a transitioning box at rest", async () => {
    let term = await createTerm({
      width: 4,
      height: 3,
      terminfo: TRUECOLOR_INFO,
    });
    let box = (offset: number, ...behind: Op[]): Op[] => [
      open("root", {
        layout: { width: grow(), height: grow() },
        bg: "#121216",
      }),
      ...behind,
      open("box", {
        layout: { width: fixed(3), height: fixed(2) },
        floating: { x: offset, y: offset, attachTo: "parent" },
        bg: "#ff0000",
        transition: { duration: 0.5, properties: ["position"] },
      }),
      close(),
      close(),
    ];

    let frame = term.render(box(0.25));
    expect(trim(print(decode(frame.output), 4, 3))).toEqual(
      ["▎▆▆▎", "▎  ▎", "▆▆▆▎"].join("\n"),
    );
    // print() strips colors. Check the top-left corner by drawing its exact
    // match underneath it. The background of ▎ is 3/4 red and 1/4 paper.
    let corner = text("▎", { color: "#121216", bg: "#c40506" });
    expect(term.render(box(0.25, corner)).output).toHaveLength(0);

    term.update([{ type: "capability", key: "kitty-graphics", value: true }]);
    let fallback = term.render(box(0.25), { mode: "line" });
    expect(trim(print(decode(fallback.output), 4, 3))).toEqual(
      ["▎▆▆▎", "▎  ▎", "▆▆▆▎"].join("\n"),
    );
    term.update([{ type: "capability", key: "kitty-graphics", value: false }]);

    // A half-cell offset puts an exact quadrant in each corner.
    term.render(box(0.5), { deltaTime: 0.5 });
    let settled = term.render(box(0.5), { mode: "line", deltaTime: 0.5 });
    expect(trim(print(decode(settled.output), 4, 3))).toEqual(
      ["▗▄▄▖", "▐  ▌", "▝▄▄▘"].join("\n"),
    );
  });

  it("leaves letters under moving corners and clears them under edges", async () => {
    let term = await createTerm({
      width: 3,
      height: 3,
      terminfo: TRUECOLOR_INFO,
    });
    let frame = term.render([
      open("root", {
        layout: { width: grow(), height: grow() },
        bg: "#121216",
      }),
      text("ABC"),
      open("box", {
        layout: { width: fixed(2), height: fixed(2) },
        floating: { x: 0.5, y: 0.5, attachTo: "parent" },
        bg: "#ff0000",
        transition: { duration: 0.5, properties: ["position"] },
      }),
      close(),
      close(),
    ]);
    expect(trim(print(decode(frame.output), 3, 3))).toEqual(
      ["A▄C", "▐ ▌", "▝▄▘"].join("\n"),
    );
  });

  describe("fractional rectangles sharing a cell", () => {
    let paper = "#121216";
    let transition: Transition = { duration: 0.5, properties: ["position"] };

    function box(
      id: string,
      bg: string,
      start: number,
      end: number,
      { vertical = false, ordinary = false, label }: {
        vertical?: boolean;
        ordinary?: boolean;
        label?: Text;
      } = {},
    ): Op[] {
      let size = fixed(end - start);
      return [
        open(id, {
          layout: vertical
            ? { width: fixed(1), height: size }
            : { width: size, height: fixed(1) },
          floating: {
            x: vertical ? 0 : start,
            y: vertical ? start : 0,
            attachTo: "parent",
          },
          bg,
          // Rounded boxes use the ordinary edge rules even on truecolor terminals.
          cornerRadius: ordinary ? { tl: 1 } : undefined,
          transition: ordinary ? undefined : transition,
        }),
        ...(label ? [label] : []),
        close(),
      ];
    }

    let red = box("red", "#ff0000", 0, 1.25);
    let green = box("green", "#00ff00", 1.25, 3);
    let split = text("▎", { color: "#ff0000", bg: "#00ff00" });

    async function expectStrip(
      vertical: boolean,
      cells: Text[],
      ...boxes: Op[][]
    ) {
      let width = vertical ? 1 : cells.length,
        height = vertical ? cells.length : 1;
      let term = await createTerm({ width, height, terminfo: TRUECOLOR_INFO });
      let root = open("root", {
        layout: {
          width: grow(),
          height: grow(),
          direction: vertical ? "ttb" : "ltr",
        },
        bg: paper,
      });
      let frame = term.render([root, ...boxes.flat(), close()]);
      expect(frame.errors).toEqual([]);
      expect(print(decode(frame.output), width, height)).toEqual(
        cells.map((cell) => cell.content).join(vertical ? "\n" : ""),
      );
      // print() strips colors. Repainting the expected cells should change nothing.
      let layout = { width: fixed(1), height: fixed(1) };
      let expected = cells.flatMap((cell, i) => [
        open(`cell${i}`, { layout }),
        cell,
        close(),
      ]);
      expect(term.render([root, ...expected, close()]).output).toHaveLength(0);
    }

    function expectMiddle(middle: Text, ...boxes: Op[][]) {
      return expectStrip(false, [
        text(" ", { bg: "#ff0000" }),
        middle,
        text(" ", { bg: "#00ff00" }),
      ], ...boxes);
    }

    it("blends a straight edge that falls between eighths", async () => {
      // Five sixteenths of red occupy five sixths of a three-eighths block.
      let edge = text("▍", { color: "#d80304", bg: "#121216" });
      await expectMiddle(
        edge,
        box("red", "#ff0000", 0, 1.3125),
        box("green", "#00ff00", 2, 3),
      );
    });

    it("keeps the paper between a fitted edge and an ordinary edge", async () => {
      let ordinary = box("fixed", "#00ff00", 1.75, 3, { ordinary: true });
      let gap = text("▍", { color: "#ff0000", bg: paper });
      // Rounding up blends the ink. Rounding down blends the paper.
      for (let amount of [5 / 16, 13 / 32]) {
        let moving = box("red", "#ff0000", 0, 1 + amount);
        await expectMiddle(gap, moving, ordinary);
        await expectMiddle(gap, ordinary, moving);
      }
    });

    it("keeps the tint on the original ink and paper when a gap opens", async () => {
      let tint = box("tint", "#0000ff80", 1, 2);
      let right = box("fixed", "#00ff00", 1.75, 3, { ordinary: true });
      let gap = text("▍", { color: "#7f0080", bg: "#09098b" });
      // The first edge rounds up, the second down, the third uses no fit.
      for (let amount of [5 / 16, 13 / 32, 3 / 8]) {
        let left = box("red", "#ff0000", 0, 1 + amount, {
          ordinary: amount === 3 / 8,
        });
        await expectMiddle(gap, left, tint, right);
      }
    });

    it("keeps the right half's original colors when a gap opens on its left", async () => {
      let left = box("fixed", "#ff0000", 0, 1.25, { ordinary: true });
      let gap = text("▌", { color: paper, bg: "#00ff00" });
      for (let start of [1.46875, 1.5, 1.53125]) {
        let right = box("moving", "#00ff00", start, 3);
        await expectMiddle(gap, right, left);
        await expectMiddle(gap, left, right);
      }
    });

    for (let vertical of [false, true]) {
      let axis = vertical ? "vertical" : "horizontal";

      it(`keeps a ${axis} gap when a moving sliver rounds to zero`, async () => {
        let moving = vertical
          ? box("red", "#ff0000", 0, 1 + 1 / 32, { vertical })
          : box("green", "#00ff00", 2 - 1 / 32, 3);
        let ordinary = vertical
          ? box("green", "#00ff00", 1.75, 3, { vertical, ordinary: true })
          : box("red", "#ff0000", 0, 1.25, { ordinary: true });
        let cells = [
          text(" ", { bg: "#ff0000" }),
          vertical
            ? text("▂", { color: "#00ff00", bg: paper })
            : text("▎", { color: "#ff0000", bg: paper }),
          text(" ", { bg: "#00ff00" }),
        ];
        await expectStrip(vertical, cells, moving, ordinary);
        await expectStrip(vertical, cells, ordinary, moving);
      });

      it(`keeps the brighter edge at a ${axis} gap centered on 7/8`, async () => {
        let dim = box("dim", "#101010", 0, 1.875 - 1 / 128, { vertical });
        let bright = box("bright", "#ffffff", 1.875 + 1 / 128, 3, { vertical });
        // White covers 15/16 of the last eighth. The rest is paper.
        let cells = [
          text(" ", { bg: "#101010" }),
          vertical
            ? text("▁", { color: "#f0f0f0", bg: paper })
            : text("▉", { color: paper, bg: "#f0f0f0" }),
          text(" ", { bg: "#ffffff" }),
        ];
        await expectStrip(vertical, cells, dim, bright);
        await expectStrip(vertical, cells, bright, dim);
      });
    }

    it("prefers a horizontal gap between two diagonal corners", async () => {
      let term = await createTerm({
        width: 3,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      let layout = { width: fixed(1.25), height: fixed(1.25) };
      let frame = term.render([
        open("root", {
          layout: { width: grow(), height: grow() },
          bg: "#000000",
        }),
        open("red", { layout, bg: "#ff0000", transition }),
        close(),
        open("green", {
          layout,
          bg: "#00ff00",
          transition,
          floating: { x: 1.75, y: 1.75, attachTo: "parent" },
        }),
        close(),
        close(),
      ]);
      expect(trim(print(decode(frame.output), 3, 3))).toEqual(
        [" ▎", "▆▆▂", " ▊"].join("\n"),
      );
    });

    it("shows both touching edges in either paint order", async () => {
      await expectMiddle(split, red, green);
      await expectMiddle(split, green, red);
    });

    for (let vertical of [false, true]) {
      let axis = vertical ? "row" : "column";
      it(`keeps both solid colors at a fractional ${axis} seam`, async () => {
        let first = box("red", "#ff0000", 0, 1.3125, { vertical });
        let second = box("green", "#00ff00", 1.3125, 3, { vertical });
        let seam = vertical
          ? text("▆", { color: "#00ff00", bg: "#ff0000" })
          : text("▍", { color: "#ff0000", bg: "#00ff00" });
        let cells = [
          text(" ", { bg: "#ff0000" }),
          seam,
          text(" ", { bg: "#00ff00" }),
        ];
        await expectStrip(vertical, cells, first, second);
        await expectStrip(vertical, cells, second, first);
      });
    }

    it("keeps a partly covered label's inherited seam color", async () => {
      // Neither edge falls on an eighth. The upper red box erases only X.
      for (let label of [undefined, text("XY")]) {
        await expectStrip(
          false,
          [
            text(" ", { bg: "#ff0000" }),
            text("▍", { color: "#ff0000", bg: "#00ff00" }),
            text(label ? "Y" : " ", { bg: "#00ff00" }),
          ],
          box("green", "#00ff00", 1.28, 3, { label }),
          box("red", "#ff0000", 0, 1.3125),
        );
      }
    });

    it("keeps both touching colors beside a label", async () => {
      await expectStrip(
        false,
        [
          ...[..."Save"].map((ch) => text(ch, { bg: "#ff0000" })),
          split,
          text(" ", { bg: "#00ff00" }),
        ],
        box("left", "#ff0000", 0, 4.25, { label: text("Save") }),
        box("right", "#00ff00", 4.25, 6),
      );
    });

    it("leaves text visible when the overlapping edge rounds to zero", async () => {
      await expectStrip(
        false,
        [
          text(" ", { bg: "#ff0000" }),
          text("X", { bg: "#00ff00" }),
          text("Y", { bg: "#00ff00" }),
        ],
        box("green", "#00ff00", 1 + 1 / 64, 3, { label: text("XY") }),
        box("red", "#ff0000", 0, 1 + 1 / 32),
      );
    });

    it("preserves an explicit text background under the later edge", async () => {
      await expectStrip(
        false,
        [
          text(" ", { bg: "#ff0000" }),
          text("▍", { color: "#ff0000", bg: "#0000ff" }),
          text("Y", { bg: "#0000ff" }),
        ],
        box("green", "#00ff00", 1.25, 3, {
          label: text("XY", { bg: "#0000ff" }),
        }),
        box("red", "#ff0000", 0, 1.3125),
      );
    });

    it("moves every line of a label together or leaves them all in place", async () => {
      let term = await createTerm({
        width: 15,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      function paragraph(middle: string) {
        let frame = term.render([
          open("root", {
            layout: { width: grow(), height: grow() },
            bg: paper,
          }),
          open("box", {
            layout: { width: fixed(12), height: fixed(3) },
            floating: { x: 1.25, attachTo: "parent" },
            bg: "#ff0000",
          }),
          text(["save", middle, "or go back"].join("\n")),
          close(),
          close(),
        ], { mode: "line" });
        return trim(print(decode(frame.output), 15, 3));
      }
      expect(paragraph("your changes")).toEqual(
        [" save        ▎", " your changes▎", " or go back  ▎"].join("\n"),
      );
      expect(paragraph("changes")).toEqual(
        [" ▎save       ▎", " ▎changes    ▎", " ▎or go back ▎"].join("\n"),
      );
    });

    it("keeps a right-aligned label inside a fractional edge", async () => {
      for (let motion of [undefined, transition]) {
        await expectStrip(false, [
          text(" ", { bg: "#ff0000" }),
          text("X", { bg: "#ff0000" }),
          text("▊", { color: "#ff0000", bg: paper }),
        ], [
          open("box", {
            layout: { width: fixed(2.75), height: fixed(1), alignX: "right" },
            bg: "#ff0000",
            transition: motion,
          }),
          text("X"),
          close(),
        ]);
      }
    });

    it("does not move a letter into its sibling", async () => {
      await expectStrip(false, [
        text("X", { bg: "#ff0000" }),
        text("Y", { bg: "#ff0000" }),
        text(" ", { bg: "#ff0000" }),
      ], [
        open("box", {
          layout: { width: fixed(2.5), height: fixed(1) },
          floating: { x: 0.5, y: 0, attachTo: "parent" },
          bg: "#ff0000",
          transition,
        }),
        text("X"),
        text("Y"),
        close(),
      ]);
    });

    it("gives the overlap to the last rectangle", async () => {
      await expectMiddle(split, box("red", "#ff0000", 0, 1.75), green);
    });

    it("uses a full cover as the paper for later edges", async () => {
      let blue = box("blue", "#0000ff", 0, 1.75);
      let cover = box("red", "#ff0000", 0, 2);
      await expectMiddle(split, blue, cover, green);
    });

    it("keeps the first edge when a third rectangle hides the second", async () => {
      let blue = box("blue", "#0000ff", 1.625, 3);
      await expectMiddle(split, red, blue, green);
    });
  });

  for (let axis of ["vertical", "horizontal"]) {
    it(`keeps a ${axis} gap between edges in the same cell`, async () => {
      let vertical = axis === "vertical";
      let width = vertical ? 1 : 3, height = vertical ? 3 : 1;
      let term = await createTerm({ width, height });

      // Each box fills an end cell and extends into the middle one.
      function box(id: string, start: number, size: number, bg: string): Op[] {
        return [
          open(id, {
            layout: {
              width: fixed(vertical ? 1 : size),
              height: fixed(vertical ? size : 1),
            },
            floating: {
              x: vertical ? 0 : start,
              y: vertical ? start : 0,
              attachTo: "parent",
            },
            bg,
          }),
          close(),
        ];
      }
      function pair(a: number, b: number, reverse = false, bg = "#121216") {
        let first = box("red", 0, 1 + a, "#ff0000");
        let second = box("blue", 2 - b, 1 + b, "#0000ff");
        return term.render([
          open("root", {
            layout: { width: grow(), height: grow() },
            bg,
          }),
          ...(reverse ? second : first),
          ...(reverse ? first : second),
          close(),
        ]).output;
      }

      // Adding the smaller edge must leave the glyph and its paper unchanged.
      let grid = print(decode(pair(0.25, 0)), width, height);
      expect(trim(grid)).toEqual(vertical ? "\n▆\n" : " ▎");
      for (let reverse of [false, true]) {
        expect(pair(0.25, 0.25, reverse)).toHaveLength(0);
      }
      pair(0, 0.5);
      for (let reverse of [false, true]) {
        expect(pair(0.25, 0.5, reverse)).toHaveLength(0);
      }

      // On the default paper, a 6/8 upper or right block would round to full.
      let sparse = vertical
        ? pair(0.75, 0.125, false, "Canvas")
        : pair(0.125, 0.75, false, "Canvas");
      expect(trim(print(decode(sparse), width, height))).toEqual(
        vertical ? "\n▀\n" : " ▐",
      );

      // Touching edges show both colors in either order. Only an overlap
      // changes which color is visible when the paint order reverses.
      pair(0.5, 0.5);
      expect(pair(0.5, 0.5, true)).toHaveLength(0);
      pair(0.5, 0.75);
      expect(pair(0.5, 0.75, true).length).toBeGreaterThan(0);
    });
  }

  describe("layout grid", () => {
    let thirds = {
      "grow()": () => grow(),
      "percent()": () => percent(1 / 3),
      "fixed()": () => fixed(40 / 3),
    };
    for (let [name, size] of Object.entries(thirds)) {
      for (let axis of ["row", "column"] as const) {
        it(`splits a ${axis} into three ${name} children that fill it`, async () => {
          let row = axis === "row";
          let term = await createTerm({ width: 41, height: 41 });
          let layout = row
            ? { direction: "ltr" as const, width: size(), height: grow() }
            : { direction: "ttb" as const, width: grow(), height: size() };
          let { info } = term.render([
            open("parent", {
              layout: { ...layout, width: fixed(40), height: fixed(40) },
            }),
            ...[0, 1, 2].flatMap((i) => [
              open(`third${i}`, { layout }),
              // Each pair has to reach the edge of its own third.
              ...[0, 1].flatMap((j) => [
                open(`sixth${i}${j}`, {
                  layout: { width: grow(), height: grow() },
                }),
                close(),
              ]),
              close(),
            ]),
            close(),
          ]);
          let edges = [0, 1, 2].flatMap((i) =>
            [0, 1].map((j) => {
              let { x, y, width, height } = info.get(`sixth${i}${j}`)!.bounds;
              return row ? [x, x + width] : [y, y + height];
            })
          );
          let units = row ? 512 : 1024;
          expect(edges[0][0]).toBe(0);
          expect(edges[5][1]).toBe(40);
          for (let i = 0; i < 6; i++) {
            expect(Number.isInteger(edges[i][1] * units)).toBe(true);
            expect(Math.abs(edges[i][1] - (i + 1) * 20 / 3))
              .toBeLessThanOrEqual(1 / units);
            if (i < 5) expect(edges[i + 1][0]).toBe(edges[i][1]);
          }
        });
      }
    }

    it("lays out a list too tall for exact positions", async () => {
      let term = await createTerm({ width: 4, height: 4 });
      let { info } = term.render([
        open("list", {
          layout: { width: fixed(4), height: fixed(20000.5), direction: "ttb" },
        }),
        ...[0, 1, 2].flatMap((i) => [
          open(`item${i}`, { layout: { width: grow(), height: grow() } }),
          close(),
        ]),
        close(),
      ]);
      expect(info.get("item0")!.bounds.height).toBeCloseTo(20000.5 / 3, 2);
    });
  });

  it("puts the pointer over the row drawn in each cell", async () => {
    let rows = LABELS.map((_, i) => `row${i}`);
    for (let step = 0; step <= 40; step++) {
      let y = -3 + step / 10;
      let drawn = (await draw(panel(y), 12, 4)).split("\n");
      for (let row = 0; row < 4; row++) {
        let label = drawn[row].trim();
        let hit = (await over(panel(y), [12, 4], [1, row], rows))
          .map((id) => LABELS[rows.indexOf(id)]);
        expect({ y, row, hit }).toEqual({ y, row, hit: label ? [label] : [] });
      }
    }
  });

  it("gives a cell on a half-cell boundary to one element", async () => {
    let split: Op[] = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      }),
      open("left", { layout: { width: grow(), height: grow() } }),
      text("L"),
      close(),
      open("right", { layout: { width: grow(), height: grow() } }),
      text("R"),
      close(),
      close(),
    ];
    expect((await draw(split, 41, 1)).trim()).toEqual(`L${" ".repeat(19)}R`);
    expect(await over(split, [41, 1], [19, 0], ["left", "right"])).toEqual([
      "left",
    ]);
    expect(await over(split, [41, 1], [20, 0], ["left", "right"])).toEqual([
      "right",
    ]);
  });
});
