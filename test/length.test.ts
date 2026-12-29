import { describe, expect, it } from "./suite.ts";
import { close, fit, fixed, grow, type Op, open, text } from "../ops.ts";
import { createTerm } from "../term.ts";
import { validate } from "../validate.ts";
import { print } from "./print.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const trim = (grid: string) =>
  grid.split("\n").map((line) => line.trimEnd()).join("\n");

async function draw(ops: Op[], width = 12, height = 4) {
  let term = await createTerm({ width, height });
  let result = term.render(ops);
  return {
    grid: trim(print(decode(result.output), width, height)),
    bounds: (id: string) => result.info.get(id)?.bounds,
  };
}

const root = (...children: Op[]): Op[] => [
  open("root", {
    layout: {
      width: grow(),
      height: grow(),
      direction: "ttb",
    },
  }),
  ...children,
  close(),
];

describe("CSS lengths", () => {
  it("measures 8px across and 16px down as one cell", async () => {
    let { bounds } = await draw(
      root(open("box", { layout: { width: "16px", height: "16px" } }), close()),
    );
    expect(bounds("box")).toEqual({ x: 0, y: 0, width: 2, height: 1 });
  });

  it("resolves font-relative units against a 16px font", async () => {
    for (let unit of ["em", "lh", "cap", "ic", "rem", "rlh", "rcap", "ric"]) {
      let { bounds } = await draw(root(
        open("box", { layout: { width: `1${unit}` as "1em", height: "2lh" } }),
        close(),
      ));
      expect(bounds("box")).toEqual({ x: 0, y: 0, width: 2, height: 2 });
    }
    for (let unit of ["ch", "ex", "rch", "rex"]) {
      let { bounds } = await draw(root(
        open("box", {
          layout: { width: `3${unit}` as "3ch", height: `3${unit}` as "3ch" },
        }),
        close(),
      ));
      expect(bounds("box")).toEqual({ x: 0, y: 0, width: 3, height: 1.5 });
    }
  });

  it("keeps padding and gap fractional through layout", async () => {
    let { bounds } = await draw(root(
      open("box", {
        layout: { padding: { left: "4px", top: "0.5em" }, gap: "6px" },
      }),
      open("a", { layout: { width: fixed(1), height: fixed(1) } }),
      close(),
      open("b", { layout: { width: fixed(1), height: fixed(1) } }),
      close(),
      close(),
    ));
    expect(bounds("a")).toEqual({ x: 0.5, y: 0.5, width: 1, height: 1 });
    expect(bounds("b")).toEqual({ x: 2.25, y: 0.5, width: 1, height: 1 });
    expect(bounds("box")).toEqual({ x: 0, y: 0, width: 3.25, height: 1.5 });
  });

  it("adds up fractions instead of rounding each one", async () => {
    let item = (id: string) => [open(id, { layout: {} }), text(id), close()];
    let { grid } = await draw(root(
      open("row", { layout: { gap: "4px" } }),
      ...["a", "b", "c", "d", "e"].flatMap(item),
      close(),
    ));
    expect(grid).toEqual("ab cd e\n\n\n");
  });

  it("reads a column's gap in rows", async () => {
    let { grid } = await draw(root(
      open("column", { layout: { direction: "ttb", gap: "1lh" } }),
      text("a"),
      text("b"),
      close(),
    ));
    expect(grid).toEqual("a\n\nb\n");
  });

  it("bounds fit() and sizes to a percentage", async () => {
    let { bounds } = await draw(root(
      open("fit", { layout: { width: fit("5ch") } }),
      close(),
      open("half", { layout: { width: "50%", height: "1lh" } }),
      close(),
    ));
    expect(bounds("fit")?.width).toEqual(5);
    expect(bounds("half")?.width).toEqual(6);
  });

  it("reads bare numbers as cells", async () => {
    let { bounds } = await draw(root(
      open("box", { layout: { padding: { left: 2, top: 1 } } }),
      close(),
    ));
    expect(bounds("box")).toEqual({ x: 0, y: 0, width: 2, height: 1 });
  });

  it("rejects strings that aren't lengths", () => {
    for (let bad of ["12", "1foo", "px", "", "50%", "-1px"]) {
      let ops = [
        open("box", { layout: { padding: { left: bad as "1px" } } }),
        close(),
      ];
      expect(validate(ops)).toBe(false);
    }
  });
});
