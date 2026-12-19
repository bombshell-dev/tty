import { describe, expect, it } from "./suite.ts";
import {
  close,
  createTerm,
  fixed,
  grow,
  type Op,
  open,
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
