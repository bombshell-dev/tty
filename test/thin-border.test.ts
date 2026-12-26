import { close, fixed, grow, type Op, open, pack, text } from "../ops.ts";
import { createTerm } from "../term.ts";
import type { TerminalInfo } from "../terminfo.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { describe, expect, it } from "./suite.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Truecolor evidence with the styledUnderline gate on. */
const STYLED: TerminalInfo = Object.freeze({
  ...TRUECOLOR_INFO,
  capabilities: Object.freeze({
    ...TRUECOLOR_INFO.capabilities,
    styledUnderline: true,
  }),
});

/** Render ops in line mode and return the output split into rows. */
async function rows(
  ops: Op[],
  width = 6,
  height = 2,
): Promise<string[]> {
  let term = await createTerm({ width, height, terminfo: STYLED });
  return decode(term.render(ops, { mode: "line" }).output).split("\n");
}

const box = (props: Parameters<typeof open>[1]) => [
  open("root", { layout: { width: grow(), height: grow() } }),
  open("box", props),
  close(),
  close(),
];

describe("thin border sides", () => {
  it("underlines every cell of the bottom row without taking layout space", async () => {
    let [top, bottom] = await rows(box({
      layout: { width: fixed(4), height: fixed(2) },
      border: { bottom: { width: "thin", style: "wavy", color: "#ff0000" } },
    }));
    expect(top).toBe("\x1b[0m      ");
    expect(bottom).toBe("\x1b[0m\x1b[4:3m\x1b[58:2::255:0:0m    \x1b[0m  ");
  });

  it("takes the element's own foreground for currentcolor", async () => {
    let [, bottom] = await rows([
      open("root", {
        layout: { width: grow(), height: grow() },
        color: "#00ff00",
      }),
      open("box", {
        layout: { width: fixed(2), height: fixed(2) },
        border: { bottom: { width: "thin", style: "solid" } },
      }),
      close(),
      close(),
    ]);
    expect(bottom).toBe("\x1b[0m\x1b[4m\x1b[58:2::0:255:0m  \x1b[0m    ");
  });

  it("paints over its own background", async () => {
    let [, bottom] = await rows(box({
      layout: { width: fixed(2), height: fixed(2) },
      bg: "-ansi-blue",
      border: { bottom: { width: "thin", style: "solid" } },
    }));
    expect(bottom).toBe("\x1b[0m\x1b[4m\x1b[44m  \x1b[0m    ");
  });

  it("stays under text that has no underline of its own", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(4), height: fixed(1) },
          border: { bottom: { width: "thin", style: "dotted" } },
        }),
        text("ab"),
        close(),
      ],
      6,
      1,
    );
    expect(line).toBe("\x1b[0m\x1b[4:4mab  \x1b[0m  ");
  });

  it("gives way to a text's own underline in its glyph cells", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(3), height: fixed(1) },
          border: { bottom: { width: "thin", style: "dotted" } },
        }),
        text("a", { underline: "double" }),
        close(),
      ],
      3,
      1,
    );
    expect(line).toBe("\x1b[0m\x1b[4:2ma\x1b[0m\x1b[4:4m  ");
  });

  it("covers the side border cells of its row", async () => {
    let [, sides] = await rows([
      open("box", {
        layout: { width: fixed(3), height: fixed(2) },
        border: { left: 1, right: 1, bottom: "thin" },
      }),
      open("chip", {
        layout: { width: fixed(1), height: grow() },
        bg: "-ansi-red",
      }),
      close(),
      close(),
    ], 3);
    expect(sides).toBe("\x1b[0m\x1b[4m│\x1b[0m\x1b[41m \x1b[0m\x1b[4m│");
  });

  it("gives way to a child's background fill", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(3), height: fixed(1) },
          border: { bottom: { width: "thin", style: "solid" } },
        }),
        open("chip", {
          layout: { width: fixed(1), height: fixed(1) },
          bg: "-ansi-red",
        }),
        close(),
        close(),
      ],
      3,
      1,
    );
    expect(line).toBe("\x1b[0m\x1b[41m \x1b[0m\x1b[4m  ");
  });

  it("gives way to a child's border", async () => {
    let parent = (border: { top?: "thin"; bottom?: "thin" }) =>
      rows(
        [
          open("parent", {
            layout: { width: fixed(4), height: fixed(2) },
            border: { color: "#00ff00", ...border },
          }),
          open("child", {
            layout: { width: fixed(3), height: fixed(2) },
            border: { color: "#ff0000", top: 1, bottom: 1 },
          }),
          close(),
          close(),
        ],
        4,
      );
    let [top] = await parent({ top: "thin" });
    expect(top).toBe(
      "\x1b[0m\x1b[38;2;255;0;0m───\x1b[0m\x1b[53m\x1b[38;2;0;255;0m ",
    );
    let [, bottom] = await parent({ bottom: "thin" });
    expect(bottom).toBe(
      "\x1b[0m\x1b[38;2;255;0;0m───\x1b[0m\x1b[4m\x1b[58:2::0:255:0m ",
    );
  });

  it("stays in the terminal's own color once the theme is reported", async () => {
    for (let terminfo of [STYLED, TRUECOLOR_INFO]) {
      let term = await createTerm({ width: 2, height: 1, terminfo });
      term.update([{
        type: "capability",
        key: "foreground-color",
        value: { r: 10, g: 20, b: 30 },
      }]);
      let { output } = term.render([
        open("x", {
          layout: { width: fixed(2), height: fixed(1) },
          border: { bottom: "thin" },
        }),
        close(),
      ], { mode: "line" });
      expect(decode(output)).toBe("\x1b[0m\x1b[4m  ");
    }
  });

  it("defaults to solid, and rejects a style outside the vocabulary", async () => {
    let [, bottom] = await rows(
      box({
        layout: { width: fixed(2), height: fixed(2) },
        border: { bottom: "thin" },
      }),
      2,
    );
    expect(bottom).toBe("\x1b[0m\x1b[4m  ");
    let ops = [
      open("x", {
        // deno-lint-ignore no-explicit-any
        border: { bottom: { width: "thin", style: "squiggly" as any } },
      }),
      close(),
    ];
    expect(() => pack(ops, new ArrayBuffer(256), 0)).toThrow(TypeError);
  });

  it("draws nothing in a color with alpha 0", async () => {
    let plain = await rows(
      box({ layout: { width: fixed(4), height: fixed(2) } }),
    );
    for (let color of ["transparent", "rgb(255 0 0 / 0)"]) {
      expect(
        await rows(box({
          layout: { width: fixed(4), height: fixed(2) },
          border: {
            top: { width: "thin", color },
            bottom: { width: "thin", style: "wavy", color },
          },
        })),
      ).toEqual(plain);
    }
  });

  it("overlines the top row without taking layout space", async () => {
    let [top, bottom] = await rows([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("box", {
        layout: { width: fixed(4), height: fixed(2) },
        border: { top: { width: "thin", color: "-ansi-red", style: "wavy" } },
      }),
      text("ab"),
      close(),
      close(),
    ]);
    expect(top).toBe("\x1b[0m\x1b[53mab\x1b[0m\x1b[53m\x1b[31m  \x1b[0m  ");
    expect(bottom).toBe("      ");
  });

  it("draws both lines on a one-row element", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(2), height: fixed(1) },
          border: { top: "thin", bottom: "thin" },
        }),
        close(),
      ],
      2,
      1,
    );
    expect(line).toBe("\x1b[0m\x1b[4m\x1b[53m  ");
  });

  it("draws a thin left or right side at the outer edge of one cell", async () => {
    let lines = await rows([
      open("box", { border: { left: "thin", right: { width: "thin" } } }),
      text("ab"),
      close(),
    ]);
    expect(lines).toEqual(["\x1b[0m▏ab▕  ", "      "]);
  });

  it("draws thin and one-cell sides independently", async () => {
    let [line] = await rows([
      open("box", { border: { left: 1, right: "thin" } }),
      text("ab"),
      close(),
    ]);
    expect(line).toBe("\x1b[0m│ab▕  ");
  });

  it("draws a closed one-row box from four thin sides", async () => {
    let [line] = await rows([
      open("box", {
        border: { left: "thin", right: "thin", top: "thin", bottom: "thin" },
      }),
      text("ab"),
      close(),
    ], 4);
    expect(line).toBe("\x1b[0m\x1b[4m\x1b[53m▏ab▕");
  });

  it("ignores the bg of a thin left or right side", async () => {
    let sides = (border: Parameters<typeof open>[1]) =>
      rows([open("box", { bg: "-ansi-blue", ...border }), text("ab"), close()]);
    let plain = await sides({ border: { left: "thin", right: "thin" } });
    let bg = "-ansi-red";
    expect(
      await sides({
        border: { left: { width: "thin", bg }, right: { width: "thin", bg } },
      }),
    ).toEqual(plain);
    expect(await sides({ border: { bg, left: "thin", right: "thin" } }))
      .toEqual(plain);
  });

  it("keeps a thin side centered where corners join it", async () => {
    let side = async (width: 1 | "thin") => {
      let term = await createTerm({ width: 4, height: 3, terminfo: STYLED });
      return decode(
        term.render([
          open("box", { border: { left: width, right: width, top: 1 } }),
          text("ab"),
          close(),
        ], { mode: "line" }).output,
      );
    };
    expect(await side("thin")).toBe(await side(1));
  });

  it("keeps only a thin border's underline under text, not another text's", async () => {
    let term = await createTerm({ width: 6, height: 1, terminfo: STYLED });
    let ansi = decode(
      term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        text("link", { underline: "solid" }),
        open("tip", { floating: { attachTo: "parent" } }),
        text("tip"),
        close(),
        close(),
      ], { mode: "line" }).output,
    );
    expect(ansi).toBe("\x1b[0mtip\x1b[0m\x1b[4mk\x1b[0m  ");
  });

  it("gives blank cells a thin bottom's color without styled underlines", async () => {
    let term = await createTerm({
      width: 4,
      height: 1,
      terminfo: TRUECOLOR_INFO,
    });
    let ansi = decode(
      term.render([
        open("box", {
          layout: { width: fixed(3), height: fixed(1) },
          border: { bottom: { width: "thin", color: "-ansi-red" } },
        }),
        text("a"),
        close(),
      ], { mode: "line" }).output,
    );
    expect(ansi).toBe("\x1b[0m\x1b[4ma\x1b[0m\x1b[4m\x1b[31m  \x1b[0m ");
  });

  it("takes no cell for a thin left or right side in a transparent color", async () => {
    expect(
      await rows(
        box({
          layout: { width: fixed(3), height: fixed(1) },
          border: {
            left: { width: "thin", color: "transparent" },
            right: { width: "thin", color: "rgb(0 0 0 / 0)" },
          },
        }),
        3,
        1,
      ),
    ).toEqual(
      await rows(box({ layout: { width: fixed(3), height: fixed(1) } }), 3, 1),
    );
  });
});
