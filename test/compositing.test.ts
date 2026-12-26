/**
 * Tests for specs/renderer-spec.md §7.16 Color compositing.
 */

import { close, fixed, grow, type Op, open, rgba, text } from "../ops.ts";
import { createTerm, type Term } from "../term.ts";
import type { TerminalInfo } from "../terminfo.ts";
import { print } from "./print.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { describe, expect, it } from "./suite.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

type Rgb = readonly [number, number, number];

/** Legend for a color picture. `undefined` is the terminal default. */
type Legend = Record<string, Rgb | undefined>;

const W = 4;
const H = 2;

const BLUE = rgba(0, 0, 255);
const WHITE = rgba(255, 255, 255);
const RED_50 = rgba(255, 0, 0, 128);
const RED_25 = rgba(255, 0, 0, 64);
const WHITE_50 = rgba(255, 255, 255, 128);
const WHITE_25 = rgba(255, 255, 255, 64);

const WHITE_THEME = { r: 255, g: 255, b: 255 };
const BLACK_THEME = { r: 0, g: 0, b: 0 };

async function term(terminfo: TerminalInfo = TRUECOLOR_INFO): Promise<Term> {
  return await createTerm({ width: W, height: H, terminfo });
}

function reportTheme(
  t: Term,
  key: "foreground-color" | "background-color",
  value: { r: number; g: number; b: number },
) {
  return t.update([{ type: "capability", key, value }]);
}

function reportPalette(
  t: Term,
  index: number,
  color: { r: number; g: number; b: number },
) {
  return t.update([
    { type: "capability", key: "palette-color", value: { index, color } },
  ]);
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
function picture(
  ansi: string,
  channel: "fg" | "bg",
  legend: Legend,
): string {
  let rows: string[][] = Array.from({ length: H }, () => []);
  let fg: Rgb | undefined;
  let bg: Rgb | undefined;
  let y = 0;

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
      y++;
      i++;
      continue;
    }
    rows[y]?.push(glyph(channel === "fg" ? fg : bg));
    i += ansi.codePointAt(i)! > 0xffff ? 2 : 1;
  }

  return rows.map((r) => r.join("")).join("\n");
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

const STYLED: TerminalInfo = Object.freeze({
  ...TRUECOLOR_INFO,
  capabilities: Object.freeze({
    ...TRUECOLOR_INFO.capabilities,
    styledUnderline: true,
  }),
});

/** Render `ops` with styled underlines and return each distinct underline
 * color emitted, as "r:g:b" or a palette "5:n". */
