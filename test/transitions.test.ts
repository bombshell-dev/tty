import { describe, expect, it } from "./suite.ts";
import {
  close,
  createTerm,
  fixed,
  grow,
  type Op,
  open,
  rgba,
  text,
} from "../mod.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { print } from "./print.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const trim = (value: string) =>
  value.split("\n").map((line) => line.trimEnd()).join("\n");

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
