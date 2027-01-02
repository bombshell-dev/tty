import { describe, expect, it } from "./suite.ts";
import { createTerm } from "../term.ts";
import { close, fixed, grow, type Op, open, text } from "../ops.ts";
import { print } from "./print.ts";

const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

async function draw(ops: Op[], width: number, height: number) {
  let term = await createTerm({ width, height });
  return trim(print(decode(term.render(ops).output), width, height));
}

// Three one-cell labels in a row, `gap` cells apart.
function row(gap: number): Op[] {
  return [
    open("root", { layout: { width: grow(), height: grow(), gap } }),
    ...["a", "b", "c"].flatMap((label) => [
      open(label, { layout: { width: fixed(1), height: fixed(1) } }),
      text(label),
      close(),
    ]),
    close(),
  ];
}

describe("fractional padding and gap", () => {
  it("places content past fractional padding by cell coverage", async () => {
    let inset = (left: number, top: number) =>
      draw(
        [
          open("root", { layout: { width: grow(), height: grow() } }),
          open("box", { layout: { padding: { left, top } } }),
          text("hi"),
          close(),
          close(),
        ],
        8,
        3,
      );

    expect(await inset(1.5, 0.5)).toEqual(" hi\n\n");
    expect(await inset(1.6, 0.6)).toEqual("\n  hi\n");
  });

  it("adds fractional gaps up before snapping", async () => {
    // "b" starts at 1.5 and covers cell 1; "c" starts at 3.
    expect(await draw(row(0.5), 8, 1)).toEqual("ab c");
    // "b" starts at 2.5 and covers cell 2; "c" starts at 5.
    expect(await draw(row(1.5), 8, 1)).toEqual("a b  c");
  });

  it("sizes a fit element by its fractional padding", async () => {
    let screen = await draw(
      [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("box", { layout: { padding: { left: 0.75, right: 0.75 } } }),
        text("ab"),
        close(),
        open("next", {}),
        text("c"),
        close(),
        close(),
      ],
      8,
      1,
    );
    // "box" is 3.5 cells wide, so "next" starts at 3.5 and covers cell 3.
    expect(screen).toEqual(" abc");
  });

  it("reports fractional bounds from fractional padding", async () => {
    let term = await createTerm({ width: 8, height: 3 });
    let { info } = term.render([
      open("root", { layout: { width: grow(), height: grow() } }),
      open("box", { layout: { padding: { left: 0.25, top: 0.5 } } }),
      open("inner", { layout: { width: fixed(2), height: fixed(1) } }),
      close(),
      close(),
      close(),
    ]);
    expect(info.get("box")?.bounds).toEqual({
      x: 0,
      y: 0,
      width: 2.25,
      height: 1.5,
    });
    expect(info.get("inner")?.bounds).toEqual({
      x: 0.25,
      y: 0.5,
      width: 2,
      height: 1,
    });
  });
});
