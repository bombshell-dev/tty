import { beforeEach, describe, expect, it } from "./suite.ts";
import { createTerm, type RenderOptions, type Term } from "../term.ts";
import {
  close,
  fixed,
  grow,
  type Op,
  open,
  type OpenElement,
  text,
} from "../ops.ts";
import type { CapabilityEvent } from "../input.ts";
import { print } from "./print.ts";

const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

const POINTER_SHAPE: CapabilityEvent = {
  type: "capability",
  key: "pointer-shape",
  value: true,
};

function over(x: number, y: number, down = false): RenderOptions {
  return { pointer: { x, y, down } };
}

// ┌─root (grow, ltr)─────────────────────┐
// │┌─left (grow)───────┐┌─right (grow)──┐│
// ││┌─inner (10x4)┐    ││R              ││
// │││I            │    ││               ││
// ││└─────────────┘    ││               ││
// ││L                  ││               ││
// │└───────────────────┘└───────────────┘│
// └──────────────────────────────────────┘
function layout(overlays: Op[] = []): Op[] {
  return [
    open("root", {
      layout: { width: grow(), height: grow(), direction: "ltr" },
    }),
    open("left", {
      layout: { width: grow(), height: grow(), direction: "ttb" },
      cursor: "pointer",
    }),
    open("inner", {
      layout: { width: fixed(10), height: fixed(4) },
      cursor: "text",
    }),
    text("I"),
    close(),
    text("L"),
    close(),
    open("right", { layout: { width: grow(), height: grow() } }),
    text("R"),
    close(),
    ...overlays,
    close(),
  ];
}

function overlay(
  id: string,
  floating: NonNullable<OpenElement["floating"]>,
  children: Op[] = [],
): Op[] {
  return [
    open(id, {
      layout: { width: fixed(6), height: fixed(3) },
      floating: { x: 1, y: 1, attachTo: "root", ...floating },
    }),
    ...children,
    close(),
  ];
}