async function lines(ops: Op[], t?: Term): Promise<string[]> {
  let ansi = await render(ops, t ?? await term(STYLED));
  return [
    ...new Set(
      // deno-lint-ignore no-control-regex
      [...ansi.matchAll(/\x1b\[58:(?:2::)?([\d:]+)m/g)].map((m) => m[1]),
    ),
  ];
}

/** A 2×1 element floating over the root's top-left corner. */
function veil(bg: number, ...children: Op[]): Op[] {
  return [
    open("veil", {
      layout: { width: fixed(2), height: fixed(1) },
      bg,
      floating: { attachTo: "root", zIndex: 1 },
    }),
    ...children,
    close(),
  ];
}

/** A 2×1 element in flow at the root's top-left corner. */
function patch(bg: number | string): Op[] {
  return [
    open("patch", { layout: { width: fixed(2), height: fixed(1) }, bg }),
    close(),
  ];
}

describe("color compositing", () => {
  describe("backgrounds", () => {
    it("replaces the background at α = 255", async () => {
      let ansi = await render(root({ bg: BLUE }, ...patch(rgba(255, 0, 0))));
      expect(picture(ansi, "bg", { B: [0, 0, 255], R: [255, 0, 0] })).toEqual(
        `
RRBB
BBBB`.trim(),
      );
    });

    it("leaves the cell unchanged at α = 0", async () => {
      let ansi = await render(
        root({ bg: BLUE }, ...patch(rgba(255, 0, 0, 0))),
      );
      expect(picture(ansi, "bg", { B: [0, 0, 255] })).toEqual(`
BBBB
BBBB`.trim());
    });

    it("composites a translucent element over its parent background", async () => {
      let ansi = await render(root({ bg: BLUE }, ...patch(RED_50)));
      expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
        .toEqual(`
mmBB
BBBB`.trim());
    });

    it("composites a translucent text background", async () => {
      let ansi = await render(root({ bg: BLUE }, text("Hi", { bg: RED_50 })));
      expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
        .toEqual(`
mmBB
BBBB`.trim());
    });

    it("treats a raw 0xRRGGBB number as fully transparent", async () => {
      let ansi = await render(root({ bg: BLUE }, text("Hi", { bg: 0xff0000 })));
      expect(picture(ansi, "bg", { B: [0, 0, 255] })).toEqual(`
BBBB
BBBB`.trim());
    });

    it("narrows a composited background to the active color tier", async () => {
      let ansi = await render(
        root({ bg: BLUE }, ...patch(RED_50)),
        await createTerm({ width: W, height: H }),
      );
      expect(ansi).toContain("\x1b[48;5;");
      expect(ansi).not.toContain("\x1b[48;2;");
    });
  });

  describe("content beneath a translucent element", () => {
    it("keeps the glyph and tints its color", async () => {
      let ansi = await render(
        root({ bg: BLUE }, text("Hi", { color: WHITE }), ...veil(RED_50)),
      );
      expect(trim(print(ansi, W, H))).toEqual("Hi\n");
      expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
        .toEqual(`
mmBB
BBBB`.trim());
      expect(
        picture(ansi, "fg", { ".": undefined, p: [255, 127, 127] }),
      ).toEqual(`
pp..
....`.trim());
    });

    it("keeps the glyph's text attributes", async () => {
      let ansi = await render(
        root(
          { bg: BLUE },
          text("Hi", { color: WHITE, attrs: 0x01 }),
          ...veil(RED_50),
        ),
      );
      expect(ansi).toContain("\x1b[1m");
    });

    it("replaces the glyph beneath an opaque element", async () => {
      let ansi = await render(
        root(
          { bg: BLUE },
          text("Hi", { color: WHITE }),
          ...veil(rgba(255, 0, 0)),
        ),
      );
      expect(trim(print(ansi, W, H))).toEqual("\n");
    });

    it("tints a default-foreground glyph from the reported foreground", async () => {
      let t = await term();
      reportTheme(t, "foreground-color", BLACK_THEME);
      let ansi = await render(
        root({ bg: BLUE }, text("Hi"), ...veil(RED_50)),
        t,
      );
      expect(
        picture(ansi, "fg", { ".": undefined, r: [128, 0, 0] }),
      ).toEqual(`
rr..
....`.trim());
    });
  });

  describe("foregrounds", () => {
    it("composites translucent text against the cell background", async () => {
      let ansi = await render(
        root({ bg: BLUE }, text("Hi", { color: WHITE_50 })),
      );
      expect(
        picture(ansi, "fg", { ".": undefined, l: [128, 128, 255] }),
      ).toEqual(`
ll..
....`.trim());
    });

    it("keeps text attributes when the text color is translucent", async () => {
      let ansi = await render(
        root({ bg: BLUE }, text("Hi", { color: WHITE_50, attrs: 0x01 })),
      );
      expect(ansi).toContain("\x1b[1m");
      expect(ansi).toContain("\x1b[38;2;128;128;255m");
    });

    it("keeps the alpha of an inherited color", async () => {
      let ansi = await render(
        root({ bg: BLUE, color: WHITE_50 }, text("Hi")),
      );
      expect(
        picture(ansi, "fg", { ".": undefined, l: [128, 128, 255] }),
      ).toEqual(`
ll..
....`.trim());
    });

    it("keeps the alpha of currentcolor in a background field", async () => {
      let ansi = await render(
        root({ bg: BLUE, color: RED_50 }, text("Hi", { bg: "currentcolor" })),
      );
      expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
        .toEqual(`
mmBB
BBBB`.trim());
    });

    it("draws no glyph for a transparent text color", async () => {
      for (let color of [0xff0000, "transparent"]) {
        let ansi = await render(
          root(
            { bg: BLUE },
            text("Hi", { color: WHITE }),
            ...veil(rgba(0, 0, 0, 0), text("xy", { color })),
          ),
        );
        expect(trim(print(ansi, W, H))).toEqual("Hi\n");
      }
    });

    it("paints the background under both columns of a transparent wide glyph", async () => {
      let ansi = await render(
        root({ bg: BLUE }, text("中", { color: "transparent", bg: RED_50 })),
      );
      expect(picture(ansi, "bg", { B: [0, 0, 255], m: [128, 0, 127] }))
        .toEqual("mmBB\nBBBB");
    });

    it("keeps the background beneath a transparent emoji", async () => {
      let ansi = await render(
        root({ bg: BLUE }, text("⚠️", { color: "transparent" })),
      );
      expect(picture(ansi, "bg", { B: [0, 0, 255] })).toEqual("BBBB\nBBBB");
    });

    it("draws no border glyphs for a transparent border color", async () => {
      let ansi = decode(
        (await createTerm({ width: 4, height: 3, terminfo: TRUECOLOR_INFO }))
          .render([
            open("box", {
              layout: { width: fixed(4), height: fixed(3) },
              border: { color: 0xffffff, left: 1, right: 1, top: 1, bottom: 1 },
            }),
            close(),
          ], { mode: "line" }).output,
      );
      expect(trim(print(ansi, 4, 3))).toEqual("\n\n");
    });

    it("composites a border's color after its background", async () => {
      let t = await createTerm({
        width: 4,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      let ansi = decode(
        t.render([
          open("box", {
            layout: { width: fixed(4), height: fixed(3) },
            bg: BLUE,
            border: {
              color: WHITE_50,
              bg: RED_50,
              left: 1,
              right: 1,
              top: 1,
              bottom: 1,
            },
          }),
          close(),
        ], { mode: "line" }).output,
      );
      let corner = ansi.slice(0, ansi.indexOf("┌"));
      expect(corner).toContain("\x1b[48;2;128;0;127m");
      expect(corner).toContain("\x1b[38;2;192;128;191m");
    });
  });

  describe("opposite border sides sharing a cell", () => {
    let border = (
      width: number,
      height: number,
      sides: Parameters<typeof open>[1],
    ) =>
      render(root(
        { bg: BLUE },
        open("shared", {
          layout: { width: fixed(width), height: fixed(height) },
          ...sides,
        }),
        close(),
      ));
    let legend = { B: [0, 0, 255], m: [128, 0, 127] } as const;

    it("blend one background on a one-row element", async () => {
      let ansi = await border(3, 1, {
        border: { bg: RED_50, top: 1, right: 1, bottom: 1, left: 1 },
      });
      expect(picture(ansi, "bg", legend)).toEqual("mmmB\nBBBB");
    });

    it("blend one background on a one-column element", async () => {
      let ansi = await border(1, 2, {
        border: { bg: RED_50, top: 1, right: 1, bottom: 1, left: 1 },
      });
      expect(picture(ansi, "bg", legend)).toEqual("mBBB\nmBBB");
    });

    it("take the last side's background, or the first's when it has none", async () => {
      let over = await border(2, 1, {
        border: {
          top: { width: 1, bg: WHITE },
          bottom: { width: 1, bg: RED_50 },
        },
      });
      expect(picture(over, "bg", legend)).toEqual("mmBB\nBBBB");
      let first = await border(2, 1, {
        border: { top: { width: 1, bg: RED_50 }, bottom: 1 },
      });
      expect(picture(first, "bg", legend)).toEqual("mmBB\nBBBB");
    });
  });

  describe("lines", () => {
    let underlined = (underlineColor: number | string, bg?: number) =>
      text("Hi", { underline: "wavy", underlineColor, bg });
    let thin = (color: number, props: Parameters<typeof open>[1] = {}) => [
      open("thin", {
        layout: { width: fixed(2), height: fixed(1) },
        border: { color, bottom: "thin" },
        ...props,
      }),
      close(),
    ];

    it("composites an underline color over the cell background", async () => {
      expect(await lines(root({ bg: BLUE }, underlined(RED_50))))
        .toEqual(["128:0:127"]);
    });

    it("composites an underline color after the text's own background", async () => {
      expect(await lines(root({ bg: BLUE }, underlined(WHITE_50, RED_50))))
        .toEqual(["192:128:191"]);
    });

    it("composites an underline color over the reported background", async () => {
      let t = await term(STYLED);
      reportTheme(t, "background-color", WHITE_THEME);
      expect(await lines(root({}, underlined(RED_50)), t))
        .toEqual(["255:127:127"]);
    });

    it("draws an underline color opaque over an unknown background at any α", async () => {
      expect(await lines(root({}, underlined(RED_25)))).toEqual(["255:0:0"]);
      expect(await lines(root({ bg: "-ansi-blue" }, underlined(RED_25))))
        .toEqual(["255:0:0"]);
    });

    it("composites a thin bottom side over the background", async () => {
      expect(await lines(root({ bg: BLUE }, ...thin(RED_50))))
        .toEqual(["128:0:127"]);
    });

    it("composites a thin bottom side once over its element's translucent background", async () => {
      expect(
        await lines(root({ bg: BLUE }, ...thin(WHITE_50, { bg: RED_50 }))),
      ).toEqual(["192:128:191"]);
    });

    it("composites a thin bottom side over the background of the side border it crosses", async () => {
      let ops = root(
        { bg: BLUE },
        ...thin(0, {
          border: {
            color: WHITE_50,
            bottom: "thin",
            left: { width: 1, bg: RED_50 },
          },
        }),
      );
      expect((await lines(ops)).sort()).toEqual(["128:128:255", "192:128:191"]);
    });

    it("composites thin sides drawn in the cell foreground", async () => {
      let legend = { ".": undefined, m: [128, 0, 127] } as const;
      let bottom = await render(root({ bg: BLUE }, ...thin(RED_50)));
      expect(picture(bottom, "fg", legend)).toEqual("mm..\n....");
      let top = await render(
        root(
          { bg: BLUE },
          ...thin(0, { border: { color: RED_50, top: "thin" } }),
        ),
      );
      expect(picture(top, "fg", legend)).toEqual("mm..\n....");
    });

    it("draws no thin side that inherits a transparent color", async () => {
      let ansi = await render(
        root(
          { color: "transparent" },
          ...thin(0, {
            border: { color: "currentcolor", top: "thin", bottom: "thin" },
          }),
        ),
      );
      expect(ansi).not.toContain("\x1b[4m");
      expect(ansi).not.toContain("\x1b[53m");
    });

    it("tints an underline color beneath a translucent element", async () => {
      let covered = (color: number | string, bg: number) =>
        lines(root({ bg: BLUE }, underlined(color), ...veil(bg)));
      expect(await covered(WHITE, RED_50)).toEqual(["255:127:127"]);
      expect(await covered("-ansi-green", RED_50)).toEqual(["5:2"]);
      expect(await covered("-ansi-green", RED_25)).toEqual(["5:2"]);
    });

    it("leaves a default-colored underline to follow the tinted glyph", async () => {
      let ops = root(
        { bg: BLUE },
        text("Hi", { color: WHITE, underline: "solid" }),
        ...veil(RED_50),
      );
      expect(await lines(ops)).toEqual([]);
      let ansi = await render(ops, await term(STYLED));
      expect(ansi).toContain("\x1b[4m\x1b[38;2;255;127;127m");
    });
  });

  describe("terminal defaults", () => {
    it("emits untouched cells as the terminal default", async () => {
      let ansi = await render(root({}, ...patch(rgba(255, 0, 0, 0))));
      expect(ansi).not.toContain("\x1b[48;2;");
    });

    it("blends over the reported background", async () => {
      let t = await term();
      reportTheme(t, "background-color", WHITE_THEME);
      let ansi = await render(root({}, ...patch(RED_50)), t);
      expect(picture(ansi, "bg", { ".": undefined, p: [255, 127, 127] }))
        .toEqual(`
pp..
....`.trim());
    });

    it("re-emits composited cells on the next render after a theme change", async () => {
      let t = await term();
      let frame = root({}, ...patch(RED_25));
      t.render(frame);
      expect(t.render(frame).output.length).toBe(0);

      reportTheme(t, "background-color", WHITE_THEME);
      let ansi = decode(t.render(frame).output);
      expect(ansi).toContain("\x1b[48;2;255;191;191m");
    });
  });

  describe("reported palette entries", () => {
    // deliberately unlike the nominal blue and green
    let blue = { r: 0, g: 0, b: 201 };
    let green = { r: 1, g: 101, b: 1 };

    it("blends a translucent background over a reported entry", async () => {
      let t = await term();
      reportPalette(t, 4, blue);
      for (
        let [bg, blended] of [
          [RED_50, "128;0;100"],
          [RED_25, "64;0;151"],
        ] as const
      ) {
        let ansi = await render(root({ bg: "-ansi-blue" }, ...patch(bg)), t);
        expect(ansi).toContain(`\x1b[48;2;${blended}m  `);
        // cells nothing blended over keep the entry itself
        expect(ansi).toContain("\x1b[44m  ");
      }
    });

    it("blends over the high entries", async () => {
      let t = await term();
      reportPalette(t, 15, { r: 201, g: 201, b: 201 });
      let ansi = await render(
        root({ bg: "-ansi-bright-white" }, ...patch(rgba(0, 0, 0, 128))),
        t,
      );
      expect(ansi).toContain("\x1b[48;2;100;100;100m  ");
    });

    it("composites translucent text over a reported entry", async () => {
      let t = await term();
      reportPalette(t, 4, blue);
      let ansi = await render(
        root({ bg: "-ansi-blue" }, text("Hi", { color: RED_50 })),
        t,
      );
      expect(ansi).toContain("\x1b[38;2;128;0;100m\x1b[44mHi");
    });

    it("tints a glyph and an underline in a reported entry", async () => {
      let t = await term(STYLED);
      reportPalette(t, 2, green);
      let ops = root(
        { bg: BLUE },
        text("Hi", {
          color: "-ansi-green",
          underline: "wavy",
          underlineColor: "-ansi-green",
        }),
        ...veil(RED_50),
      );
      expect(await render(ops, t)).toContain("\x1b[38;2;128;50;0m");
      expect(await lines(ops, t)).toEqual(["128:50:0"]);
    });

    it("does not blend with another entry's color", async () => {
      let t = await term();
      reportPalette(t, 2, green);
      let ansi = await render(root({ bg: "-ansi-blue" }, ...patch(RED_25)), t);
      expect(ansi).not.toContain("\x1b[48;");
    });

    it("re-emits only blended cells when an entry is reported", async () => {
      let t = await term();
      let frame = root({ bg: "-ansi-blue" }, ...patch(RED_25));
      t.render(frame);
      reportPalette(t, 4, blue);
      expect(decode(t.render(frame).output)).toBe(
        "\x1b[0m\x1b[48;2;64;0;151m\x1b[1;1H  ",
      );
    });
  });

  describe("unknown destinations", () => {
    it("takes the source over an unreported default background at α ≥ 128", async () => {
      let ansi = await render(root({}, ...patch(RED_50)));
      expect(picture(ansi, "bg", { ".": undefined, R: [255, 0, 0] })).toEqual(
        `
RR..
....`.trim(),
      );
    });

    it("keeps an unreported default background at α < 128", async () => {
      let ansi = await render(root({}, ...patch(RED_25)));
      expect(ansi).not.toContain("\x1b[48;");
    });

    it("takes the source over an unreported palette background at α ≥ 128", async () => {
      let ansi = await render(root({ bg: "-ansi-blue" }, ...patch(RED_50)));
      expect(ansi).toContain("\x1b[48;2;255;0;0m");
      expect(ansi).toContain("\x1b[44m");
    });

    it("keeps an unreported palette background at α < 128", async () => {
      let ansi = await render(root({ bg: "-ansi-blue" }, ...patch(RED_25)));
      expect(ansi).not.toContain("\x1b[48;");
      expect(ansi).toContain("\x1b[44m");
    });

    it("keeps an unreported default-foreground glyph visible at any α", async () => {
      let over = await render(root({}, text("Hi"), ...veil(RED_50)));
      expect(over).not.toContain("\x1b[38;");
      expect(picture(over, "bg", { ".": undefined, R: [255, 0, 0] })).toEqual(
        `
RR..
....`.trim(),
      );

      let under = await render(
        root({ bg: BLUE }, text("Hi"), ...veil(RED_25)),
      );
      expect(under).not.toContain("\x1b[38;");
      expect(picture(under, "bg", { B: [0, 0, 255], v: [64, 0, 191] }))
        .toEqual(`
vvBB
BBBB`.trim());
    });

    it("keeps an unreported palette-colored glyph beneath a translucent element", async () => {
      let ansi = await render(
        root({}, text("Hi", { color: "-ansi-green" }), ...veil(RED_50)),
      );
      expect(ansi).toContain("\x1b[32m");
      expect(ansi).toContain("\x1b[48;2;255;0;0m");
      expect(ansi).not.toContain("\x1b[38;");
    });

    it("paints translucent text opaque over an unknown background at any α", async () => {
      for (let color of [WHITE_50, WHITE_25]) {
        let ansi = await render(root({}, text("Hi", { color })));
        expect(
          picture(ansi, "fg", { ".": undefined, W: [255, 255, 255] }),
        ).toEqual(`
WW..
....`.trim());
      }
    });
  });
});
