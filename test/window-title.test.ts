// deno-lint-ignore-file no-control-regex
import { beforeEach, describe, expect, it } from "./suite.ts";
import { createTerm, type RenderOptions, type Term } from "../term.ts";
import { close, fixed, grow, type Op, open, text } from "../ops.ts";
import { print } from "./print.ts";

const PUSH = "\x1b[22;2t";
const POP = "\x1b[23;2t";
const osc2 = (title: string) => `\x1b]2;${title}\x1b\\`;

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

function titles(bytes: Uint8Array): string[] {
  return decode(bytes).match(/\x1b\[2[23];2t|\x1b\]2;[^\x1b]*\x1b\\/g) ?? [];
}

function layout(content = "hello"): Op[] {
  return [
    open("root", { layout: { width: grow(), height: grow() } }),
    open("box", { layout: { width: fixed(10), height: fixed(1) } }),
    text(content),
    close(),
    close(),
  ];
}

describe("window title", () => {
  let term: Term;

  beforeEach(async () => {
    term = await createTerm({ width: 20, height: 2 });
  });

  describe("output", () => {
    it("emits nothing while no render carries a title", () => {
      expect(titles(term.render(layout()).output)).toEqual([]);
      expect(titles(term.render(layout(), { title: "" }).output)).toEqual([]);
    });

    it("pushes and sets after the frame bytes when a title first appears", async () => {
      let plain = await createTerm({ width: 20, height: 2 });
      let frame = decode(plain.render(layout()).output);
      let output = decode(term.render(layout(), { title: "app" }).output);

      expect(output).toBe(frame + PUSH + osc2("app"));
      expect(trim(print(frame, 20, 2))).toBe("hello\n");
    });

    it("sets without pushing when the title changes", () => {
      term.render(layout(), { title: "one" });
      expect(titles(term.render(layout(), { title: "two" }).output)).toEqual([
        osc2("two"),
      ]);
    });

    it("emits nothing while the title stays the same", () => {
      term.render(layout(), { title: "app" });
      expect(titles(term.render(layout(), { title: "app" }).output)).toEqual(
        [],
      );
    });

    it("pops when the title is absent", () => {
      term.render(layout(), { title: "app" });
      expect(titles(term.render(layout()).output)).toEqual([POP]);
    });

    it("pops when the title is empty", () => {
      term.render(layout(), { title: "app" });
      expect(titles(term.render(layout(), { title: "" }).output)).toEqual([
        POP,
      ]);
    });

    it("pushes again after a pop, so the stack returns to its depth", () => {
      let frames: RenderOptions[] = [
        { title: "a" },
        { title: "b" },
        {},
        { title: "c" },
        { title: "" },
      ];
      let sequences = frames.flatMap((options) =>
        titles(term.render(layout(), options).output)
      );

      expect(sequences).toEqual([
        PUSH,
        osc2("a"),
        osc2("b"),
        POP,
        PUSH,
        osc2("c"),
        POP,
      ]);
    });

    it("emits only the title sequence on a frame without cell changes", () => {
      term.render(layout());
      expect(decode(term.render(layout(), { title: "app" }).output)).toBe(
        PUSH + osc2("app"),
      );
    });

    it("emits after the synchronized-output wrap", () => {
      term.update([{ type: "capability", key: "sync-output", value: true }]);
      let output = decode(term.render(layout(), { title: "app" }).output);

      expect(output.startsWith("\x1b[?2026h")).toBe(true);
      expect(output.endsWith("\x1b[?2026l" + PUSH + osc2("app"))).toBe(true);
    });

    it("emits after the pointer shape sequence", () => {
      term.update([{ type: "capability", key: "pointer-shape", value: true }]);
      let ops: Op[] = [
        open("root", {
          layout: { width: grow(), height: grow() },
          cursor: "pointer",
        }),
        close(),
      ];
      let output = decode(
        term.render(ops, {
          title: "app",
          pointer: { x: 1, y: 1, down: false },
        }).output,
      );

      expect(output.endsWith("\x1b]22;pointer\x1b\\" + PUSH + osc2("app")))
        .toBe(true);
    });

    it("emits identically in line mode", () => {
      expect(
        titles(term.render(layout(), { mode: "line", title: "app" }).output),
      )
        .toEqual([PUSH, osc2("app")]);
      expect(titles(term.render(layout(), { mode: "line" }).output)).toEqual([
        POP,
      ]);
    });
  });

  describe("cleaned title", () => {
    it("removes C0, DEL, and C1 controls", () => {
      let output = term.render(layout(), {
        title: "a\x1b]2;b\x07c\x7fd\x9be\u0085f",
      }).output;

      expect(titles(output)).toEqual([PUSH, osc2("a]2;bcdef")]);
    });

    it("compares the cleaned title", () => {
      term.render(layout(), { title: "app" });
      expect(titles(term.render(layout(), { title: "a\x00pp" }).output))
        .toEqual([]);
    });

    it("treats a title of only controls as no title", () => {
      expect(titles(term.render(layout(), { title: "\x1b\x07" }).output))
        .toEqual([]);
      term.render(layout(), { title: "app" });
      expect(titles(term.render(layout(), { title: "\n\t" }).output)).toEqual([
        POP,
      ]);
    });

    it("keeps non-control Unicode", () => {
      expect(titles(term.render(layout(), { title: "héllo 🌍" }).output))
        .toEqual([PUSH, osc2("héllo 🌍")]);
    });
  });

  describe("updates", () => {
    it("keeps the recorded title across resize", () => {
      term.render(layout(), { title: "app" });
      term.update([{ type: "resize", width: 30, height: 3 }]);
      expect(titles(term.render(layout(), { title: "app" }).output)).toEqual(
        [],
      );
    });

    it("keeps the recorded title across capability changes", () => {
      term.render(layout(), { title: "app" });
      term.update([{ type: "capability", key: "sync-output", value: true }]);
      expect(titles(term.render(layout(), { title: "app" }).output)).toEqual(
        [],
      );
    });
  });
});
