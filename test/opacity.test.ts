/**
 * Tests for specs/renderer-spec.md §7.17 Group opacity.
 */

import { close, fixed, grow, type Op, open, rgba, text } from "../ops.ts";
import { createTerm, type Term } from "../term.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { print } from "./print.ts";
import { describe, expect, it } from "./suite.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

type Rgb = readonly [number, number, number];

/** Legend for a color picture. `undefined` is the terminal default. */
type Legend = Record<string, Rgb | undefined>;

const W = 4;
const H = 2;

const BLUE = rgba(0, 0, 255);
const RED = rgba(255, 0, 0);
const GREEN = rgba(0, 255, 0);
const WHITE = rgba(255, 255, 255);

async function term(width = W, height = H): Promise<Term> {
  return await createTerm({ width, height, terminfo: TRUECOLOR_INFO });
}

/** Render `ops` in line mode and return the raw ANSI. */
async function render(ops: Op[], t?: Term) {
  t ??= await term();
  return decode(t.render(ops, { mode: "line" }).output);
}

/**
 * Draw one color channel of a line-mode frame as a picture, one legend
 * character per cell. Colors missing from the legend draw as `?`.
 */
function picture(ansi: string, channel: "fg" | "bg", legend: Legend): string {
  let rows: string[][] = [[]];
  let fg: Rgb | undefined;
  let bg: Rgb | undefined;

  let glyph = (color: Rgb | undefined) => {
    for (let [key, value] of Object.entries(legend)) {
      if (value === color) return key;
      if (value && color && value.every((v, i) => v === color[i])) return key;
    }
    return "?";
  };

  for (let i = 0; i < ansi.length;) {
    if (ansi[i] === "\x1b" && ansi[i + 1] === "[") {
      let end = i + 2;
      while (end < ansi.length && !/[A-Za-z]/.test(ansi[end])) end++;
      let params = ansi.slice(i + 2, end).split(";").map(Number);
      if (ansi[end] === "m") {
        if (params.length === 1 && params[0] === 0) {
          fg = bg = undefined;
        } else if (params[0] === 38 && params[1] === 2) {
          fg = [params[2], params[3], params[4]];
        } else if (params[0] === 48 && params[1] === 2) {
          bg = [params[2], params[3], params[4]];
        }
      }
      i = end + 1;
      continue;
    }
    if (ansi[i] === "\n") {
      rows.push([]);
      i++;
      continue;
    }
    rows[rows.length - 1].push(glyph(channel === "fg" ? fg : bg));
    i += ansi.codePointAt(i)! > 0xffff ? 2 : 1;
  }

  return rows.map((r) => r.join("")).join("\n").trimEnd();
}

function root(props: Parameters<typeof open>[1] = {}, ...children: Op[]) {
  return [
    open("root", {
      layout: { width: grow(), height: grow(), direction: "ttb" },
      ...props,
    }),
    ...children,
    close(),
  ];
}

/** A 2×1 group in flow at the root's top-left corner. */
function group(
  props: Parameters<typeof open>[1],
  ...children: Op[]
): Op[] {
  return [
    open("group", { layout: { width: fixed(2), height: fixed(1) }, ...props }),
    ...children,
    close(),
  ];
}

