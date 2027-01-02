// deno-lint-ignore-file no-control-regex
import { describe, expect, it } from "./suite.ts";
import {
  close,
  createTerm,
  fixed,
  grow,
  type InputEvent,
  type Op,
  open,
  type OpenElement,
  percent,
  rgba,
  text,
} from "../mod.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { print } from "./print.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const trim = (value: string) =>
  value.split("\n").map((line) => line.trimEnd()).join("\n");

/* eighth-block ramps used for sub-cell rect edges: ▏▎▍▌▋▊▉ and ▁▂▃▄▅▆▇ */
const EIGHTH_BLOCKS = /[▁-▇▉-▏]/;

describe("transitions", () => {
  describe("deltaTime", () => {
    it("accepts explicit deltaTime without throwing", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      let result = term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        text("hi"),
        close(),
      ], { deltaTime: 0.016 });
      expect(result.output).toBeInstanceOf(Uint8Array);
    });
  });

  describe("animating", () => {
    it("reports animating=false for a static frame", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      let result = term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        text("hi"),
        close(),
      ]);
      expect(result.animating).toBe(false);
    });
  });

  describe("lifecycle", () => {
    it("advances replayed transition targets with each render's deltaTime", async () => {
      let direct = await createTerm({ width: 6, height: 2 });
      let cached = await createTerm({ width: 6, height: 2 });
      let frame = (bg: number) => [
        open("box", {
          layout: { width: fixed(4), height: fixed(1) },
          bg,
          transition: { duration: 0.2, properties: ["bg"] as const },
        }),
        text("T"),
        close(),
      ];
      let initial = frame(rgba(255, 0, 0));
      let target = frame(rgba(0, 0, 255));
      direct.render(initial, { deltaTime: 0 });
      cached.render(initial, { deltaTime: 0 });
      direct.render(target, { deltaTime: 0 });
      let previous = cached.render(target, { deltaTime: 0 });
      let states: boolean[] = [];
      for (let deltaTime of [0.05, 0.05, 0.1, 0.1, 0.1]) {
        let expected = direct.render(target, { deltaTime, mode: "line" });
        previous = cached.render([previous.info.get("box")!.replay], {
          deltaTime,
          mode: "line",
        });
        expect(previous.animating).toBe(expected.animating);
        expect(decode(previous.output)).toEqual(decode(expected.output));
        expect(trim(print(decode(previous.output), 6, 2))).toEqual("T\n");
        states.push(previous.animating);
      }
      expect(states).toContain(true);
      expect(states.at(-1)).toBe(false);
    });

    it("animates bg change between frames", async () => {
      let term = await createTerm({ width: 20, height: 5 });
      let frame = (bg: number): Op[] => [
        open("box", {
          layout: { width: fixed(10), height: fixed(3) },
          bg,
          transition: {
            duration: 0.2,
            easing: "easeInOut",
            properties: ["bg"],
          },
        }),
        close(),
      ];

      let r0 = term.render(frame(rgba(255, 0, 0)), { deltaTime: 0 });
      expect(r0.animating).toBe(false);

      term.render(frame(rgba(0, 0, 255)), { deltaTime: 0 });
      let mid = term.render(frame(rgba(0, 0, 255)), { deltaTime: 0.1 });
      expect(mid.animating).toBe(true);

      term.render(frame(rgba(0, 0, 255)), { deltaTime: 0.15 });
      let done = term.render(frame(rgba(0, 0, 255)), { deltaTime: 0.05 });
      expect(done.animating).toBe(false);
    });

    it("reports animating=false when duration is 0", async () => {
      let term = await createTerm({ width: 10, height: 3 });
      let frame = (bg: number): Op[] => [
        open("box", {
          layout: { width: fixed(5), height: fixed(2) },
          bg,
          transition: { duration: 0, properties: ["bg"] },
        }),
        close(),
      ];

      term.render(frame(rgba(255, 0, 0)), { deltaTime: 0 });
      let r = term.render(frame(rgba(0, 0, 255)), { deltaTime: 0.1 });
      expect(r.animating).toBe(false);
    });
  });

  describe("system colors", () => {
    it("switches between sRGB and a system color at half progress", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      let frame = (bg: number | string, deltaTime: number) =>
        new TextDecoder().decode(
          term.render([
            open("box", {
              layout: { width: fixed(4), height: fixed(1) },
              bg,
              transition: {
                duration: 0.2,
                easing: "linear",
                properties: ["bg"],
              },
            }),
            close(),
          ], { deltaTime }).output,
        );

      let steps = [0, 0.05, 0.05, 0.05, 0.05, 0.05];
      expect(frame(rgba(255, 0, 0), 0)).toBe(
        "\x1b[0m\x1b[48;2;255;0;0m\x1b[1;1H    ",
      );
      expect(steps.map((dt) => frame("-ansi-blue", dt))).toEqual([
        "",
        "",
        "",
        "\x1b[0m\x1b[44m\x1b[1;1H    ",
        "",
        "",
      ]);
      expect(steps.map((dt) => frame(rgba(0, 255, 0), dt))).toEqual([
        "",
        "",
        "",
        "\x1b[0m\x1b[48;2;0;255;0m\x1b[1;1H    ",
        "",
        "",
      ]);
    });

    let palette = (index: number, r: number, g: number, b: number) =>
      ({
        type: "capability",
        key: "palette-color",
        value: { index, color: { r, g, b } },
      }) satisfies InputEvent;

    async function fader(events: InputEvent[]) {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      term.update(events);
      let frame = (bg: number | string, deltaTime: number) => {
        let { output, animating } = term.render([
          open("box", {
            layout: { width: fixed(4), height: fixed(1) },
            bg,
            transition: {
              duration: 0.5,
              easing: "linear",
              properties: ["bg"],
            },
          }),
          close(),
        ], { deltaTime });
        // SGR reset, then a background code unless it is the default
        let painted = decode(output).match(/^\x1b\[0m(?:\x1b\[([\d;]+)m)?/);
        let sgr = painted ? painted[1] ?? "default" : "";
        return { sgr, animating };
      };
      let fade = (from: number | string, to: number | string) => {
        let first = frame(from, 0).sgr;
        let steps = [0, 0.125, 0.125, 0.125, 0.125, 0.125].map((dt) =>
          frame(to, dt).sgr
        );
        return [first, ...steps];
      };
      return { term, frame, fade };
    }

    it("interpolates between two reported palette colors", async () => {
      let { fade } = await fader([
        palette(1, 200, 0, 0),
        palette(4, 0, 0, 200),
      ]);
      expect(fade("-ansi-red", "-ansi-blue")).toEqual([
        "41",
        "",
        "",
        "48;2;150;0;50",
        "48;2;100;0;100",
        "48;2;50;0;150",
        "44",
      ]);
    });

    it("interpolates between a reported palette color and sRGB", async () => {
      let { fade } = await fader([palette(12, 0, 0, 200)]);
      expect(fade(rgba(200, 0, 0), "-ansi-bright-blue")).toEqual([
        "48;2;200;0;0",
        "",
        "",
        "48;2;150;0;50",
        "48;2;100;0;100",
        "48;2;50;0;150",
        "104",
      ]);
    });

    it("keeps a reported palette color's hue in a fade to transparent", async () => {
      let { fade } = await fader([
        palette(1, 200, 0, 0),
        {
          type: "capability",
          key: "background-color",
          value: { r: 0, g: 0, b: 0 },
        },
      ]);
      expect(fade("-ansi-red", "transparent")).toEqual([
        "41",
        "",
        "",
        "48;2;150;0;0",
        "48;2;100;0;0",
        "48;2;50;0;0",
        "default",
      ]);
    });

    it("interpolates from the reported default background", async () => {
      let { fade } = await fader([
        {
          type: "capability",
          key: "background-color",
          value: { r: 0, g: 40, b: 0 },
        },
      ]);
      expect(fade(rgba(0, 200, 0), "Canvas")).toEqual([
        "48;2;0;200;0",
        "",
        "",
        "48;2;0;160;0",
        "48;2;0;120;0",
        "48;2;0;80;0",
        "default",
      ]);
    });

    it("keeps a palette color's own code while another property animates", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      term.update([palette(4, 0, 0, 200)]);
      let frame = (width: number, deltaTime: number) =>
        term.render([
          open("box", {
            layout: { width: fixed(width), height: fixed(1) },
            bg: "-ansi-blue",
            transition: { duration: 0.2, properties: ["width", "bg"] },
          }),
          close(),
        ], { deltaTime, mode: "line" });
      frame(2, 0);
      frame(4, 0.1);
      let mid = frame(4, 0);
      expect(mid.animating).toBe(true);
      expect(decode(mid.output)).toContain("\x1b[44m");
      expect(decode(mid.output)).not.toContain("48;2");
    });

    it("switches at half progress when one palette color is unreported", async () => {
      let { fade } = await fader([palette(1, 200, 0, 0)]);
      expect(fade("-ansi-red", "-ansi-blue")).toEqual([
        "41",
        "",
        "",
        "",
        "44",
        "",
        "",
      ]);
    });

    it("keeps the pace of the transition when a color is reported midway", async () => {
      let { term, frame } = await fader([palette(1, 200, 0, 0)]);
      frame("-ansi-red", 0);
      frame("-ansi-blue", 0);
      frame("-ansi-blue", 0.125);
      expect(frame("-ansi-blue", 0.125)).toEqual({ sgr: "", animating: true });
      term.update([palette(4, 0, 0, 200)]);
      expect(frame("-ansi-blue", 0.125)).toEqual({
        sgr: "48;2;100;0;100",
        animating: true,
      });
      expect(frame("-ansi-blue", 0.125).sgr).toBe("48;2;50;0;150");
      expect(frame("-ansi-blue", 0.125)).toEqual({
        sgr: "44",
        animating: false,
      });
    });

    it("keeps reported palette colors across a resize", async () => {
      let { term, fade } = await fader([
        palette(1, 200, 0, 0),
        palette(4, 0, 0, 200),
      ]);
      term.update([{ type: "resize", width: 4, height: 2 }]);
      expect(fade("-ansi-red", "-ansi-blue")[4]).toBe("48;2;100;0;100");
    });
  });

  describe("alpha", () => {
    it("fades a background between alpha values", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      let frame = (bg: number, deltaTime: number) =>
        decode(
          term.render([
            open("root", {
              layout: { width: grow(), height: grow() },
              bg: rgba(0, 0, 255),
            }),
            open("box", {
              layout: { width: fixed(4), height: fixed(1) },
              bg,
              transition: {
                duration: 0.2,
                easing: "linear",
                properties: ["bg"],
              },
            }),
            close(),
            close(),
          ], { deltaTime }).output,
        );

      frame(rgba(255, 0, 0, 64), 0);
      let steps = [0, 0.05, 0.05, 0.05, 0.05, 0.05];
      let reds = steps
        .map((dt) => frame(rgba(255, 0, 0), dt))
        .map((out) => /48;2;(\d+);0;(\d+)m/.exec(out))
        .filter((match) => match !== null)
        .map((match) => [Number(match[1]), Number(match[2])]);

      expect(reds.length).toBeGreaterThan(2);
      expect(reds.at(-1)).toEqual([255, 0]);
      for (let i = 1; i < reds.length; i++) {
        expect(reds[i][0]).toBeGreaterThan(reds[i - 1][0]);
        expect(reds[i][1]).toBeLessThan(reds[i - 1][1]);
      }
    });

    it("keeps a color's hue through a fade to or from transparent", async () => {
      let red = rgba(255, 0, 0);
      let fade = async (from: number | string, to: number | string) => {
        let term = await createTerm({
          width: 1,
          height: 1,
          terminfo: TRUECOLOR_INFO,
        });
        let frame = (bg: number | string, deltaTime: number) =>
          decode(
            term.render([
              open("root", {
                layout: { width: grow(), height: grow() },
                bg: rgba(255, 255, 255),
              }),
              open("box", {
                layout: { width: fixed(1), height: fixed(1) },
                bg,
                transition: {
                  duration: 1,
                  easing: "linear",
                  properties: ["bg"],
                },
              }),
              close(),
              close(),
            ], { deltaTime, mode: "line" }).output,
          );
        frame(from, 0);
        frame(to, 0);
        return [0.25, 0.25, 0.25, 0.25, 0.25].map((dt) =>
          /48;2;([\d;]+)m/.exec(frame(to, dt))?.[1]
        );
      };
      let steps = [
        "255;255;255",
        "255;191;191",
        "255;127;127",
        "255;64;64",
        "255;0;0",
      ];
      expect(await fade("transparent", red)).toEqual(steps);
      expect(await fade("#00ff0000", red)).toEqual(steps);
      expect(await fade(red, "transparent")).toEqual(steps.toReversed());
    });
  });

  describe("sub-cell edges", () => {
    it("renders a partial-block edge for a fractional rect width", async () => {
      let W = 16, H = 4;
      let term = await createTerm({ width: W, height: H });
      let frame = (w: number): Op[] => [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", {
          layout: { width: fixed(w), height: fixed(2) },
          bg: rgba(255, 0, 0),
          transition: {
            duration: 0.3,
            easing: "easeInOut",
            properties: ["width"],
          },
        }),
        close(),
        close(),
      ];

      // establish start width, then retarget so the box is mid-transition
      term.render(frame(4), { deltaTime: 0 });
      term.render(frame(12), { deltaTime: 0 });

      // step through the curve; the leading edge lands on fractional columns,
      // which must render as eighth-block glyphs rather than snapping.
      let sawPartial = false;
      for (let dt of [0.05, 0.08, 0.1, 0.12, 0.15]) {
        let r = term.render(frame(12), { deltaTime: dt });
        if (EIGHTH_BLOCKS.test(print(decode(r.output), W, H))) {
          sawPartial = true;
          break;
        }
      }
      expect(sawPartial).toBe(true);
    });

    it("clears combining marks when an edge repaints a marked cell", async () => {
      // The overlay floats at x=12.5, so its left edge lands mid-cell over
      // cell 12. Floating elements paint after earlier siblings, so in this
      // single frame the text first writes "e" + U+0301 into cell 12 and the
      // overlay's edge glyph then overwrites it — the edge path must clear
      // the mark the way setcell does.
      let W = 21, H = 3;
      let term = await createTerm({ width: W, height: H });
      let frame: Op[] = [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", { layout: { width: percent(1), height: fixed(1) } }),
        text("abcdefghijkl" + "e\u0301"), // U+0301 lands in cell 12
        close(),
        open("overlay", {
          layout: { width: fixed(4), height: fixed(1) },
          bg: rgba(0, 0, 255),
          floating: { x: 12.5, attachTo: "parent" },
        }),
        close(),
        close(),
      ];

      let out = decode(term.render(frame, { deltaTime: 0 }).output);
      // The overlay's edge glyph must be painted over the marked cell…
      expect(EIGHTH_BLOCKS.test(print(out, W, H))).toBe(true);
      // …and must not inherit the stale combining mark.
      expect(out).not.toContain("\u0301");
    });

    it("renders lower-block edges for a fractional rect height", async () => {
      let W = 14, H = 6;
      let term = await createTerm({ width: W, height: H });
      let frame: Op[] = [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", {
          layout: { width: fixed(6), height: fixed(3) },
          bg: rgba(255, 0, 0),
          floating: { x: 2, y: 1.5, attachTo: "parent" },
        }),
        close(),
        close(),
      ];

      let grid = print(
        decode(term.render(frame, { deltaTime: 0 }).output),
        W,
        H,
      )
        .split("\n");
      // top edge covers the bottom half of row 1, bottom edge the top half of
      // row 4; x is integer-aligned so there are no side ramps or corners.
      // The paper is the terminal's default background, which has no fg
      // form, so the bottom edge draws the fill as an upper half block.
      expect(grid[1].slice(2, 8)).toBe("▄▄▄▄▄▄");
      expect(grid[4].slice(2, 8)).toBe("▀▀▀▀▀▀");
      expect(grid[2].slice(1, 9)).toBe("        ");
    });

    it("rounds edges over the default background to one-eighth or half blocks", async () => {
      let W = 12, H = 3;
      let term = await createTerm({ width: W, height: H });
      let at = (x: number): Op[] => [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", {
          layout: { width: fixed(4), height: fixed(1) },
          bg: rgba(255, 0, 0),
          floating: { x, y: 1, attachTo: "parent" },
        }),
        close(),
        close(),
      ];
      let row = (x: number) =>
        print(decode(term.render(at(x), { deltaTime: 0 }).output), W, H)
          .split("\n")[1];
      // the right edges draw full left-eighth ramps; on the left edge the
      // fill must be the fg, so 7/8 coverage rounds up to a full cell
      expect(row(2.125).slice(2, 7)).toBe("    ▏");
      // 5/8 coverage rounds to a right half block on the left edge
      expect(row(2.375).slice(2, 7)).toBe("▐   ▍");
      // 1/8 coverage draws a right one-eighth block
      expect(row(2.875).slice(2, 7)).toBe("▕   ▉");
    });

    it("draws a rect that covers no whole cell by cell coverage", async () => {
      let W = 8, H = 4;
      let term = await createTerm({ width: W, height: H });
      let frame: Op[] = [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", {
          layout: { width: fixed(1), height: fixed(1) },
          bg: rgba(255, 0, 0),
          floating: { x: 2.5, y: 1.5, attachTo: "parent" },
        }),
        close(),
        close(),
      ];
      let out = decode(term.render(frame, { deltaTime: 0 }).output);
      expect(out).not.toMatch(EIGHTH_BLOCKS);
      expect(out).not.toMatch(/[▀▐▔▕]/);
      expect(out).toContain("\x1b[48;5;196m \x1b[0m");
    });
  });

  describe("sub-cell edges shared with other content", () => {
    let red = rgba(255, 0, 0);
    let green = rgba(0, 255, 0);
    let blue = rgba(0, 0, 255);
    let gray = rgba(40, 40, 40);

    /* print() drops colors, so also repaint the grid from `rows` of one-cell
     * texts. A cell of any other color would produce output. */
    async function expectCells(
      ops: Op[],
      bg: number | undefined,
      rows: Op[][],
    ) {
      let W = rows[0].length, H = rows.length;
      let term = await createTerm({
        width: W,
        height: H,
        terminfo: TRUECOLOR_INFO,
      });
      let root = (id: string, children: Op[]) => [
        open(id, {
          layout: { width: grow(), height: grow(), direction: "ttb" },
          bg,
        }),
        ...children,
        close(),
      ];
      let out = decode(term.render(root("root", ops)).output);
      let cells = rows.flatMap((row, y) => [
        open(`row${y}`, { layout: { width: grow(), height: fixed(1) } }),
        ...row.flatMap((cell, x) => [
          open(`${x},${y}`, { layout: { width: fixed(1), height: fixed(1) } }),
          cell,
          close(),
        ]),
        close(),
      ]);
      expect(decode(term.render(root("cells", cells)).output)).toBe("");
      return trim(print(out, W, H));
    }

    let on = (bg: number, chars: string) =>
      [...chars].map((char) => text(char, { bg }));
    let blank = (count: number) =>
      Array.from({ length: count }, () => text(" "));

    for (let parent of [undefined, gray]) {
      let over = parent === undefined ? "the default background" : "a parent";

      it(`shows both colors where columns meet over ${over}`, async () => {
        let columns = [red, green, blue].flatMap((bg, i) => [
          open(`column${i}`, { layout: { width: grow(), height: grow() }, bg }),
          close(),
        ]);
        let ops = [
          open("columns", { layout: { width: grow(), height: grow() } }),
          ...columns,
          close(),
        ];
        expect(
          await expectCells(ops, parent, [[
            ...on(red, "   "),
            text("▍", { color: red, bg: green }),
            ...on(green, "  "),
            text("▋", { color: green, bg: blue }),
            ...on(blue, "   "),
          ]]),
        ).toEqual("   ▍  ▋");
      });

      it(`shows both colors where rows meet over ${over}`, async () => {
        let ops = [red, green].flatMap((bg, i) => [
          open(`half${i}`, { layout: { width: grow(), height: grow() }, bg }),
          close(),
        ]);
        expect(
          await expectCells(ops, parent, [
            on(red, " "),
            [text("▄", { color: green, bg: red })],
            on(green, " "),
          ]),
        ).toEqual("\n▄\n");
      });

      it(`shows both colors in reverse paint order over ${over}`, async () => {
        let box = (id: string, bg: number, x: number, width: number) => [
          open(id, {
            layout: { width: fixed(width), height: fixed(1) },
            floating: { x, attachTo: "parent" },
            bg,
          }),
          close(),
        ];
        expect(
          await expectCells(
            [...box("right", green, 1.25, 1.75), ...box("left", red, 0, 1.25)],
            parent,
            [[
              ...on(red, " "),
              text("▎", { color: red, bg: green }),
              ...on(green, " "),
            ]],
          ),
        ).toEqual(" ▎");
      });
    }

    let label = (x: number, y = 0, height = 1): Op[] => [
      open("box", {
        layout: { width: fixed(6), height: fixed(height) },
        floating: { x, y, attachTo: "parent" },
        bg: red,
      }),
      text("abcdef"),
      close(),
    ];

    it("keeps a label on its box's background at a left edge", async () => {
      expect(
        await expectCells(label(1.4), undefined, [[
          ...blank(1),
          ...on(red, "abcdef"),
          text("▍", { color: red }),
        ]]),
      ).toEqual(" abcdef▍");
    });

    it("keeps a label on its box's background at a right edge", async () => {
      expect(
        await expectCells(label(1.6), undefined, [[
          ...blank(1),
          text("▐", { color: red }),
          ...on(red, "abcdef"),
        ]]),
      ).toEqual(" ▐abcdef");
    });

    it("keeps a label on its box's background in a corner", async () => {
      expect(
        await expectCells(label(1.4, 0.4, 2), undefined, [
          [...blank(1), ...on(red, "abcdef"), ...blank(1)],
          [
            ...blank(1),
            text("▐", { color: red }),
            ...on(red, "     "),
            text("▍", { color: red }),
          ],
          [
            ...blank(2),
            ...Array.from({ length: 5 }, () => text("▀", { color: red })),
            ...blank(1),
          ],
        ]),
      ).toEqual([" abcdef", " ▐     ▍", "  ▀▀▀▀▀"].join("\n"));
    });

    it("keeps a label of wide glyphs at a top edge", async () => {
      for (let alpha of [255, 128]) {
        let term = await createTerm({
          width: 6,
          height: 3,
          terminfo: TRUECOLOR_INFO,
        });
        let { output } = term.render([
          open("root", { layout: { width: grow(), height: grow() }, bg: gray }),
          open("box", {
            layout: { width: fixed(6), height: fixed(2) },
            floating: { x: 0, y: 0.4, attachTo: "parent" },
            bg: rgba(255, 0, 0, alpha),
          }),
          text("世界"),
          close(),
          close(),
        ], { mode: "line" });
        expect(decode(output)).toContain("世界");
      }
    });

    it("draws a wide glyph over earlier narrow text", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      let { output } = term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        text("abcd"),
        open("over", {
          layout: { width: fixed(2), height: fixed(1) },
          floating: { x: 1, y: 0, attachTo: "parent" },
        }),
        text("世"),
        close(),
        close(),
      ], { mode: "line" });
      let row = decode(output);
      expect(row).toContain("世");
      expect(row).not.toContain("c");
    });

    it("keeps text beside a box off its background", async () => {
      let ops = [
        label(1.6)[0],
        close(),
        open("over", {
          layout: { width: fixed(2), height: fixed(1) },
          floating: { x: 0, attachTo: "parent" },
        }),
        text("xy"),
        close(),
      ];
      expect(
        await expectCells(ops, undefined, [[
          text("x"),
          text("y"),
          ...on(red, "     "),
          text("▋", { color: red }),
        ]]),
      ).toEqual("xy     ▋");
    });

    it("draws a translucent box on covered cells, keeping the text beneath", async () => {
      let ops = [
        text("abcdef"),
        open("over", {
          layout: { width: fixed(3), height: fixed(1) },
          floating: { x: 1.4, attachTo: "parent" },
          bg: rgba(255, 0, 0, 128),
        }),
        close(),
      ];
      let plain = (chars: string) =>
        [...chars].map((char) => text(char, { color: rgba(0, 0, 0) }));
      let tinted = [..."bcd"].map((char) =>
        text(char, { color: rgba(128, 0, 0), bg: rgba(148, 20, 20) })
      );
      ops[0] = text("abcdef", { color: rgba(0, 0, 0) });
      expect(
        await expectCells(ops, gray, [[
          ...plain("a"),
          ...tinted,
          ...plain("ef"),
        ]]),
      ).toEqual("abcdef");
    });

    let half = rgba(255, 0, 0, 128);
    /* `half` over gray */
    let pink = rgba(148, 20, 20);
    let over = (id: string, x: number, width: number, bg: number, y = 0) => [
      open(id, {
        layout: { width: fixed(width), height: fixed(1) },
        floating: { x, y, attachTo: "parent" },
        bg,
      }),
      close(),
    ];
    let tint = (bg: number) => text(" ", { bg });

    it("shows a translucent box's fraction over empty cells", async () => {
      expect(
        await expectCells(over("box", 0.75, 2.5, half), gray, [[
          text("▊", { color: gray, bg: pink }),
          tint(pink),
          tint(pink),
          text("▎", { color: pink, bg: gray }),
        ]]),
      ).toEqual("▊  ▎");
    });

    it("rounds a translucent edge over the default background", async () => {
      expect(
        await expectCells(over("box", 0.5, 2, half), undefined, [[
          text("▐", { color: red }),
          text(" ", { bg: red }),
          text("▌", { color: red }),
        ]]),
      ).toEqual("▐ ▌");
    });

    it("leaves unknown paper alone under a faint translucent edge", async () => {
      let faint = rgba(255, 0, 0, 100);
      expect(
        await expectCells(over("box", 0.5, 2, faint), undefined, [[
          text(" "),
          text(" "),
          text(" "),
        ]]),
      ).toEqual("");
    });

    it("keeps both colors where translucent boxes meet", async () => {
      let green50 = rgba(0, 255, 0, 128), lime = rgba(20, 148, 20);
      let blankGreen = text(" ", { bg: lime });
      let cells = [[
        tint(pink),
        text("▍", { color: pink, bg: lime }),
        blankGreen,
      ]];
      let left = over("left", 0, 1.375, half);
      let right = over("right", 1.375, 1.625, green50);
      expect(await expectCells([...left, ...right], gray, cells))
        .toEqual(" ▍");
      expect(await expectCells([...right, ...left], gray, cells))
        .toEqual(" ▍");
    });

    it("keeps the text beneath a translucent corner", async () => {
      let ops = [
        text("ab", { color: rgba(0, 0, 0) }),
        open("over", {
          layout: { width: fixed(2), height: fixed(2) },
          floating: { x: 0.25, y: 0.25, attachTo: "parent" },
          bg: half,
        }),
        close(),
      ];
      let term = await createTerm({
        width: 3,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      let out = decode(
        term.render([
          open("root", {
            layout: { width: grow(), height: grow() },
            bg: gray,
          }),
          ...ops,
          close(),
        ]).output,
      );
      expect(trim(print(out, 3, 3))).toEqual("ab\n▎ ▎\n ▆");
    });

    it("treats the spaces in a text as part of it", async () => {
      let term = await createTerm({
        width: 8,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      let { output } = term.render([
        open("root", { layout: { width: grow(), height: grow() }, bg: gray }),
        text("a b c", { color: rgba(0, 0, 0) }),
        open("over", {
          layout: { width: fixed(7), height: fixed(2) },
          floating: { x: 0, y: 0.25, attachTo: "parent" },
          bg: half,
        }),
        close(),
        close(),
      ]);
      expect(trim(print(decode(output), 8, 3))).toEqual(
        "a b c▆▆\n\n▆▆▆▆▆▆▆",
      );
    });

    it("keeps a wide glyph under a translucent edge", async () => {
      let term = await createTerm({
        width: 6,
        height: 1,
        terminfo: TRUECOLOR_INFO,
      });
      let { output } = term.render([
        open("root", { layout: { width: grow(), height: grow() }, bg: gray }),
        text("世", { color: rgba(0, 0, 0) }),
        ...over("over", 1.25, 2.25, half),
        close(),
      ], { mode: "line" });
      let row = decode(output);
      expect(row).toContain("世");
      expect(row).toContain("▌");
    });

    it("tints both colors of an edge beneath a translucent box", async () => {
      let ops = [
        open("box", {
          layout: { width: fixed(2.5), height: fixed(1) },
          floating: { x: 0, attachTo: "parent" },
          bg: red,
        }),
        close(),
        open("over", {
          layout: { width: fixed(4), height: fixed(1) },
          floating: { x: 0, attachTo: "parent" },
          bg: rgba(0, 0, 0, 128),
        }),
        close(),
      ];
      let dark = rgba(127, 0, 0), paper = rgba(20, 20, 20);
      expect(
        await expectCells(ops, gray, [[
          text(" ", { bg: dark }),
          text(" ", { bg: dark }),
          text("▌", { color: dark, bg: paper }),
          text(" ", { bg: paper }),
        ]]),
      ).toEqual("  ▌");
    });

    it("composites a label over its box's background at an edge", async () => {
      let ops = label(1.4);
      ops[1] = text("abcdef", {
        color: rgba(255, 255, 255, 128),
        bg: rgba(0, 0, 0, 128),
      });
      let cells = [..."abcdef"].map((char) =>
        text(char, { color: rgba(191, 128, 128), bg: rgba(127, 0, 0) })
      );
      expect(
        await expectCells(ops, gray, [[
          ...blank(1),
          ...cells,
          // The last 0.025 cell of red blends into the remaining 5/8.
          text("▍", { color: red, bg: rgba(49, 38, 38) }),
        ]]),
      ).toEqual(" abcdef▍");
    });

    it("ends a bordered box's fill on its border", async () => {
      let ops = [
        open("box", {
          layout: { width: fixed(6), height: fixed(3) },
          floating: { x: 1.4, attachTo: "parent" },
          border: { color: blue, left: 1, right: 1, top: 1, bottom: 1 },
          bg: red,
        }),
        close(),
      ];
      let row = (chars: string) => [
        ...blank(1),
        ...[...chars].map((char) => text(char, { color: blue, bg: red })),
        ...blank(1),
      ];
      expect(
        await expectCells(ops, undefined, [
          row("┌────┐"),
          [
            ...blank(1),
            text("│", { color: blue, bg: red }),
            ...on(red, "    "),
            text("│", { color: blue, bg: red }),
            ...blank(1),
          ],
          row("└────┘"),
        ]),
      ).toEqual([" ┌────┐", " │    │", " └────┘"].join("\n"));
    });
  });

  describe("position", () => {
    it("slides an element that changes parents at the same relative position", async () => {
      let W = 3, H = 4;
      let term = await createTerm({ width: W, height: H });
      let frame = (row: number, deltaTime: number) => {
        let box = [
          open("box", {
            layout: { width: fixed(3), height: fixed(1) },
            transition: {
              duration: 1,
              easing: "linear",
              properties: ["position"],
            },
          }),
          text("box"),
          close(),
        ];
        return term.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          ...[0, 1].flatMap((i) => [
            open(`row${i}`, { layout: { width: grow(), height: fixed(3) } }),
            ...(i === row ? box : []),
            close(),
          ]),
          close(),
        ], { deltaTime, mode: "line" });
      };
      let picture = (row: number, deltaTime: number) =>
        trim(print(decode(frame(row, deltaTime).output), W, H));

      expect(picture(0, 0)).toEqual("box\n\n\n");
      // the frame that moves the box starts the transition, and the next one
      // still draws its start
      expect(picture(1, 0)).toEqual("box\n\n\n");
      expect(picture(1, 1 / 3)).toEqual("box\n\n\n");
      expect(picture(1, 1 / 3)).toEqual("\nbox\n\n");
      expect(picture(1, 1 / 3)).toEqual("\n\nbox\n");
      expect(picture(1, 1 / 3)).toEqual("\n\n\nbox");
    });
  });

  describe("size", () => {
    for (
      let properties of [["width"], ["width", "position"]] as const
    ) {
      it(`keeps panels filling their row while ${properties.join(" and ")} animate`, async () => {
        let term = await createTerm({ width: 20, height: 1 });
        let frame = (shares: number[], deltaTime: number) => {
          let { info } = term.render([
            open("row", { layout: { width: fixed(20), height: fixed(1) } }),
            ...shares.flatMap((share, i) => [
              open(`panel${i}`, {
                layout: { width: fixed(20 * share / 7), height: fixed(1) },
                transition: { duration: 1, properties: [...properties] },
              }),
              close(),
            ]),
            close(),
          ], { deltaTime });
          return shares.map((_, i) => info.get(`panel${i}`)!.bounds);
        };
        frame([1, 2, 4], 0);
        for (let i = 0; i < 12; i++) {
          let [a, b, c] = frame([4, 1, 2], 0.1);
          expect([a.x, b.x, c.x, 20]).toEqual([
            0,
            a.x + a.width,
            b.x + b.width,
            c.x + c.width,
          ]);
        }
      });
    }
  });

  describe("border colors", () => {
    let red = rgba(200, 0, 0);
    let blue = rgba(0, 0, 200);
    let toBlue = [
      "38;2;200;0;0",
      "38;2;150;0;50",
      "38;2;100;0;100",
      "38;2;50;0;150",
      "38;2;0;0;200",
    ];
    let one = { left: 1, right: 1, top: 1, bottom: 1 };

    // each cell's character and foreground code, in reading order
    function inks(output: string): [string, string][] {
      let fg = "default";
      let cells: [string, string][] = [];
      for (
        let [, sgr, ch] of output.matchAll(
          /\x1b\[([\d;]*)m|([^\x1b\n])/g,
        )
      ) {
        if (ch !== undefined) cells.push([ch, fg]);
        else if (sgr === "0") fg = "default";
        else if (/^(38;.*|3[0-7]|9[0-7])$/.test(sgr)) fg = sgr;
      }
      return cells;
    }

    function sides(output: string) {
      let cells = inks(output);
      let of = (glyph: string) =>
        cells.filter(([ch]) => ch === glyph).map(([, fg]) => fg);
      let [left, right] = of("│");
      return { top: of("┌")[0], right, bottom: of("└")[0], left };
    }

    async function boxes(events: InputEvent[] = []) {
      let term = await createTerm({
        width: 3,
        height: 3,
        terminfo: TRUECOLOR_INFO,
      });
      term.update(events);
      let frame = (
        props: Partial<Omit<OpenElement, "directive" | "id">>,
        deltaTime: number,
      ) => {
        let { output, animating } = term.render([
          open("box", {
            layout: { width: fixed(3), height: fixed(3) },
            transition: {
              duration: 0.4,
              easing: "linear",
              properties: ["borderColor"],
            },
            ...props,
          }),
          close(),
        ], { deltaTime, mode: "line" });
        return { output: decode(output), animating };
      };
      // the first step starts the clock; a delta shows on the next render
      let fade = (
        from: Partial<OpenElement>,
        to: Partial<OpenElement>,
      ) => {
        frame(from, 0);
        frame(to, 0.1);
        return [0.1, 0.1, 0.1, 0.1].map((dt) => frame(to, dt));
      };
      return { frame, fade };
    }

    it("fades the shared border color", async () => {
      let { frame, fade } = await boxes();
      let start = sides(frame({ border: { ...one, color: red } }, 0).output);
      expect(start.top).toBe(toBlue[0]);
      let steps = fade(
        { border: { ...one, color: red } },
        { border: { ...one, color: blue } },
      );
      for (let side of ["top", "right", "bottom", "left"] as const) {
        expect(steps.map(({ output }) => sides(output)[side])).toEqual(
          toBlue.slice(1),
        );
      }
      expect(steps.map(({ animating }) => animating)).toEqual([
        true,
        true,
        true,
        false,
      ]);
    });

    it("fades each side between its own colors", async () => {
      let { fade } = await boxes();
      let green = rgba(0, 200, 0);
      let steps = fade(
        {
          border: {
            top: { width: 1, color: red },
            right: { width: 1, color: blue },
            bottom: { width: 1, color: green },
            left: { width: 1, color: red },
          },
        },
        {
          border: {
            top: { width: 1, color: blue },
            right: { width: 1, color: red },
            bottom: { width: 1, color: green },
            left: { width: 1, color: green },
          },
        },
      );
      expect(sides(steps[0].output)).toEqual({
        top: "38;2;150;0;50",
        right: "38;2;50;0;150",
        bottom: "38;2;0;200;0",
        left: "38;2;150;50;0",
      });
      expect(sides(steps[3].output)).toEqual({
        top: "38;2;0;0;200",
        right: "38;2;200;0;0",
        bottom: "38;2;0;200;0",
        left: "38;2;0;200;0",
      });
    });

    it("restarts from the visible color when the target changes", async () => {
      let { frame } = await boxes();
      let border = (color: number) => ({ border: { ...one, color } });
      frame(border(red), 0);
      frame(border(blue), 0.2);
      frame(border(blue), 0);
      expect(sides(frame(border(red), 0.2).output).top).toBe("38;2;100;0;100");
      expect(sides(frame(border(red), 0.2).output).top).toBe("38;2;150;0;50");
      expect(sides(frame(border(red), 0).output).top).toBe("38;2;200;0;0");
    });

    it("fades the lines of thin sides", async () => {
      let { fade } = await boxes();
      let border = (top: number, bottom: number) => ({
        border: {
          top: { width: "thin" as const, color: top },
          bottom: { width: "thin" as const, color: bottom },
        },
      });
      let steps = fade(border(red, blue), border(blue, red));
      let rows = steps.map(({ output }) => inks(output).map(([, fg]) => fg));
      expect(rows.map((fgs) => fgs[0])).toEqual(toBlue.slice(1));
      expect(rows.map((fgs) => fgs.at(-1))).toEqual(
        toBlue.slice(0, 4).toReversed(),
      );
    });

    it("fades a currentcolor border when the element's color changes", async () => {
      let { fade } = await boxes();
      let steps = fade({ color: red, border: one }, {
        color: blue,
        border: one,
      });
      expect(steps.map(({ output }) => sides(output).left)).toEqual(
        toBlue.slice(1),
      );
    });

    it("fades a border that appears from currentcolor", async () => {
      let { fade } = await boxes();
      let steps = fade({ color: red }, {
        color: red,
        border: { ...one, color: blue },
      });
      expect(steps.map(({ output }) => sides(output).top)).toEqual(
        toBlue.slice(1),
      );
    });

    it("fades between reported palette and default foreground colors", async () => {
      let { frame, fade } = await boxes([
        {
          type: "capability",
          key: "palette-color",
          value: { index: 1, color: { r: 200, g: 0, b: 0 } },
        },
        {
          type: "capability",
          key: "foreground-color",
          value: { r: 0, g: 0, b: 200 },
        },
        {
          type: "capability",
          key: "background-color",
          value: { r: 9, g: 9, b: 9 },
        },
      ]);
      let ansi = { border: { ...one, color: "-ansi-red" } };
      expect(sides(frame(ansi, 0).output).top).toBe("31");
      let steps = fade(ansi, { border: one });
      expect(steps.map(({ output }) => sides(output).top)).toEqual([
        ...toBlue.slice(1, 4),
        "default",
      ]);
    });

    it("fades a border's alpha", async () => {
      let { fade } = await boxes();
      let border = (color: number | string) => ({
        bg: rgba(0, 0, 0),
        border: { ...one, color },
      });
      let steps = fade(border(red), border("transparent"));
      expect(steps.slice(0, 3).map(({ output }) => sides(output).top)).toEqual([
        "38;2;150;0;0",
        "38;2;100;0;0",
        "38;2;50;0;0",
      ]);
      expect(inks(steps[3].output).map(([ch]) => ch).join("")).toBe(
        "         ",
      );
    });

    it("fades thin lines in from transparent", async () => {
      let { frame } = await boxes();
      let props = (color: number | string) => ({
        bg: rgba(0, 0, 0),
        border: {
          top: { width: "thin" as const, color },
          bottom: { width: "thin" as const, color },
        },
      });
      frame(props("transparent"), 0);
      let start = frame(props(red), 0.1).output;
      expect(start).not.toContain("\x1b[4m"); // underline
      expect(start).not.toContain("\x1b[53m"); // overline
      let steps = [0.1, 0.1, 0.1, 0.1].map((dt) =>
        inks(frame(props(red), dt).output).map(([, fg]) => fg)
      );
      let toRed = [
        "38;2;50;0;0",
        "38;2;100;0;0",
        "38;2;150;0;0",
        "38;2;200;0;0",
      ];
      expect(steps.map((fgs) => fgs[0])).toEqual(toRed);
      expect(steps.map((fgs) => fgs.at(-1))).toEqual(toRed);
    });

    it("fades thin left and right sides", async () => {
      let { fade } = await boxes();
      let border = (left: number, right: number) => ({
        border: {
          left: { width: "thin" as const, color: left },
          right: { width: "thin" as const, color: right },
        },
      });
      let rows = fade(border(red, blue), border(blue, red)).map(({ output }) =>
        inks(output)
      );
      expect(rows.map((cells) => cells[0])).toEqual(
        toBlue.slice(1).map((fg) => ["▏", fg]),
      );
      expect(rows.map((cells) => cells[2])).toEqual(
        toBlue.slice(0, 4).toReversed().map((fg) => ["▕", fg]),
      );
    });

    it("leaves border colors alone when borderColor is not listed", async () => {
      let { frame } = await boxes();
      let transition = { duration: 0.4, properties: ["bg"] as const };
      let border = (color: number) => ({
        border: { ...one, color },
        transition: { ...transition, properties: [...transition.properties] },
      });
      frame(border(red), 0);
      let next = frame(border(blue), 0.1);
      expect(sides(next.output).top).toBe("38;2;0;0;200");
      expect(next.animating).toBe(false);
    });
  });

  describe("line mode", () => {
    it("runs color transitions in line mode", async () => {
      let term = await createTerm({ width: 20, height: 5 });
      let frame = (bg: number): Op[] => [
        open("box", {
          layout: { width: fixed(10), height: fixed(2) },
          bg,
          transition: { duration: 0.2, properties: ["bg"] },
        }),
        close(),
      ];

      term.render(frame(rgba(255, 0, 0)), { deltaTime: 0, mode: "line" });
      term.render(frame(rgba(0, 255, 0)), { deltaTime: 0, mode: "line" });
      let r = term.render(frame(rgba(0, 255, 0)), {
        deltaTime: 0.1,
        mode: "line",
      });
      expect(r.animating).toBe(true);
      expect(r.output).toBeInstanceOf(Uint8Array);
    });
  });
});
