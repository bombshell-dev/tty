import { describe, expect, it } from "./suite.ts";
import { createTerm } from "../term.ts";
import {
  close,
  fixed,
  grow,
  type Op,
  open,
  type OpenElement,
  rgba,
  text,
} from "../ops.ts";
import { print } from "./print.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

const white = rgba(255, 255, 255);
const border = { color: white, left: 1, right: 1, top: 1, bottom: 1 };
const pad = { left: 1, right: 1, top: 1, bottom: 1 };

describe("clip", () => {
  // rulesr marks the bottom of an invisible 14×4 clip(outer);
  //   ┌────┐
  //   │    │
  //   └────┘
  //   ┌────────┐
  //   ──────────────
  //   │clipped │
  //   └────────┘
  it("restores outer vertical bound for a sibling after a nested clip", async () => {
    let term = await createTerm({ width: 14, height: 8 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(14), height: fixed(4), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
      }),
      open("inner", {
        layout: { width: fixed(6), height: fixed(3), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
        border,
      }),
      close(),
      open("sibling", {
        layout: {
          width: fixed(10),
          height: fixed(3),
          direction: "ttb",
          padding: pad,
        },
        border,
      }),
      text("clipped"),
      close(),
      close(),
      open("ruler", {
        layout: { width: fixed(14), height: fixed(1), direction: "ttb" },
      }),
      text("──────────────"),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 14, 8)).trim()).toEqual(`
┌────┐
│    │
└────┘
┌────────┐
──────────────
`.trim());
  });

  // ruler marks the right boundary of an invisible 8×3 ltr clip
  //   ┌─┐┌────│───┐
  //   │ ││clip│ed │
  //   └─┘└────│───┘
  it("restores outer horizontal bound for a sibling after a nested clip", async () => {
    let term = await createTerm({ width: 14, height: 6 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      }),
      open("outer", {
        layout: { width: fixed(8), height: fixed(3), direction: "ltr" },
        clip: { vertical: true, horizontal: true },
      }),
      open("inner", {
        layout: { width: fixed(3), height: fixed(3), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
        border,
      }),
      close(),
      open("sibling", {
        layout: {
          width: fixed(10),
          height: fixed(3),
          direction: "ttb",
        },
        border,
      }),
      text("clipped"),
      close(),
      close(),
      open("ruler", {
        layout: { width: fixed(1), height: fixed(3), direction: "ttb" },
      }),
      text("│\n│\n│"),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 14, 6)).trim()).toEqual(`
┌─┐┌────│
│ ││clip│
└─┘└────│
`.trim());
  });

  // Nesting clips past the renderer's tracking limit must not break push/pop
  // symmetry: the over-deep levels coalesce into the deepest tracked clip, and
  // closing them leaves the outer clip intact for a later sibling. With a
  // border on the outermost nested clip, the over-deep frame must render
  // identically to the depth-2 case above — the ruler marks the 8-wide outer
  // bound and the sibling is cut there.
  //   ┌─┐┌────│
  //   │ ││clip│
  //   └─┘└────│
  it("preserves the outer clip for a sibling after over-deep nesting", async () => {
    let term = await createTerm({ width: 14, height: 6 });

    let nest: ReturnType<typeof open>[] = [];
    for (let d = 0; d < 20; d++) {
      nest.push(open(`deep${d}`, {
        layout: { width: fixed(3), height: fixed(3), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
        ...(d === 0 ? { border } : {}),
      }));
    }
    let unnest = nest.map(() => close());

    let frame = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      }),
      open("outer", {
        layout: { width: fixed(8), height: fixed(3), direction: "ltr" },
        clip: { vertical: true, horizontal: true },
      }),
      ...nest,
      ...unnest,
      open("sibling", {
        layout: {
          width: fixed(10),
          height: fixed(3),
          direction: "ttb",
        },
        border,
      }),
      text("clipped"),
      close(),
      close(),
      open("ruler", {
        layout: { width: fixed(1), height: fixed(3), direction: "ttb" },
      }),
      text("│\n│\n│"),
      close(),
      close(),
    ];

    let clean = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      text("unclipped text"),
      close(),
    ];
    let ansi = "";
    for (let clipped of [true, false, true, false]) {
      let result = term.render(clipped ? frame : clean);
      ansi += decode(result.output);
      expect(trim(print(ansi, 14, 6)).trim()).toEqual(
        clipped
          ? `
┌─┐┌────│
│ ││clip│
└─┘└────│
`.trim()
          : "unclipped text",
      );
      expect(result.errors.map((e) => e.type)).toEqual(
        clipped ? ["CLIP_DEPTH_EXCEEDED"] : [],
      );
    }
  });

  // The menu closes inside an invisible 14×1 clip(outer); the tip hangs below it.
  //   menu
  //   after tip
  it("does not clip a floating element to a closed clip", async () => {
    let term = await createTerm({ width: 14, height: 2 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(14), height: fixed(1) },
        clip: { vertical: true, horizontal: true },
      }),
      open("menu", {
        layout: { width: fixed(4), height: fixed(1) },
        clip: { vertical: true, horizontal: true },
        floating: { attachTo: "root" },
      }),
      text("menu"),
      close(),
      close(),
      open("after", { layout: { width: fixed(14), height: fixed(1) } }),
      text("after"),
      open("tip", {
        floating: { attachTo: "parent", clipTo: "attached-parent", x: 6 },
      }),
      text("tip"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 14, 2))).toEqual("menu\nafter tip");
  });

  // outer shows rows 0-2; inner and menu are both taller.
  it("bounds a floating element by every clip around its parent", async () => {
    let term = await createTerm({ width: 20, height: 10 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(10), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      open("inner", {
        layout: { width: fixed(10), height: fixed(6) },
        clip: { vertical: true, horizontal: true },
      }),
      ...menu("attached-parent"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 20, 10)).trim()).toEqual(`
row 0
row 1
row 2
`.trim());
  });

  it("draws nothing of a floating element whose clip is hidden by an outer clip", async () => {
    let term = await createTerm({ width: 20, height: 10 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(10), height: fixed(3), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
      }),
      open("spacer", { layout: { width: fixed(10), height: fixed(4) } }),
      close(),
      open("inner", {
        layout: { width: fixed(10), height: fixed(6) },
        clip: { vertical: true, horizontal: true },
      }),
      ...menu("attached-parent"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 20, 10)).trim()).toEqual("");
  });

  it("draws nothing of a floating element whose clip is off screen", async () => {
    let term = await createTerm({ width: 20, height: 10 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("panel", {
        layout: { width: fixed(10), height: fixed(3) },
        floating: { attachTo: "root", y: -5 },
        clip: { vertical: true, horizontal: true },
      }),
      ...menu("attached-parent"),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 20, 10)).trim()).toEqual("");
  });

  it("leaves a floating element with no clip target unclipped", async () => {
    let term = await createTerm({ width: 20, height: 10 });

    let out = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(10), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      open("inner", {
        layout: { width: fixed(10), height: fixed(6) },
        clip: { vertical: true, horizontal: true },
      }),
      ...menu("none"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 20, 10)).trim()).toEqual(`
row 0
row 1
row 2
row 3
row 4
row 5
row 6
row 7
`.trim());
  });

  // The clip sits above the screen; rows 5-7 of its text reach back into view.
  it("draws nothing of a clip element's overflow when the clip is off screen", async () => {
    let term = await createTerm({ width: 12, height: 6 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("wrap", {
        layout: { width: fixed(8), height: fixed(3) },
        floating: { attachTo: "root", y: -5 },
      }),
      open("clip", {
        layout: { width: fixed(8), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      text("0\n1\n2\n3\n4\n5\n6\n7"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 12, 6)).trim()).toEqual("");
  });

  // The off-screen inner clip must close without ending outer, which shows
  // columns 0-3 of the sibling.
  it("restores the outer clip after an off-screen nested clip", async () => {
    let term = await createTerm({ width: 12, height: 3 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("wrap", {
        layout: { width: fixed(4), height: fixed(6), direction: "ttb" },
        floating: { attachTo: "root", y: -4 },
        clip: { vertical: true, horizontal: true },
      }),
      open("inner", {
        layout: { width: fixed(4), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      text("0\n1\n2\n3\n4\n5\n6"),
      close(),
      open("sibling", { layout: { width: fixed(8), height: fixed(3) } }),
      text("a\nabcdefgh\nijklmnop"),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 12, 3)).trim()).toEqual("abcd\nijkl");
  });

  it("clips only rows when vertical", async () => {
    let term = await createTerm({ width: 8, height: 4 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("clip", {
        layout: { width: fixed(3), height: fixed(2) },
        clip: { vertical: true },
      }),
      ...letters(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 8, 4)).trim()).toEqual(`
aaaaaa
bbbbbb
`.trim());
  });

  it("clips only columns when horizontal", async () => {
    let term = await createTerm({ width: 8, height: 4 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("clip", {
        layout: { width: fixed(3), height: fixed(2) },
        clip: { horizontal: true },
      }),
      ...letters(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 8, 4)).trim()).toEqual(`
aaa
bbb
ccc
ddd
`.trim());
  });

  it("bounds each axis by only the clips that select it", async () => {
    let term = await createTerm({ width: 8, height: 4 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("rows", {
        layout: { width: fixed(3), height: fixed(2) },
        clip: { vertical: true },
      }),
      open("columns", {
        layout: { width: fixed(4), height: fixed(1) },
        clip: { horizontal: true },
      }),
      ...letters(),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 8, 4)).trim()).toEqual(`
aaaa
bbbb
`.trim());
  });

  it("lays out a clipped float before painting it behind its parent", async () => {
    let term = await createTerm({ width: 26, height: 3 });
    // One paint command per letter, including letters beyond the clip.
    let letters = "abcdefghijklmnopqrstuv";
    let ansi = "";
    for (let [x, width] of [[2, 21], [4, 3]]) {
      let { output, info } = term.render([
        open("parent", {
          layout: { width: fixed(width), height: fixed(1) },
          floating: {
            attachTo: "root",
            x,
            y: 1,
            pointerCaptureMode: "passthrough",
          },
          clip: { horizontal: true, vertical: true },
        }),
        text("P"),
        open("behind", {
          layout: { width: fixed(letters.length), height: fixed(1) },
          floating: {
            attachTo: "parent",
            clipTo: "attached-parent",
            zIndex: -1,
          },
        }),
        ...[...letters].map((c) => text(c)),
        close(),
        close(),
      ]);
      ansi += decode(output);
      expect(trim(print(ansi, 26, 3))).toEqual(
        "\n" + " ".repeat(x) + "P" + letters.slice(1, width) + "\n",
      );
      expect(info.at(x, 1)).toEqual(["parent", "behind"]);
      expect(info.at(x + width, 1)).toEqual([]);
    }
  });

  it("bounds a floating element on only the selected axes of its clips", async () => {
    let term = await createTerm({ width: 8, height: 4 });

    let out = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("columns", {
        layout: { width: fixed(4), height: fixed(1) },
        clip: { horizontal: true },
      }),
      open("rows", {
        layout: { width: fixed(3), height: fixed(2) },
        clip: { vertical: true },
      }),
      ...letters({ attachTo: "parent", clipTo: "attached-parent" }),
      close(),
      close(),
      close(),
    ]).output;

    expect(trim(print(decode(out), 8, 4)).trim()).toEqual(`
aaaa
bbbb
`.trim());
  });
});

function menu(clipTo: "none" | "attached-parent"): Op[] {
  let ops: Op[] = [
    open("menu", {
      layout: { width: fixed(10), height: fixed(8), direction: "ttb" },
      floating: { attachTo: "parent", clipTo },
    }),
  ];
  for (let i = 0; i < 8; i++) {
    ops.push(
      open(`row${i}`, { layout: { width: fixed(10), height: fixed(1) } }),
      text(`row ${i}`),
      close(),
    );
  }
  return [...ops, close()];
}

function letters(floating?: OpenElement["floating"]): Op[] {
  return [
    open("letters", {
      layout: { width: fixed(6), height: fixed(4) },
      floating,
    }),
    text("aaaaaa\nbbbbbb\ncccccc\ndddddd"),
    close(),
  ];
}
