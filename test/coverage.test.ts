import { describe, expect, it } from "./suite.ts";
import { createTerm } from "../term.ts";
import { close, fixed, grow, type Op, open, text } from "../ops.ts";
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
      [" ▆▆", "▎  ▎", " ▆▆"].join("\n"),
    );
    term.update([{ type: "capability", key: "kitty-graphics", value: false }]);

    // A half-cell offset puts an exact quadrant in each corner.
    term.render(box(0.5), { deltaTime: 0.5 });
    let settled = term.render(box(0.5), { mode: "line", deltaTime: 0.5 });
    expect(trim(print(decode(settled.output), 4, 3))).toEqual(
      ["▗▄▄▖", "▌  ▌", "▝▄▄▘"].join("\n"),
    );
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

      // Touching and overlapping edges still paint in order.
      for (let b of [0.5, 0.75]) {
        pair(0.5, b);
        expect(pair(0.5, b, true).length).toBeGreaterThan(0);
      }
    });
  }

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
