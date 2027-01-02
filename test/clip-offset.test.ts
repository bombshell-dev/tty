import { describe, expect, it } from "./suite.ts";
import { createTerm, type RenderOptions } from "../term.ts";
import { close, fixed, grow, type Op, open, text } from "../ops.ts";
import { print } from "./print.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const row = (s: string) => s.split("\n")[0].trimEnd();

type Offset = { x?: number; y?: number };

// A 5-cell field holding one line of text, clipped across and scrolled by
// `offset`, at the left of a 12x3 screen.
function field(
  content: string,
  offset: Offset,
  caret?: number,
  clip: { horizontal?: boolean; vertical?: boolean } = { horizontal: true },
): Op[] {
  return [
    open("root", { layout: { width: grow(), height: grow() } }),
    open("field", {
      layout: { width: fixed(5), height: fixed(1) },
      clip: { ...clip, offset },
    }),
    text(content, { wrap: 2, ...(caret === undefined ? {} : { caret }) }),
    close(),
    close(),
  ];
}

describe("clip offset", () => {
  it("scrolls the content left by the declared offset", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output, info } = term.render(field("hello world", { x: 3 }));
    expect(row(print(decode(output), 12, 3))).toEqual("lo wo");
    expect(info.get("field")?.offset).toEqual({ x: 3, y: 0 });
  });

  it("rounds the declared offset down to a whole cell", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render(field("hello world", { x: 2.9 }));
    expect(info.get("field")?.offset).toEqual({ x: 2, y: 0 });
  });

  it("clamps the offset to the content's overflow", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output, info } = term.render(field("hello world", { x: 100 }));
    expect(row(print(decode(output), 12, 3))).toEqual("world");
    expect(info.get("field")?.offset).toEqual({ x: 6, y: 0 });

    term = await createTerm({ width: 12, height: 3 });
    ({ info } = term.render(field("hello world", { x: -4 })));
    expect(info.get("field")?.offset).toEqual({ x: 0, y: 0 });
  });

  it("applies no offset to content that fits", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output, info } = term.render(field("hi", { x: 3 }));
    expect(row(print(decode(output), 12, 3))).toEqual("hi");
    expect(info.get("field")?.offset).toEqual({ x: 0, y: 0 });
  });

  it("ignores the offset on an axis the clip doesn't select", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output, info } = term.render(
      field("hello world", { x: 3 }, undefined, { vertical: true }),
    );
    expect(row(print(decode(output), 12, 3))).toEqual("hello world");
    expect(info.get("field")?.offset).toEqual({ x: 0, y: 0 });
  });

  it("scrolls the least distance that keeps the caret inside", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    // The caret before "w" sits at cell 6, past the field's last cell, 4.
    let { output, info } = term.render(field("hello world", { x: 0 }, 6));
    let screen = print(decode(output), 12, 3);
    expect(row(screen).replace(/\u0332/g, "")).toEqual("llo w");
    expect(row(screen)).toContain("w\u0332");
    expect(info.get("field")?.offset).toEqual({ x: 2, y: 0 });
  });

  it("scrolls back to a caret before the visible content", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render(field("hello world", { x: 6 }, 1));
    expect(info.get("field")?.offset).toEqual({ x: 1, y: 0 });
  });

  it("keeps the declared offset when the caret is already inside", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render(field("hello world", { x: 3 }, 5));
    expect(info.get("field")?.offset).toEqual({ x: 3, y: 0 });
  });

  it("counts the caret one past the end as content", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output, info } = term.render(field("hello world", { x: 0 }, 11));
    let screen = print(decode(output), 12, 3);
    expect(info.get("field")?.offset).toEqual({ x: 7, y: 0 });
    expect(row(screen)).toEqual("orld \u0332");
  });

  it("measures the content box inside padding and borders", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("field", {
        layout: { width: fixed(7), height: fixed(1), padding: { left: 1 } },
        border: { right: 1, color: "white" },
        clip: { horizontal: true, offset: { x: 0 } },
      }),
      text("hello world", { wrap: 2, caret: 11 }),
      close(),
      close(),
    ]);
    // The content box spans cells 1 to 5, so the caret at 11 needs 6.
    expect(info.get("field")?.offset).toEqual({ x: 7, y: 0 });
  });

  it("measures a fractional content box by the cells it covers", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("field", {
        layout: {
          width: fixed(7),
          height: fixed(1),
          padding: { left: 1.6, right: 0.6 },
        },
        clip: { horizontal: true, offset: { x: 0 } },
      }),
      text("hello world", { wrap: 2, caret: 11 }),
      close(),
      close(),
    ]);
    // The content box runs from 1.6 to 6.4 and covers cells 2 to 5. The text
    // starts in cell 2, so the caret's cell is 13 and needs an offset of 8.
    expect(info.get("field")?.offset).toEqual({ x: 8, y: 0 });
  });

  it("reports descendants and hit tests at their scrolled position", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let ops: Op[] = [
      open("root", { layout: { width: grow(), height: grow() } }),
      open("list", {
        layout: { width: fixed(4), height: fixed(1), direction: "ltr" },
        clip: { horizontal: true, offset: { x: 4 } },
      }),
      open("a", { layout: { width: fixed(4), height: fixed(1) } }),
      close(),
      open("b", { layout: { width: fixed(4), height: fixed(1) } }),
      close(),
      close(),
      close(),
    ];
    let options: RenderOptions = { pointer: { x: 1, y: 0, down: false } };
    let { info, events } = term.render(ops, options);
    expect(info.get("a")?.bounds.x).toEqual(-4);
    expect(info.get("b")?.bounds.x).toEqual(0);
    expect(info.at(1, 0)).toContain("b");
    expect(info.at(1, 0)).not.toContain("a");
    expect(events).toContainEqual({ type: "pointerenter", id: "b" });
  });

  it("resolves nested clips around the caret innermost first", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("outer", {
        layout: { width: fixed(4), height: fixed(1) },
        clip: { horizontal: true, offset: { x: 0 } },
      }),
      open("inner", {
        layout: { width: fixed(8), height: fixed(1) },
        clip: { horizontal: true, offset: { x: 0 } },
      }),
      text("abcdefghijkl", { wrap: 2, caret: 10 }),
      close(),
      close(),
      close(),
    ]);
    // The inner clip moves the caret from cell 10 to its last cell, 7, and
    // the outer clip then moves it to its own last cell, 3.
    expect(info.get("inner")?.offset).toEqual({ x: 3, y: 0 });
    expect(info.get("outer")?.offset).toEqual({ x: 4, y: 0 });
  });

  it("draws content that starts below the screen before scrolling", async () => {
    // 30 rows in a 4-row clip on a 6-row screen: rows 10 to 13 lie below the
    // screen until the offset moves them up.
    let list = (offset: Offset, caret?: number): Op[] => [
      open("root", { layout: { width: grow(), height: grow() } }),
      open("list", {
        layout: { width: fixed(8), height: fixed(4), direction: "ttb" },
        clip: { vertical: true, offset },
      }),
      ...Array.from({ length: 30 }, (_, i) => [
        open(`row${i}`, { layout: { width: grow(), height: fixed(1) } }),
        text(`row ${i}`, i === 25 && caret !== undefined ? { caret } : {}),
        close(),
      ]).flat(),
      close(),
      close(),
    ];

    let term = await createTerm({ width: 12, height: 6 });
    let { output, info } = term.render(list({ y: 10 }));
    let screen = print(decode(output), 12, 6).split("\n").map((l) =>
      l.trimEnd()
    );
    expect(info.get("list")?.offset).toEqual({ x: 0, y: 10 });
    expect(screen.slice(0, 4)).toEqual([
      "row 10",
      "row 11",
      "row 12",
      "row 13",
    ]);

    term = await createTerm({ width: 12, height: 6 });
    ({ output, info } = term.render(list({ y: 0 }, 0)));
    screen = print(decode(output), 12, 6).split("\n");
    expect(info.get("list")?.offset).toEqual({ x: 0, y: 22 });
    expect(screen[3].replace(/\u0332/g, "").trimEnd()).toEqual("row 25");
  });

  it("keeps the clip's own border in place", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { output } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("field", {
        layout: { width: fixed(7), height: fixed(1) },
        border: { left: 1, right: 1, color: "white" },
        clip: { horizontal: true, offset: { x: 3 } },
      }),
      text("hello world", { wrap: 2 }),
      close(),
      close(),
    ]);
    expect(row(print(decode(output), 12, 3))).toEqual("\u2502lo wo\u2502");
  });

  it("reports no offset for a clip without one", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("field", {
        layout: { width: fixed(5), height: fixed(1) },
        clip: { horizontal: true },
      }),
      text("hello world", { wrap: 2 }),
      close(),
      close(),
    ]);
    expect(info.get("field")?.offset).toBeUndefined();
  });

  it("replays a scrolled clip with the offset it declared", async () => {
    let term = await createTerm({ width: 12, height: 3 });
    let first = term.render(field("hello world", { x: 3 }));
    let replay = first.info.get("field")!.replay;
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      replay,
      close(),
    ]);
    expect(info.get("field")?.offset).toEqual({ x: 3, y: 0 });
  });
});
