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

describe("element underline", () => {
  it("underlines every cell of the bottom row without taking layout space", async () => {
    let [top, bottom] = await rows(box({
      layout: { width: fixed(4), height: fixed(2) },
      underline: "wavy",
      underlineColor: "#ff0000",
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
        underline: "solid",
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
      underline: "solid",
    }));
    expect(bottom).toBe("\x1b[0m\x1b[4m\x1b[44m  \x1b[0m    ");
  });

  it("stays under text that has no underline of its own", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(4), height: fixed(1) },
          underline: "dotted",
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
          underline: "dotted",
        }),
        text("a", { underline: "double" }),
        close(),
      ],
      3,
      1,
    );
    expect(line).toBe("\x1b[0m\x1b[4:2ma\x1b[0m\x1b[4:4m  ");
  });

  it("covers the border cells of the bottom row", async () => {
    let [, bottom] = await rows(
      box({
        layout: { width: fixed(3), height: fixed(2) },
        border: { left: 1, bottom: 1 },
        underline: "solid",
      }),
      3,
    );
    expect(bottom).toBe("\x1b[0m\x1b[4m└──");
    let [, sides] = await rows([
      open("box", {
        layout: { width: fixed(3), height: fixed(2) },
        border: { left: 1, right: 1 },
        underline: "solid",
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
          underline: "solid",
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

  it("is ignored without a style, and rejects a style outside the vocabulary", async () => {
    let [line] = await rows(
      [
        open("field", {
          layout: { width: fixed(2), height: fixed(1) },
          underlineColor: "red",
        }),
        close(),
      ],
      2,
      1,
    );
    expect(line).toBe("\x1b[0m  ");
    // deno-lint-ignore no-explicit-any
    let ops = [open("x", { underline: "squiggly" as any }), close()];
    expect(() => pack(ops, new ArrayBuffer(256), 0)).toThrow(TypeError);
  });
  it("draws no underline in a color with alpha 0", async () => {
    let plain = await rows(
      box({ layout: { width: fixed(4), height: fixed(2) } }),
    );
    for (let underlineColor of ["transparent", "rgb(255 0 0 / 0)"]) {
      expect(
        await rows(box({
          layout: { width: fixed(4), height: fixed(2) },
          underline: "wavy",
          underlineColor,
        })),
      ).toEqual(plain);
    }
  });
});
