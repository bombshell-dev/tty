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

  it("packs ids and text as length-prefixed UTF-8", () => {
    let encoder = new TextEncoder();
    for (
      let content of ["ascii", "café", "日本語", "a🙂b", "cafe\u0301", ""]
    ) {
      let memory = new ArrayBuffer(256);
      pack([open(content), close()], memory, 0, memory.byteLength);
      let view = new DataView(memory);
      let expected = encoder.encode(content);
      expect(view.getUint32(4, true)).toBe(expected.length);
      expect(new Uint8Array(memory, 8, expected.length)).toEqual(expected);
    }
  });

  it("throws a descriptive RangeError when multibyte text exceeds the transfer buffer", () => {
    // Fits as UTF-16 code units but not as UTF-8 bytes.
    let memory = new ArrayBuffer(32);
    expect(() => pack([text("日".repeat(8))], memory, 0, memory.byteLength))
      .toThrow(/transfer buffer capacity exceeded while packing text content/);
  });

  it("packs a text href as length-prefixed UTF-8 after the content", () => {
    let encoder = new TextEncoder();
    let memory = new ArrayBuffer(256);
    let href = "https://example.com";

    let plain = pack([text("docs")], memory, 0, memory.byteLength) * 4;
    expect(pack([text("docs", { href: "" })], memory, 0) * 4).toBe(plain);
    let linked = pack([text("docs", { href })], memory, 0, memory.byteLength) *
      4;
    let expected = encoder.encode(href);
    expect(linked - plain).toBe(4 + Math.ceil(expected.length / 4) * 4);
    expect(new DataView(memory).getUint32(plain, true)).toBe(
      expected.length,
    );
    expect(new Uint8Array(memory, plain + 4, expected.length)).toEqual(
      expected,
    );
  });

  it("throws a descriptive RangeError when a text href exceeds the transfer buffer", () => {
    let memory = new ArrayBuffer(64);
    expect(() => pack([text("docs", { href: "x".repeat(128) })], memory, 0, 64))
      .toThrow(RangeError);
    expect(() => pack([text("docs", { href: "x".repeat(128) })], memory, 0, 64))
      .toThrow(/transfer buffer capacity exceeded while packing text href/);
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
      colors: 256,
      trueColor: false,
      styledUnderline: false,
      kittyGraphics: false,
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

  it("never collides with a transparent sRGB color", () => {
    expect(packed([text("Hi", { color: "-ansi-blue" })])).not.toEqual(
      packed([text("Hi", { color: rgba(0, 1, 4, 0) })]),
    );
    expect(packed(box("-ansi-blue"))).not.toEqual(packed(box(0x000104)));
  });
});

describe("transparent colors", () => {
  function packed(ops: Parameters<typeof pack>[0]): Uint8Array {
    let memory = new ArrayBuffer(512);
    let n = pack(ops, memory, 0);
    return new Uint8Array(memory, 0, n * 4);
  }

  let border = (color: string | number, bg?: string | number) => [
    open("box", { border: { color, bg, top: 1 } }),
    close(),
  ];

  it("packs every alpha-0 color like an omitted bg", () => {
    for (let bg of [0xff0000, rgba(1, 2, 3, 0), "transparent", "#ff000000"]) {
      expect(packed([text("Hi", { bg })])).toEqual(packed([text("Hi")]));
    }
  });

  it("packs every alpha-0 color identically", () => {
    expect(packed([text("Hi", { color: 0xff0000 })])).toEqual(
      packed([text("Hi", { color: "transparent" })]),
    );
    expect(packed(border(0x00ff00, rgba(0, 0, 255, 0)))).toEqual(
      packed(border("transparent", "transparent")),
    );
  });
});

describe("render-time colors", () => {
  function packed(ops: Parameters<typeof pack>[0]): Uint8Array {
    let memory = new ArrayBuffer(512);
    let n = pack(ops, memory, 0);
    return new Uint8Array(memory, 0, n * 4);
  }

  let parent = (...children: Parameters<typeof pack>[0]) => [
    open("a", { color: rgba(10, 20, 30) }),
    ...children,
    close(),
  ];

  it("packs a directive to the same words wherever it appears", () => {
    let child = [
      open("b", { bg: "currentcolor", border: { top: 1 } }),
      text("Hi", { bg: "currentcolor" }),
      close(),
    ];
    let alone = packed(child);
    let nested = packed(parent(...child));
    let prefix = packed([open("a", { color: rgba(10, 20, 30) })]).length;

    expect(nested.slice(prefix, prefix + alone.length)).toEqual(alone);
  });

  it("packs currentcolor symbolically rather than as the inherited color", () => {
    expect(packed(parent(text("Hi", { bg: "currentcolor" })))).not.toEqual(
      packed(parent(text("Hi", { bg: rgba(10, 20, 30) }))),
    );
    expect(packed(parent(open("b", { border: { top: 1 } }), close())))
      .not.toEqual(
        packed(parent(
          open("b", { border: { color: rgba(10, 20, 30), top: 1 } }),
          close(),
        )),
      );
  });

  it("packs color: currentcolor identically to omitting color", () => {
    expect(packed([open("a", { color: "currentcolor" }), close()])).toEqual(
      packed([open("a"), close()]),
    );
    expect(packed([text("Hi", { color: "currentcolor" })])).toEqual(
      packed([text("Hi")]),
    );
  });

  it("packs border.color as currentcolor when omitted", () => {
    expect(packed([open("b", { border: { top: 1 } }), close()])).toEqual(
      packed([
        open("b", { border: { color: "currentcolor", top: 1 } }),
        close(),
      ]),
    );
  });

  it("packs the foreground and background default keywords distinctly", () => {
    expect(packed([text("Hi", { bg: "CanvasText" })])).not.toEqual(
      packed([text("Hi", { bg: "Canvas" })]),
    );
    expect(packed([text("Hi", { color: "Canvas" })])).not.toEqual(
      packed([text("Hi", { color: "CanvasText" })]),
    );
  });
});
