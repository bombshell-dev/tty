import { describe, expect, it } from "./suite.ts";
import { createTerm } from "../term.ts";
import { close, fixed, type Op, open, rgba, text } from "../ops.ts";
import { print } from "./print.ts";
import { TRUECOLOR_INFO } from "./caps.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) =>
  s.split("\n").map((l) => l.trimEnd()).join("\n").trimEnd();

const green = rgba(0, 255, 0);
const blue = rgba(0, 0, 255);

async function render(ops: Op[], w: number, h: number) {
  let term = await createTerm({ width: w, height: h });
  return trim(print(decode(term.render(ops).output), w, h));
}

function paint(
  ansi: string,
  w: number,
  h: number,
  legend: Record<string, string>,
  field: "fg" | "bg" = "fg",
) {
  let grid = Array.from({ length: h }, () => Array(w).fill("."));
  let x = 0, y = 0, fg = "", bg = "";
  // deno-lint-ignore no-control-regex
  let re = /\x1b\[([0-9;?]*)([A-Za-z])|([^\x1b])/gu;
  for (let m of ansi.matchAll(re)) {
    if (m[3] !== undefined) {
      if (m[3] === "\n") {
        y++;
        x = 0;
      } else {
        let key = field === "fg" ? fg : bg;
        let paints = field === "fg" ? m[3] !== " " : key !== "";
        if (paints && y < h && x < w) grid[y][x] = legend[key] ?? "?";
        x++;
      }
    } else if (m[2] === "H") {
      let [r, c] = m[1].split(";");
      y = (parseInt(r) || 1) - 1;
      x = (parseInt(c) || 1) - 1;
    } else if (m[2] === "m") {
      let p = m[1] === "" ? [0] : m[1].split(";").map(Number);
      for (let k = 0; k < p.length; k++) {
        if (p[k] === 0) fg = bg = "";
        else if (p[k] === 39) fg = "";
        else if (p[k] === 49) bg = "";
        else if ((p[k] === 38 || p[k] === 48) && p[k + 1] === 2) {
          let rgb = p.slice(k + 2, k + 5).join(";");
          if (p[k] === 38) fg = rgb;
          else bg = rgb;
          k += 4;
        } else if ((p[k] === 38 || p[k] === 48) && p[k + 1] === 5) k += 2;
      }
    }
  }
  return grid.map((r) => r.join("").replace(/\.+$/, "")).join("\n").trimEnd();
}

const block = (id: string, width?: number) =>
  open(id, {
    layout: { display: "block", ...(width ? { width: fixed(width) } : {}) },
  });

describe("display: block", () => {
  it("wraps a paragraph split across text runs as one line box sequence", async () => {
    expect(
      await render(
        [
          block("p", 10),
          text("aaa bbb "),
          text("ccc ddd"),
          text(" eee"),
          close(),
        ],
        12,
        4,
      ),
    ).toEqual(`
aaa bbb
ccc ddd
eee`.slice(1));
  });

  // css/CSS2/linebox/inline-formatting-context-008.xht
  it("stretches an auto-width block child to its block parent", async () => {
    expect(
      await render(
        [
          block("div1", 2),
          block("div2"),
          text("XX XX"),
          close(),
          close(),
        ],
        4,
        3,
      ),
    ).toEqual(`
XX
XX`.slice(1));
  });

  // css/CSS2/linebox/inline-formatting-context-013.xht
  it("keeps each span's color across line boxes", async () => {
    let term = await createTerm({
      width: 6,
      height: 6,
      terminfo: TRUECOLOR_INFO,
    });
    let ops: Op[] = [block("div", 5)];
    let colors = [green, blue, green, blue, green];
    colors.forEach((color, i) => {
      if (i > 0) ops.push(text(" "));
      ops.push(text("XXXXX", { color }));
    });
    ops.push(close());
    let out = decode(term.render(ops).output);
    expect(paint(out, 6, 6, { "0;255;0": "G", "0;0;255": "B" })).toEqual(`
GGGGG
BBBBB
GGGGG
BBBBB
GGGGG`.slice(1));
  });

  it("finds no break opportunity at a run boundary without whitespace", async () => {
    expect(
      await render(
        [
          block("p", 5),
          text("foo"),
          text("bar", { attrs: 1 }),
          text(" baz"),
          close(),
        ],
        10,
        3,
      ),
    ).toEqual(`
foobar
baz`.slice(1));
  });

  // css/css-text/line-breaking/line-breaking-003.html
  it("breaks at a zero-width space after a run boundary", async () => {
    expect(
      await render(
        [
          block("div", 1),
          text("X"),
          text("\u200bX"),
          close(),
        ],
        3,
        3,
      ),
    ).toEqual(`
X
X`.slice(1));
  });

  // css/css-text/line-breaking/line-breaking-006.html
  it("breaks at a zero-width space inside its own run", async () => {
    expect(
      await render(
        [
          block("div", 1),
          text("X"),
          text("\u200b"),
          text("X"),
          close(),
        ],
        3,
        3,
      ),
    ).toEqual(`
X
X`.slice(1));
  });

  // css/CSS2/normal-flow/block-in-inline-nested-001.xht
  it("wraps inline runs around a block child in anonymous blocks", async () => {
    expect(
      await render(
        [
          block("body", 20),
          text("First "),
          text("line"),
          block("inner"),
          text("Second line"),
          close(),
          text("Third "),
          text("line, yes"),
          close(),
        ],
        20,
        4,
      ),
    ).toEqual(`
First line
Second line
Third line, yes`.slice(1));
  });

  // css/css-text/white-space/white-space-normal-011.html, <br> as U+2028
  it("collapses source whitespace and breaks at a line separator", async () => {
    expect(
      await render(
        [
          block("test", 16),
          text("Lorem ipsum.        Dolor\n   sit\tamet. \u2028consectetur"),
          close(),
        ],
        18,
        4,
      ),
    ).toEqual(`
Lorem ipsum.
Dolor sit amet.
consectetur`.slice(1));
  });

  // css/css-text/white-space/trailing-space-position-001.html
  it("hangs a space run at the end of a line", async () => {
    expect(
      await render(
        [
          block("div", 5),
          text("1234"),
          text(" "),
          text("567"),
          close(),
        ],
        7,
        3,
      ),
    ).toEqual(`
1234
567`.slice(1));
  });

  it("wraps a wide-character run whole", async () => {
    expect(
      await render(
        [
          block("div", 5),
          text("ab "),
          text("日本"),
          close(),
        ],
        7,
        3,
      ),
    ).toEqual(`
ab
日 本`.slice(1));
  });

  it("places a caret inside a run that starts mid-line", async () => {
    expect(
      await render(
        [
          block("div", 7),
          text("hello "),
          text("world", { caret: 2 }),
          close(),
        ],
        9,
        3,
      ),
    ).toEqual(`
hello
wor\u0332ld`.slice(1));
  });
});

const inline = (id: string, props: Parameters<typeof open>[1] = {}) =>
  open(id, { ...props, layout: { ...props.layout, display: "inline" } });

async function painted(
  ops: Op[],
  w: number,
  h: number,
  field: "fg" | "bg" = "fg",
) {
  let term = await createTerm({
    width: w,
    height: h,
    terminfo: TRUECOLOR_INFO,
  });
  let legend = { "": "d", "0;255;0": "G", "0;0;255": "B" };
  if (field === "bg") delete (legend as Record<string, string>)[""];
  return paint(decode(term.render(ops).output), w, h, legend, field);
}

describe("display: inline", () => {
  it("wraps nested inline boxes as one paragraph", async () => {
    let ops = [
      block("p", 9),
      text("one "),
      inline("a", { color: green }),
      text("two "),
      inline("b", { color: blue }),
      text("three"),
      close(),
      close(),
      text(" four"),
      close(),
    ];
    expect(await render(ops, 10, 4)).toEqual(`
one two
three
four`.slice(1));
    expect(await painted(ops, 10, 4)).toEqual(`
ddd.GGG
BBBBB
dddd`.slice(1));
  });

  it("paints an inline box's background behind its text on every line", async () => {
    expect(
      await painted(
        [
          block("p", 6),
          text("ab "),
          inline("i", { bg: blue }),
          text("cd ef"),
          close(),
          close(),
        ],
        8,
        3,
        "bg",
      ),
    ).toEqual(`
...BB
BB`.slice(1));
  });

  it("lets a text run's own background override its inline box", async () => {
    expect(
      await painted(
        [
          block("p", 6),
          inline("i", { bg: blue }),
          text("ab"),
          text("cd", { bg: green }),
          close(),
          close(),
        ],
        8,
        2,
        "bg",
      ),
    ).toEqual("BBGG");
  });

  it("ignores width on an inline box", async () => {
    expect(
      await render(
        [
          block("p", 10),
          text("x"),
          inline("i", { layout: { width: fixed(8) } }),
          text("y"),
          close(),
          close(),
        ],
        12,
        2,
      ),
    ).toEqual("xy");
  });

  // css/CSS2/normal-flow/block-in-inline-nested-001.xht
  it("splits an inline box around a block inside it", async () => {
    let ops = [
      block("body", 20),
      inline("outer", { color: green }),
      text("First line"),
      block("inner"),
      text("Second line"),
      close(),
      text("Third line"),
      close(),
      text(", yes"),
      close(),
    ];
    expect(await render(ops, 20, 4)).toEqual(`
First line
Second line
Third line, yes`.slice(1));
    expect(await painted(ops, 20, 4)).toEqual(`
GGGGG.GGGG
GGGGGG.GGGG
GGGGG.GGGGd.ddd`.slice(1));
  });

  // https://www.w3.org/TR/css-flexbox-1/#flex-items blockifies flex children
  it("blockifies an inline box in a flex container", async () => {
    expect(
      await render(
        [
          open("col", { layout: { direction: "ttb" } }),
          text("a"),
          inline("i"),
          text("b"),
          close(),
          close(),
        ],
        4,
        3,
      ),
    ).toEqual(`
a
b`.slice(1));
  });
});

const bounds = (term: Awaited<ReturnType<typeof createTerm>>, ops: Op[]) => {
  let result = term.render(ops);
  return (id: string) => result.info.get(id)?.bounds;
};

describe("white-space", () => {
  // css/CSS2/text/white-space-normal-001.xht
  it("generates no line boxes for whitespace-only runs", async () => {
    expect(
      await render(
        [
          block("td", 3),
          block("r1"),
          text(" "),
          close(),
          block("r2"),
          text(" "),
          block("r2i"),
          close(),
          text(" "),
          close(),
          block("g"),
          text(" "),
          inline("a"),
          text("X"),
          close(),
          text(" "),
          inline("b"),
          text("X"),
          close(),
          text(" "),
          close(),
          block("check"),
          text("X X"),
          close(),
          close(),
        ],
        4,
        4,
      ),
    ).toEqual("X X\nX X");
  });

  it("drops indentation between block children", async () => {
    expect(
      await render(
        [
          block("p", 10),
          text("\n  "),
          block("a"),
          text("A"),
          close(),
          text("\n  "),
          block("b"),
          text("B"),
          close(),
          text("\n"),
          close(),
        ],
        10,
        4,
      ),
    ).toEqual("A\nB");
  });

  it("collapses spaces across a run boundary", async () => {
    expect(
      await render(
        [
          block("p", 10),
          text("a "),
          inline("i"),
          text("  b"),
          close(),
          close(),
        ],
        10,
        2,
      ),
    ).toEqual("a b");
  });

  it("keeps newlines and collapses spaces under pre-line", async () => {
    expect(
      await render(
        [
          open("p", { layout: { display: "block" }, whiteSpace: "pre-line" }),
          text("a   b  \n   c"),
          close(),
        ],
        10,
        3,
      ),
    ).toEqual("a b\nc");
  });

  it("suppresses wrapping inside a nowrap inline box", async () => {
    expect(
      await render(
        [
          block("p", 5),
          text("aa "),
          inline("i", { whiteSpace: "nowrap" }),
          text("bb cc"),
          close(),
          close(),
        ],
        8,
        3,
      ),
    ).toEqual("aa\nbb cc");
  });

  it("preserves spaces and never wraps under pre", async () => {
    expect(
      await render(
        [
          open("p", {
            layout: { display: "block", width: fixed(4) },
            whiteSpace: "pre",
          }),
          text("ab  cd\nef"),
          close(),
        ],
        8,
        3,
      ),
    ).toEqual("ab  cd\nef");
  });

  // css/css-text/white-space/pre-wrap-001.html
  it("hangs preserved spaces at the end of a pre-wrap line", async () => {
    expect(
      await render(
        [
          open("div", {
            layout: { display: "block", width: fixed(4) },
            whiteSpace: "pre-wrap",
          }),
          text("XX    XX"),
          close(),
        ],
        6,
        3,
      ),
    ).toEqual("XX\nXX");
  });

  // css/css-text/white-space/hanging-whitespace-004.html
  it("does not let hanging spaces shift right-aligned text", async () => {
    expect(
      await render(
        [
          open("div", {
            layout: { display: "block", width: fixed(4) },
            textAlign: "right",
          }),
          text("X X"),
          inline("s", { whiteSpace: "pre-wrap" }),
          text("     "),
          close(),
          text("  XXXX"),
          close(),
        ],
        4,
        3,
      ),
    ).toEqual(" X X\nXXXX");
  });
});

describe("text-align", () => {
  it("centers each line box in its block", async () => {
    expect(
      await render(
        [
          open("p", {
            layout: { display: "block", width: fixed(10) },
            textAlign: "center",
          }),
          text("ab cd "),
          inline("i", { color: green }),
          text("ef gh"),
          close(),
          close(),
        ],
        10,
        3,
      ),
    ).toEqual(" ab cd ef\n    gh");
  });

  it("right-aligns line boxes in a nested block that inherits it", async () => {
    expect(
      await render(
        [
          open("outer", {
            layout: { display: "block", width: fixed(10) },
            textAlign: "right",
          }),
          block("inner"),
          text("ab cd ef gh"),
          close(),
          close(),
        ],
        10,
        3,
      ),
    ).toEqual("  ab cd ef\n        gh");
  });
});

describe("inline box identity", () => {
  let ops: Op[] = [
    block("p", 8),
    text("go to "),
    inline("link", { color: blue }),
    text("the docs"),
    close(),
    text(" now"),
    close(),
  ];

  it("reports the union of a wrapped inline box's fragments as its bounds", async () => {
    let term = await createTerm({ width: 10, height: 4 });
    expect(await render(ops, 10, 4)).toEqual("go to\nthe docs\nnow");
    expect(bounds(term, ops)("link")).toEqual({
      x: 0,
      y: 1,
      width: 8,
      height: 1,
    });
  });

  it("hit-tests an inline box by the cells its text covers", async () => {
    let term = await createTerm({ width: 10, height: 4 });
    term.render(ops);
    let over = (x: number, y: number) =>
      term.render(ops, { pointer: { x, y, down: false } }).events
        .filter((e) => e.type === "pointerenter").map((e) => e.id);
    expect(over(2, 1)).toContain("link");
    expect(over(1, 0)).not.toContain("link");
    expect(over(1, 2)).not.toContain("link");
  });

  it("hit-tests every line an inline box wraps onto", async () => {
    let term = await createTerm({ width: 10, height: 4 });
    let ops: Op[] = [
      block("p", 6),
      text("a "),
      inline("link"),
      text("bc de"),
      close(),
      close(),
    ];
    expect(await render(ops, 10, 4)).toEqual("a bc\nde");
    let hit = (x: number, y: number) =>
      term.render(ops, { pointer: { x, y, down: false } }).events.some((e) =>
        e.type === "pointerenter" && e.id === "link"
      );
    expect(hit(3, 0)).toBe(true);
    expect(hit(0, 0)).toBe(false);
    term.render(ops);
    expect(hit(1, 1)).toBe(true);
    expect(bounds(term, ops)("link")).toEqual({
      x: 0,
      y: 0,
      width: 4,
      height: 2,
    });
  });
});
