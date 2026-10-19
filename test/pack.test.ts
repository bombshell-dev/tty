import { describe, expect, it } from "./suite.ts";
import { close, open, pack, rgba, text } from "../ops.ts";
import { createTerm } from "../term.ts";
import { createTermNative } from "../term-native.ts";

describe("pack", () => {
  it("throws a descriptive RangeError when text exceeds the transfer buffer", () => {
    let memory = new ArrayBuffer(64);
    let error: unknown;

    try {
      pack(
        [
          open("root"),
          text("x".repeat(128)),
          close(),
        ],
        memory,
        0,
        memory.byteLength,
      );
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).toMatch(
      /transfer buffer|capacity|packing/,
    );
    expect((error as Error).message).toContain("text content");
    expect((error as Error).message).not.toBe("offset is out of bounds");
    expect((error as Error).message).toMatch(
      /smaller visible slice|reduce frame content/,
    );
  });

  it("throws a descriptive RangeError when an element id exceeds the transfer buffer", () => {
    let memory = new ArrayBuffer(16);
    let error: unknown;

    try {
      pack([open("x".repeat(64)), close()], memory, 0, memory.byteLength);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(RangeError);
    expect((error as Error).message).toMatch(
      /transfer buffer|capacity|packing/,
    );
    expect((error as Error).message).toContain("element id");
    expect((error as Error).message).not.toBe("offset is out of bounds");
  });

  it("packs a replay without copying its element's text into the transfer buffer", async () => {
    let term = await createTerm({ width: 8, height: 1 });
    let ops = [open("element"), text("x".repeat(256)), close()];
    let replay = term.render(ops).info.get("element")!.replay;
    let buffer = new ArrayBuffer(64);
    expect(() => pack(ops, buffer, 0, buffer.byteLength)).toThrow(RangeError);
    expect(() => pack([replay], buffer, 0, buffer.byteLength)).not.toThrow();
  });

  it("returns metadata and replay for an id that fills the packing budget", async () => {
    let native = await createTermNative(8, 1, {
      syncOutput: false,
      pointerShape: false,
    });
    let overhead = pack([open(""), close()], new ArrayBuffer(64), 0) * 4;
    let id = "x".repeat(native.opsCapacity - overhead);
    let term = await createTerm({ width: 8, height: 1 });
    let first = term.render([open(id), close()]).info.get(id);
    expect(first).toBeDefined();
    let next = term.render([first!.replay]);
    expect(next.output.length).toBe(0);
    expect(next.errors).toEqual([]);
    expect(next.info.get(id)?.bounds).toEqual(first!.bounds);
  });
});

describe("hex colors", () => {
  it("packs hex strings to bytes identical to their rgba() equivalents", () => {
    let hex = new ArrayBuffer(256);
    let n = pack(
      [text("Hi", { color: "#ff8800aa", bg: "#f80" })],
      hex,
      0,
    );
    let num = new ArrayBuffer(256);
    let m = pack(
      [text("Hi", { color: rgba(255, 136, 0, 170), bg: rgba(255, 136, 0) })],
      num,
      0,
    );

    expect(n).toBe(m);
    expect(new Uint8Array(hex, 0, n * 4)).toEqual(
      new Uint8Array(num, 0, m * 4),
    );
  });

  it("packs open bg and border colors bit-identically to rgba()", () => {
    let hex = new ArrayBuffer(256);
    let n = pack(
      [
        open("x", {
          bg: "#ff8800aa",
          border: {
            color: "#f80",
            bg: "#00ff00",
            top: { width: 1, color: "#ff0000", bg: "#0000ff" },
            right: 1,
          },
        }),
        close(),
      ],
      hex,
      0,
    );
    let num = new ArrayBuffer(256);
    let m = pack(
      [
        open("x", {
          bg: rgba(255, 136, 0, 170),
          border: {
            color: rgba(255, 136, 0),
            bg: rgba(0, 255, 0),
            top: { width: 1, color: rgba(255, 0, 0), bg: rgba(0, 0, 255) },
            right: 1,
          },
        }),
        close(),
      ],
      num,
      0,
    );

    expect(n).toBe(m);
    expect(new Uint8Array(hex, 0, n * 4)).toEqual(
      new Uint8Array(num, 0, m * 4),
    );
  });

  it("throws a TypeError on an invalid hex string", () => {
    let memory = new ArrayBuffer(256);
    let error: unknown;
    try {
      pack([text("Hi", { bg: "#ggg" as string })], memory, 0);
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain("#ggg");
  });
});

describe("CSS color strings", () => {
  function packed(color: string | number): Uint8Array {
    let memory = new ArrayBuffer(256);
    let n = pack([text("Hi", { color })], memory, 0);
    return new Uint8Array(memory, 0, n * 4);
  }

  it("packs each CSS Color 4 form identically to its rgba() equivalent", () => {
    let cases: [string, number][] = [
      ["rgb(255 136 0)", rgba(255, 136, 0)],
      ["rgb(255 136 0 / 50%)", rgba(255, 136, 0, 128)],
      ["rgba(255, 136, 0, 0.5)", rgba(255, 136, 0, 128)],
      ["rgb(100% 0% 0%)", rgba(255, 0, 0)],
      ["hsl(120 100% 50%)", rgba(0, 255, 0)],
      ["hsla(240, 100%, 50%, 0.25)", rgba(0, 0, 255, 64)],
      ["hsl(0.5turn 100% 50%)", rgba(0, 255, 255)],
      ["hwb(0 0% 0%)", rgba(255, 0, 0)],
      ["lab(100 0 0)", rgba(255, 255, 255)],
      ["lch(0 0 0)", rgba(0, 0, 0)],
      ["oklab(1 0 0)", rgba(255, 255, 255)],
      ["oklch(0 0 none)", rgba(0, 0, 0)],
      ["rebeccapurple", rgba(102, 51, 153)],
      ["RebeccaPurple", rgba(102, 51, 153)],
      ["RGB(255 136 0)", rgba(255, 136, 0)],
      ["transparent", rgba(0, 0, 0, 0)],
    ];
    for (let [color, value] of cases) {
      expect([color, packed(color)]).toEqual([color, packed(value)]);
    }
  });

  it("clamps channels and alpha to the packable range", () => {
    expect(packed("rgb(300 -20 0 / 2)")).toEqual(packed(rgba(255, 0, 0)));
  });

  it("clips out-of-gamut colors per channel", () => {
    expect(packed("oklch(0.6 0.4 30)")).toEqual(packed(rgba(255, 0, 0)));
  });

  it("throws a TypeError on unsupported and reserved forms", () => {
    for (
      let color of [
        "color(srgb 1 0 0)",
        "color-mix(in srgb, red, blue)",
        "rgb(from red r g b)",
        "device-cmyk(0 0 0 1)",
        "currentcolour",
        " red",
        "red ",
        "rgb(1 2)",
        "notacolor",
      ]
    ) {
      let error: unknown;
      try {
        packed(color);
      } catch (caught) {
        error = caught;
      }
      expect([color, error instanceof TypeError]).toEqual([color, true]);
      expect((error as Error).message).toContain(color);
    }
  });
});

describe("system colors", () => {
  function packed(ops: Parameters<typeof pack>[0]): Uint8Array {
    let memory = new ArrayBuffer(512);
    let n = pack(ops, memory, 0);
    return new Uint8Array(memory, 0, n * 4);
  }

  let box = (bg: string | number) => [open("box", { bg }), close()];
  let border = (color: string | number, bg?: string | number) => [
    open("box", { border: { color, bg, top: 1 } }),
    close(),
  ];

  it("packs keywords case-insensitively", () => {
    expect(packed([text("Hi", { color: "-ANSI-Blue", bg: "canvas" })]))
      .toEqual(packed([text("Hi", { color: "-ansi-blue", bg: "Canvas" })]));
    expect(packed(box("-Ansi-Bright-White"))).toEqual(
      packed(box("-ansi-bright-white")),
    );
  });

  it("packs a CSS named color as sRGB, not as the palette entry of that name", () => {
    expect(packed([text("Hi", { color: "red" })])).toEqual(
      packed([text("Hi", { color: rgba(255, 0, 0) })]),
    );
    expect(packed([text("Hi", { color: "red" })])).not.toEqual(
      packed([text("Hi", { color: "-ansi-red" })]),
    );
  });

  it("throws a TypeError on CSS system colors other than Canvas and CanvasText", () => {
    for (let color of ["ButtonFace", "Field", "ButtonText", "LinkText"]) {
      expect(() => packed([text("Hi", { color })])).toThrow(TypeError);
    }
  });

  it("packs a default keyword in a text fg like an omitted color", () => {
    for (let color of ["Canvas", "CanvasText"]) {
      expect([color, packed([text("Hi", { color })])]).toEqual([
        color,
        packed([text("Hi")]),
      ]);
    }
  });

  it("packs a default keyword in a bg differently from an omitted bg", () => {
    expect(packed([text("Hi", { bg: "Canvas" })])).not.toEqual(
      packed([text("Hi")]),
    );
    expect(packed(border("red", "CanvasText"))).not.toEqual(
      packed(border("red")),
    );
  });

  it("never collides with an sRGB color", () => {
    expect(packed([text("Hi", { color: "-ansi-blue" })])).not.toEqual(
      packed([text("Hi", { color: rgba(0, 1, 4) })]),
    );
    expect(packed(box("Canvas"))).not.toEqual(packed(box(rgba(0, 0, 0, 128))));
    expect(packed(box("-ansi-blue"))).not.toEqual(
      packed(box(rgba(0, 1, 4, 128))),
    );
    expect(packed(border("-ansi-blue", "-ansi-yellow"))).not.toEqual(
      packed(border(rgba(0, 1, 4), rgba(0, 1, 3))),
    );
  });
});

describe("cross-field default keywords with a theme", () => {
  function packed(
    ops: Parameters<typeof pack>[0],
    theme?: Parameters<typeof pack>[4],
  ): Uint8Array {
    let memory = new ArrayBuffer(512);
    let n = pack(ops, memory, 0, memory.byteLength, theme);
    return new Uint8Array(memory, 0, n * 4);
  }

  let theme = {
    foreground: { r: 10, g: 20, b: 30 },
    background: { r: 200, g: 210, b: 220 },
  };

  it("packs a fg-default keyword in a bg field as the probed foreground", () => {
    expect(packed([text("Hi", { bg: "CanvasText" })], theme)).toEqual(
      packed([text("Hi", { bg: rgba(10, 20, 30) })]),
    );
    expect(packed([open("box", { bg: "CanvasText" }), close()], theme))
      .toEqual(
        packed([open("box", { bg: rgba(10, 20, 30) }), close()]),
      );
  });

  it("packs a bg-default keyword in a fg field as the probed background", () => {
    expect(packed([text("Hi", { color: "Canvas" })], theme)).toEqual(
      packed([text("Hi", { color: rgba(200, 210, 220) })]),
    );
    expect(
      packed(
        [open("box", { border: { color: "Canvas", top: 1 } }), close()],
        theme,
      ),
    ).toEqual(
      packed([
        open("box", { border: { color: rgba(200, 210, 220), top: 1 } }),
        close(),
      ]),
    );
  });

  it("falls back to the field's own default without a theme", () => {
    expect(packed([text("Hi", { bg: "CanvasText" })])).toEqual(
      packed([text("Hi", { bg: "Canvas" })]),
    );
    expect(packed([text("Hi", { color: "Canvas" })])).toEqual(
      packed([text("Hi", { color: "CanvasText" })]),
    );
  });

  it("falls back to the field's own default when the theme omits that color", () => {
    expect(packed([text("Hi", { bg: "CanvasText" })], {})).toEqual(
      packed([text("Hi", { bg: "Canvas" })]),
    );
  });
});

describe("currentcolor", () => {
  function packed(
    ops: Parameters<typeof pack>[0],
    theme?: Parameters<typeof pack>[4],
  ): Uint8Array {
    let memory = new ArrayBuffer(512);
    let n = pack(ops, memory, 0, memory.byteLength, theme);
    return new Uint8Array(memory, 0, n * 4);
  }

  it("packs a text bg currentcolor identically to the inherited ancestor rgba() color", () => {
    expect(
      packed([
        open("a", { color: rgba(10, 20, 30) }),
        text("Hi", { bg: "currentcolor" }),
        close(),
      ]),
    ).toEqual(
      packed([
        open("a", { color: rgba(10, 20, 30) }),
        text("Hi", { bg: rgba(10, 20, 30) }),
        close(),
      ]),
    );
  });

  it("packs a text color currentcolor identically to omitting color", () => {
    expect(packed([text("Hi", { color: "currentcolor" })])).toEqual(
      packed([text("Hi")]),
    );
  });

  it("packs open bg currentcolor identically to its own explicit color", () => {
    expect(
      packed([
        open("a", { color: rgba(1, 2, 3), bg: "currentcolor" }),
        close(),
      ]),
    ).toEqual(
      packed([open("a", { color: rgba(1, 2, 3), bg: rgba(1, 2, 3) }), close()]),
    );
  });

  it("packs border.color currentcolor identically to the inherited color", () => {
    expect(
      packed([
        open("a", { color: rgba(4, 5, 6) }),
        open("b", { border: { top: 1 } }),
        close(),
        close(),
      ]),
    ).toEqual(
      packed([
        open("a", { color: rgba(4, 5, 6) }),
        open("b", { border: { color: "currentcolor", top: 1 } }),
        close(),
        close(),
      ]),
    );
  });

  it("packs border.bg currentcolor identically to the directive's own resolved color", () => {
    expect(
      packed([
        open("a", {
          color: rgba(7, 8, 9),
          border: { bg: "currentcolor", top: 1 },
        }),
        close(),
      ]),
    ).toEqual(
      packed([
        open("a", {
          color: rgba(7, 8, 9),
          border: { bg: rgba(7, 8, 9), top: 1 },
        }),
        close(),
      ]),
    );
  });

  it("packs a structured side color currentcolor identically to its own resolved color", () => {
    expect(
      packed([
        open("a", {
          color: rgba(1, 1, 1),
          border: {
            color: rgba(9, 9, 9),
            top: { width: 1, color: "currentcolor" },
          },
        }),
        close(),
      ]),
    ).toEqual(
      packed([
        open("a", {
          color: rgba(1, 1, 1),
          border: {
            color: rgba(9, 9, 9),
            top: { width: 1, color: rgba(1, 1, 1) },
          },
        }),
        close(),
      ]),
    );
  });

  it("packs a same-field default inherited via currentcolor like the default keyword", () => {
    expect(packed([text("Hi", { bg: "currentcolor" })])).toEqual(
      packed([text("Hi", { bg: "CanvasText" })]),
    );
  });

  it("packs a cross-field default inherited via currentcolor against a probed theme", () => {
    let theme = { foreground: { r: 10, g: 20, b: 30 } };
    expect(packed([text("Hi", { bg: "currentcolor" })], theme)).toEqual(
      packed([text("Hi", { bg: rgba(10, 20, 30) })]),
    );
  });

  it("packs a palette color inherited via currentcolor unchanged", () => {
    expect(
      packed([
        open("a", { color: "-ansi-yellow" }),
        text("Hi", { bg: "currentcolor" }),
        close(),
      ]),
    ).toEqual(
      packed([
        open("a", { color: "-ansi-yellow" }),
        text("Hi", { bg: "-ansi-yellow" }),
        close(),
      ]),
    );
  });
});