describe("RenderInfo.at", () => {
  let term: Term;

  beforeEach(async () => {
    term = await createTerm({ width: 40, height: 10 });
  });

  it("returns the ids at a cell, innermost first", () => {
    let { info } = term.render(layout());
    expect(info.at(2, 1)).toEqual(["inner", "left", "root"]);
    expect(info.at(2, 6)).toEqual(["left", "root"]);
    expect(info.at(25, 5)).toEqual(["right", "root"]);
  });

  it("assigns a shared edge to the element that covers it", () => {
    let { info } = term.render(layout());
    expect(info.at(19, 5)).toEqual(["left", "root"]);
    expect(info.at(20, 5)).toEqual(["right", "root"]);
  });

  it("returns [] for a cell no element covers", () => {
    let { info } = term.render([
      open("small", {
        layout: { width: fixed(10), height: fixed(3) },
      }),
      close(),
    ]);
    expect(info.at(2, 1)).toEqual(["small"]);
    expect(info.at(20, 5)).toEqual([]);
    expect(info.at(2, 3)).toEqual([]);
  });

  it("returns [] outside the viewport", () => {
    let { info } = term.render(layout());
    expect(info.at(-1, 0)).toEqual([]);
    expect(info.at(0, -1)).toEqual([]);
    expect(info.at(40, 0)).toEqual([]);
    expect(info.at(0, 10)).toEqual([]);
    expect(info.at(100, 100)).toEqual([]);
    expect(info.at(-0.6, 0)).toEqual([]);
    expect(info.at(2 ** 32 + 1, 0)).toEqual([]);
    expect(info.at(NaN, 0)).toEqual([]);
    expect(info.at(0, Infinity)).toEqual([]);
  });

  it("finds elements after many frames of ids that never repeat", () => {
    let rows = (frame: number) => [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      ...Array.from({ length: 20 }, (_, i) => [
        open(`frame-${frame}-row-${i}`, {
          layout: { width: grow(), height: fixed(1) },
        }),
        close(),
      ]).flat(),
      close(),
    ];
    // Far more distinct ids than the element capacity of a 40x10 grid.
    for (let frame = 0; frame < 500; frame++) {
      let { info } = term.render(rows(frame));
      expect(info.at(0, 0)).toEqual([`frame-${frame}-row-0`, "root"]);
    }
  });

  it("returns [] after the next render", () => {
    let first = term.render(layout());
    term.render(layout());
    expect(first.info.at(2, 1)).toEqual([]);
  });

  it("reports ids inside replayed subtrees", () => {
    let previous = term.render(layout());
    let replayed = term.render([previous.info.get("root")!.replay]);
    expect(replayed.info.at(2, 1)).toEqual(["inner", "left", "root"]);
    expect(replayed.info.at(25, 5)).toEqual(["right", "root"]);

    let partial = term.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      }),
      replayed.info.get("left")!.replay,
      replayed.info.get("right")!.replay,
      close(),
    ]);
    expect(partial.info.at(2, 1)).toEqual(["inner", "left", "root"]);
  });

  it("excludes the part of an element outside its clip", () => {
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("scroller", {
        layout: { width: fixed(10), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      open("tall", { layout: { width: fixed(10), height: fixed(8) } }),
      close(),
      close(),
      close(),
    ]);
    expect(info.at(1, 1)).toEqual(["tall", "scroller", "root"]);
    expect(info.at(1, 5)).toEqual(["root"]);
  });

  it("covers the drawn cells of elements after a clipped floating element", async () => {
    let local = await createTerm({ width: 20, height: 5 });
    let row = (id: string): Op[] => [
      open(id, { layout: { width: fixed(10), height: fixed(1) } }),
      text(id),
      close(),
    ];
    let { info, output } = local.render([
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("outer", {
        layout: { width: fixed(10), height: fixed(3), direction: "ttb" },
        clip: { vertical: true, horizontal: true },
      }),
      open("menu", {
        layout: { width: fixed(10), height: fixed(2) },
        clip: { vertical: true, horizontal: true },
        floating: { attachTo: "root", x: 12, y: 0 },
      }),
      ...row("item"),
      close(),
      ...["s0", "s1", "s2", "s3", "s4"].flatMap(row),
      close(),
      ...["after0", "after1"].flatMap(row),
      close(),
    ]);
    expect(trim(print(new TextDecoder().decode(output), 20, 5))).toEqual(`
s0          item
s1
s2
after0
after1`.slice(1));
    expect(info.at(1, 2)).toEqual(["s2", "outer", "root"]);
    expect(info.at(1, 3)).toEqual(["after0", "root"]);
    expect(info.at(1, 4)).toEqual(["after1", "root"]);
    expect(info.at(12, 0)).toEqual(["item", "menu"]);
  });

  // The outer clip shows rows 0-2. The inner clip is taller, so its box still
  // covers rows 3-7, which are not drawn.
  function nestedClips(children: Op[]): Op[] {
    return [
      open("root", { layout: { width: grow(), height: grow() } }),
      open("outer", {
        layout: { width: fixed(10), height: fixed(3) },
        clip: { vertical: true },
      }),
      open("inner", {
        layout: { width: fixed(10), height: fixed(8), direction: "ttb" },
        clip: { horizontal: true },
      }),
      ...children,
      close(),
      close(),
      close(),
    ];
  }

  let tall = open("tall", { layout: { width: fixed(10), height: fixed(8) } });

  it("excludes the part of an element outside an outer clip", () => {
    let { info } = term.render(nestedClips([tall, close()]));
    expect(info.at(1, 2)).toEqual(["tall", "inner", "outer", "root"]);
    expect(info.at(1, 3)).toEqual(["root"]);
    expect(info.at(1, 7)).toEqual(["root"]);
  });

  it("applies every clip above an element", () => {
    let { info } = term.render(nestedClips([
      open("innermost", {
        layout: { width: fixed(10), height: fixed(8) },
        clip: { horizontal: true },
      }),
      tall,
      close(),
      close(),
    ]));
    expect(info.at(1, 2)).toEqual([
      "tall",
      "innermost",
      "inner",
      "outer",
      "root",
    ]);
    expect(info.at(1, 3)).toEqual(["root"]);
  });

  it("does not clip an unclipped floating element declared in nested clips", () => {
    let { info } = term.render(nestedClips([
      open("menu", {
        layout: { width: fixed(10), height: fixed(8) },
        floating: { attachTo: "parent", clipTo: "none" },
      }),
      close(),
    ]));
    expect(info.at(1, 2)).toEqual(["menu"]);
    expect(info.at(1, 7)).toEqual(["menu"]);
  });

  it("covers the drawn cells of a floating element clipped to its parent", () => {
    let { info, output } = term.render(nestedClips([
      open("menu", {
        layout: { width: fixed(10), height: fixed(9) },
        floating: { attachTo: "parent", clipTo: "attached-parent" },
      }),
      text("1\n2\n3\n4\n5\n6\n7\n8\n9"),
      close(),
    ]));
    let drawn = print(new TextDecoder().decode(output), 40, 10).split("\n");
    for (let y = 0; y < 10; y++) {
      expect(info.at(0, y).includes("menu")).toBe(drawn[y].trim() !== "");
    }
  });

  it("excludes the part of a clipped floating element outside an outer clip", () => {
    let { info } = term.render(nestedClips([
      open("menu", {
        layout: { width: fixed(10), height: fixed(9) },
        floating: { attachTo: "parent", clipTo: "attached-parent" },
      }),
      close(),
    ]));
    expect(info.at(1, 2)).toEqual(["menu"]);
    expect(info.at(1, 3)).toEqual(["root"]);
    expect(info.at(1, 7)).toEqual(["root"]);
  });

  it("covers the drawn cells of a child overflowing an off-screen clip", () => {
    let { info, output } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("wrap", {
        layout: { width: fixed(8), height: fixed(3) },
        floating: { attachTo: "root", y: -5 },
      }),
      open("clip", {
        layout: { width: fixed(8), height: fixed(3) },
        clip: { vertical: true, horizontal: true },
      }),
      open("tall", { layout: { width: fixed(8), height: fixed(8) } }),
      text("0\n1\n2\n3\n4\n5\n6\n7"),
      close(),
      close(),
      close(),
      close(),
    ]);
    let drawn = print(new TextDecoder().decode(output), 40, 10).split("\n");
    for (let y = 0; y < 10; y++) {
      expect(info.at(0, y).includes("tall")).toBe(drawn[y].trim() !== "");
    }
  });

  it("covers the drawn cells of an element in a single-axis clip", () => {
    let ansi = "";
    for (let clip of [{ vertical: true }, { horizontal: true }]) {
      let { info, output } = term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        open("clip", { layout: { width: fixed(3), height: fixed(2) }, clip }),
        open("child", { layout: { width: fixed(6), height: fixed(4) } }),
        text("aaaaaa\nbbbbbb\ncccccc\ndddddd"),
        close(),
        close(),
        close(),
      ]);
      ansi += new TextDecoder().decode(output);
      let drawn = print(ansi, 40, 10).split("\n");
      for (let y = 0; y < 10; y++) {
        for (let x = 0; x < 40; x++) {
          expect(info.at(x, y).includes("child")).toBe(drawn[y][x] !== " ");
        }
      }
      expect(info.at(5, 1).includes("child")).toBe(clip.vertical === true);
      expect(info.at(1, 3).includes("child")).toBe(clip.horizontal === true);
    }
  });

  it("puts higher floating layers first", () => {
    let { info } = term.render(layout([
      ...overlay("high", { zIndex: 2, pointerCaptureMode: "passthrough" }, [
        open("chip", { layout: { width: fixed(2), height: fixed(1) } }),
        close(),
      ]),
      ...overlay("low", { zIndex: 1, pointerCaptureMode: "passthrough" }),
    ]));
    expect(info.at(1, 1)).toEqual([
      "chip",
      "high",
      "low",
      "inner",
      "left",
      "root",
    ]);
    expect(info.at(4, 2)).toEqual(["high", "low", "inner", "left", "root"]);
  });

  it("hides layers beneath a capture-mode floating element", () => {
    let { info } = term.render(layout([
      ...overlay("menu", { zIndex: 2 }, [
        open("item", { layout: { width: fixed(2), height: fixed(1) } }),
        close(),
      ]),
      ...overlay("low", { zIndex: 1, pointerCaptureMode: "passthrough" }),
    ]));
    expect(info.at(1, 1)).toEqual(["item", "menu"]);
    expect(info.at(10, 6)).toEqual(["left", "root"]);
  });

  it("lets a passthrough floating element show what is beneath", () => {
    let { info } = term.render(layout(
      overlay("tooltip", { pointerCaptureMode: "passthrough" }),
    ));
    expect(info.at(2, 2)).toEqual(["tooltip", "inner", "left", "root"]);
  });

  it("does not change the next render's events or pointer shape", async () => {
    let quiet = await createTerm({ width: 40, height: 10 });
    term.update([POINTER_SHAPE]);
    quiet.update([POINTER_SHAPE]);

    let steps: (RenderOptions | undefined)[] = [
      over(25, 5),
      over(2, 1, true),
      over(2, 1, true),
      over(2, 1),
      over(2, 6),
      undefined,
      over(25, 5),
    ];
    for (let options of steps) {
      let probed = term.render(layout(), options);
      let expected = quiet.render(layout(), options);
      expect(probed.events).toEqual(expected.events);
      expect(probed.output).toEqual(expected.output);
      probed.info.at(2, 1);
      probed.info.at(25, 5);
      probed.info.at(100, 100);
    }
  });

  it("answers against the new layout after a resize", () => {
    let before = term.render(layout());
    expect(before.info.at(25, 5)).toEqual(["right", "root"]);

    term.update([{ type: "resize", width: 60, height: 12 }]);
    expect(before.info.at(25, 5)).toEqual([]);

    let { info } = term.render(layout());
    expect(info.at(25, 5)).toEqual(["left", "root"]);
    expect(info.at(30, 5)).toEqual(["right", "root"]);
    expect(info.at(50, 11)).toEqual(["right", "root"]);
  });
});
