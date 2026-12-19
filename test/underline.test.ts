import { close, open, pack, rgba, text } from "../ops.ts";
import { createTerm } from "../term.ts";
import type { TerminalInfo } from "../terminfo.ts";
import { TRUECOLOR_INFO } from "./caps.ts";
import { describe, expect, it } from "./suite.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);

/** Truecolor evidence with the styledUnderline gate set as given. */
function info(styledUnderline: boolean): TerminalInfo {
  return Object.freeze({
    ...TRUECOLOR_INFO,
    capabilities: Object.freeze({
      ...TRUECOLOR_INFO.capabilities,
      styledUnderline,
    }),
  });
}

/** The SGR bytes emitted before the first glyph of a line-mode frame. */
async function sgr(
  props: Parameters<typeof text>[1],
  styled = true,
): Promise<string> {
  let term = await createTerm({ width: 4, height: 1, terminfo: info(styled) });
  let ansi = decode(term.render([text("X", props)], { mode: "line" }).output);
  return ansi.slice(0, ansi.indexOf("X"));
}

describe("underline style and color", () => {
  describe("style", () => {
    it("emits each style with its kitty subparameter", async () => {
      expect(await sgr({ underline: "solid" })).toBe("\x1b[0m\x1b[4m");
      expect(await sgr({ underline: "double" })).toBe("\x1b[0m\x1b[4:2m");
      expect(await sgr({ underline: "wavy" })).toBe("\x1b[0m\x1b[4:3m");
      expect(await sgr({ underline: "dotted" })).toBe("\x1b[0m\x1b[4:4m");
      expect(await sgr({ underline: "dashed" })).toBe("\x1b[0m\x1b[4:5m");
    });

    it("draws no underline when the style is absent", async () => {
      expect(await sgr({})).toBe("\x1b[0m");
      expect(await sgr({ underlineColor: "red" })).toBe("\x1b[0m");
    });

    it("draws solid for the underline attribute flag alone", async () => {
      expect(await sgr({ attrs: 0x08 })).toBe("\x1b[0m\x1b[4m");
    });

    it("underlines linked text", async () => {
      expect(
        await sgr({ underline: "wavy", href: "https://example.com" }),
      ).toBe("\x1b]8;;https://example.com\x1b\\\x1b[0m\x1b[4:3m");
    });

    it("lets the style decide when the attribute flag is also set", async () => {
      expect(await sgr({ attrs: 0x08, underline: "wavy" })).toBe(
        "\x1b[0m\x1b[4:3m",
      );
    });

    it("falls back to a plain underline without styledUnderline", async () => {
      for (
        let underline of [
          "solid",
          "double",
          "wavy",
          "dotted",
          "dashed",
        ] as const
      ) {
        expect(await sgr({ underline, underlineColor: "red" }, false)).toBe(
          "\x1b[0m\x1b[4m",
        );
      }
    });

    it("underlines every glyph cell of the text, including spaces", async () => {
      let term = await createTerm({
        width: 8,
        height: 1,
        terminfo: info(true),
      });
      let ansi = decode(
        term.render([
          open("row", { layout: { direction: "ltr" } }),
          text("a b", { underline: "wavy" }),
          text("c"),
          close(),
        ], { mode: "line" }).output,
      );
      expect(ansi).toBe("\x1b[0m\x1b[4:3ma b\x1b[0mc    ");
    });

    it("changes style between adjacent texts that differ only in underline", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: info(true),
      });
      let ansi = decode(
        term.render([
          open("row", { layout: { direction: "ltr" } }),
          text("a", { underline: "wavy" }),
          text("b", { underline: "dashed" }),
          close(),
        ], { mode: "line" }).output,
      );
      expect(ansi).toBe("\x1b[0m\x1b[4:3ma\x1b[0m\x1b[4:5mb\x1b[0m  ");
    });

    it("underlines an emoji-presentation glyph", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: info(true),
      });
      let ansi = decode(
        term.render([text("\u263a\ufe0f", { underline: "wavy" })], {
          mode: "line",
        }).output,
      );
      expect(ansi.startsWith("\x1b[0m\x1b[4:3m\u263a")).toBe(true);
    });

    it("rejects a style outside the vocabulary", () => {
      // deno-lint-ignore no-explicit-any
      let ops = [text("X", { underline: "squiggly" as any })];
      expect(() => pack(ops, new ArrayBuffer(256), 0)).toThrow(TypeError);
    });
  });

  describe("color", () => {
    it("draws no underline in a color with alpha 0", async () => {
      expect(await sgr({ underline: "wavy", underlineColor: "transparent" }))
        .toBe("\x1b[0m");
      expect(
        await sgr({ underline: "solid", underlineColor: "rgb(255 0 0 / 0)" }),
      ).toBe("\x1b[0m");
      expect(
        await sgr({ underline: "dashed", underlineColor: rgba(255, 0, 0, 0) }),
      )
        .toBe("\x1b[0m");
      expect(await sgr({ attrs: 0x09, underlineColor: "transparent" })).toBe(
        "\x1b[0m\x1b[1m",
      );
    });

    it("draws a translucent underline color opaque", async () => {
      expect(
        await sgr({ underline: "solid", underlineColor: "rgb(255 0 0 / 0.5)" }),
      ).toBe(await sgr({ underline: "solid", underlineColor: "red" }));
    });

    it("emits an sRGB underline color as SGR 58", async () => {
      expect(await sgr({ underline: "wavy", underlineColor: "#ff8000" }))
        .toBe("\x1b[0m\x1b[4:3m\x1b[58:2::255:128:0m");
    });

    it("emits a palette underline color as its index", async () => {
      expect(await sgr({ underline: "solid", underlineColor: "-ansi-red" }))
        .toBe("\x1b[0m\x1b[4m\x1b[58:5:1m");
    });

    it("leaves an omitted or currentcolor underline to the terminal", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: info(true),
      });
      for (let underlineColor of [undefined, "currentcolor"]) {
        let ansi = decode(
          term.render([text("X", {
            color: "red",
            underline: "solid",
            underlineColor,
          })], { mode: "line" }).output,
        );
        expect(ansi).not.toContain("\x1b[58");
      }
    });

    it("resolves default keywords against the probed theme", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: info(true),
      });
      let frame = (underlineColor: string) =>
        decode(
          term.render([text("X", { underline: "solid", underlineColor })], {
            mode: "line",
          }).output,
        );
      expect(frame("CanvasText")).not.toContain("\x1b[58");
      expect(frame("Canvas")).not.toContain("\x1b[58");

      term.update([
        {
          type: "capability",
          key: "foreground-color",
          value: { r: 10, g: 20, b: 30 },
        },
        {
          type: "capability",
          key: "background-color",
          value: { r: 40, g: 50, b: 60 },
        },
      ]);
      expect(frame("CanvasText")).toContain("\x1b[58:2::10:20:30m");
      expect(frame("Canvas")).toContain("\x1b[58:2::40:50:60m");
    });

    it("re-emits a cell whose only change is its underline", async () => {
      let term = await createTerm({
        width: 4,
        height: 1,
        terminfo: info(true),
      });
      let frame = (props: Parameters<typeof text>[1]) =>
        decode(term.render([text("X", props)]).output);
      frame({ underline: "solid", underlineColor: "red" });
      expect(frame({ underline: "solid", underlineColor: "red" })).toBe("");
      expect(frame({ underline: "solid", underlineColor: "blue" })).toContain(
        "\x1b[58:2::0:0:255m",
      );
      expect(frame({ underline: "wavy", underlineColor: "blue" })).toContain(
        "\x1b[4:3m",
      );
    });
  });
});