describe("group opacity", () => {
  it("draws at opacity 1 as if it declared none", async () => {
    let plain = await render(root({ bg: BLUE }, ...group({ bg: RED })));
    let opaque = await render(
      root({ bg: BLUE }, ...group({ bg: RED, opacity: 1 })),
    );
    expect(opaque).toEqual(plain);
  });

  it("changes no cell at opacity 0, and still takes its space", async () => {
    let t = await term();
    let ansi = decode(
      t.render(
        root(
          { bg: BLUE, layout: { width: grow(), height: grow() } },
          ...group({ bg: RED, opacity: 0 }, text("ab")),
          text("cd"),
        ),
        { mode: "line" },
      ).output,
    );
    expect(trim(print(ansi, W, H))).toEqual("  cd\n");
    expect(picture(ansi, "bg", { B: [0, 0, 255] })).toEqual(`
BBBB
BBBB`.trim());
  });

  it("composites the group's background over the cells beneath", async () => {
    let ansi = await render(
      root({ bg: BLUE }, ...group({ bg: RED, opacity: 0.5 })),
    );
    expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
      .toEqual(`
mmBB
BBBB`.trim());
  });

  it("clamps opacity to 0 through 1", async () => {
    let over = await render(
      root({ bg: BLUE }, ...group({ bg: RED, opacity: 2 })),
    );
    let under = await render(
      root({ bg: BLUE }, ...group({ bg: RED, opacity: -1 })),
    );
    expect(picture(over, "bg", { B: [0, 0, 255], R: [255, 0, 0] }))
      .toEqual(`
RRBB
BBBB`.trim());
    expect(picture(under, "bg", { B: [0, 0, 255] })).toEqual(`
BBBB
BBBB`.trim());
  });

  it("hides covered content of the group instead of showing it through", async () => {
    // A green box covers the group's own red background. Only green and
    // the blue beneath mix: no red shows through it.
    let ansi = await render(
      root(
        { bg: BLUE },
        ...group(
          {
            bg: RED,
            opacity: 0.5,
            layout: { width: fixed(4), height: fixed(1) },
          },
          open("cover", {
            layout: { width: fixed(2), height: fixed(1) },
            bg: GREEN,
          }),
          close(),
        ),
      ),
    );
    expect(
      picture(ansi, "bg", {
        B: [0, 0, 255],
        g: [0, 128, 127],
        m: [128, 0, 127],
      }),
    ).toEqual(`
ggmm
BBBB`.trim());
  });

  it("mixes a glyph the group drew with the background beneath", async () => {
    let ansi = await render(
      root(
        { bg: BLUE },
        ...group({ opacity: 0.5 }, text("Hi", { color: WHITE })),
      ),
    );
    expect(trim(print(ansi, W, H))).toEqual("Hi\n");
    expect(picture(ansi, "fg", { _: undefined, w: [128, 128, 255] }))
      .toEqual(`
ww__
____`.trim());
    expect(picture(ansi, "bg", { B: [0, 0, 255] })).toEqual(`
BBBB
BBBB`.trim());
  });

  it("shows a glyph the group covered through the group", async () => {
    let ansi = await render(
      root(
        { bg: BLUE },
        text("Hi", { color: WHITE }),
        open("veil", {
          layout: { width: fixed(2), height: fixed(1) },
          bg: RED,
          opacity: 0.5,
          floating: { attachTo: "root", zIndex: 1 },
        }),
        close(),
      ),
    );
    expect(trim(print(ansi, W, H))).toEqual("Hi\n");
    expect(picture(ansi, "fg", { _: undefined, p: [255, 127, 127] }))
      .toEqual(`
pp__
____`.trim());
    expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
      .toEqual(`
mmBB
BBBB`.trim());
  });

  it("mixes a tinted glyph with its color before the group", async () => {
    // The group's translucent background tints the text beneath it (§7.16),
    // and the group then fades the tint.
    let ansi = await render(
      root(
        { bg: BLUE },
        text("Hi", { color: WHITE }),
        open("veil", {
          layout: { width: fixed(2), height: fixed(1) },
          bg: rgba(255, 0, 0, 128),
          opacity: 0.5,
          floating: { attachTo: "root", zIndex: 1 },
        }),
        close(),
      ),
    );
    expect(trim(print(ansi, W, H))).toEqual("Hi\n");
    expect(picture(ansi, "fg", { _: undefined, p: [255, 191, 191] }))
      .toEqual(`
pp__
____`.trim());
  });

  it("takes the nearer color over an unknown background", async () => {
    let half = await render(root({}, ...group({ bg: RED, opacity: 0.5 })));
    let quarter = await render(root({}, ...group({ bg: RED, opacity: 0.25 })));
    expect(picture(half, "bg", { _: undefined, R: [255, 0, 0] })).toEqual(`
RR__
____`.trim());
    expect(picture(quarter, "bg", { _: undefined, R: [255, 0, 0] })).toEqual(
      `
____
____`.trim(),
    );
  });

  it("keeps a glyph's color over an unknown background", async () => {
    let ansi = await render(
      root({}, ...group({ opacity: 0.25 }, text("Hi", { color: RED }))),
    );
    expect(trim(print(ansi, W, H))).toEqual("Hi\n");
    expect(picture(ansi, "fg", { _: undefined, R: [255, 0, 0] })).toEqual(`
RR__
____`.trim());
  });

  it("multiplies nested opacities", async () => {
    let ansi = await render(
      root(
        { bg: BLUE },
        ...group(
          { opacity: 0.5 },
          open("inner", {
            layout: { width: fixed(2), height: fixed(1) },
            bg: RED,
            opacity: 0.5,
          }),
          close(),
        ),
      ),
    );
    // 128 of 255, then 128 of 255 of that: 64 parts red.
    expect(picture(ansi, "bg", { B: [0, 0, 255], q: [64, 0, 191] })).toEqual(
      `
qqBB
BBBB`.trim(),
    );
  });

  it("gives a floating element the opacity of its enclosing groups", async () => {
    let ansi = await render(
      root(
        { bg: BLUE },
        ...group(
          { opacity: 0.5 },
          open("tip", {
            layout: { width: fixed(2), height: fixed(1) },
            bg: RED,
            floating: { attachTo: "root", offset: undefined, y: 1, zIndex: 1 },
          }),
          close(),
        ),
      ),
    );
    expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
      .toEqual(`
BBBB
mmBB`.trim());
  });

  it("keeps the cell after a wide glyph blank", async () => {
    let ansi = await render(
      root(
        { bg: BLUE },
        text("abcd", { color: WHITE }),
        open("veil", {
          layout: { width: fixed(2), height: fixed(1) },
          opacity: 0.75,
          floating: { attachTo: "root", x: 1, zIndex: 1 },
        }),
        text("世", { color: WHITE }),
        close(),
      ),
    );
    expect(trim(print(ansi, W, H))).toEqual("a世d\n");
  });

  it("draws a group past the nesting capacity at full opacity", async () => {
    let t = await term();
    let ops: Op[] = [
      open("root", { layout: { width: grow(), height: grow() }, bg: BLUE }),
    ];
    for (let k = 0; k < 17; k++) {
      ops.push(
        open(`g${k}`, {
          layout: { width: grow(), height: grow() },
          opacity: 1 - 1 / 256,
        }),
      );
    }
    ops.push(
      open("red", { layout: { width: fixed(2), height: fixed(1) }, bg: RED }),
    );
    ops.push(close());
    for (let k = 0; k < 17; k++) ops.push(close());
    ops.push(close());
    let result = t.render(ops, { mode: "line" });
    expect(result.errors.map((e) => e.type)).toEqual([
      "OPACITY_CAPACITY_EXCEEDED",
    ]);
  });

  it("draws a group past the cell storage at full opacity", async () => {
    // Three full-grid groups open at once need three grids of cells.
    let t = await term();
    let full = { layout: { width: grow(), height: grow() } };
    let result = t.render(
      root(
        { bg: BLUE },
        open("a", { ...full, opacity: 0.5 }),
        open("b", { ...full, opacity: 0.5 }),
        open("c", { ...full, opacity: 0.5, bg: RED }),
        close(),
        close(),
        close(),
      ),
      { mode: "line" },
    );
    expect(result.errors.map((e) => e.type)).toEqual([
      "OPACITY_CAPACITY_EXCEEDED",
    ]);
    // c draws at full opacity inside b and a: 64 parts red.
    expect(
      picture(decode(result.output), "bg", { q: [64, 0, 191] }),
    ).toEqual(`
qqqq
qqqq`.trim());
  });

  it("reports no error within capacity", async () => {
    let t = await term();
    let result = t.render(
      root({ bg: BLUE }, ...group({ bg: RED, opacity: 0.5 })),
      { mode: "line" },
    );
    expect(result.errors).toEqual([]);
  });
});
