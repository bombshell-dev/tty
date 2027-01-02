import { expect, it } from "vitest";
import { close, fixed, grow, open, text } from "../../mod.ts";
import { cellSize, fixture } from "./terminal.ts";

function row(left: number, gap: number) {
  return [
    open("row", { layout: { width: grow(), padding: { left }, gap } }),
    open("first", { layout: { width: fixed(3) } }),
    text("中A"),
    close(),
    open("second", { layout: { width: fixed(3) } }),
    text("B中"),
    close(),
    close(),
  ];
}

it("keeps B in column 3 when padding and gap add up to half a cell", async (test) => {
  await using t = await fixture(test);

  await t.capture(async ({ draw }) => {
    await draw(row(0.25, 0.25));
    expect(t.screen.getByText("B中").bounds.column).toBe(3);

    // The second box still starts at 3.5, so it covers the center of column 3.
    await draw(row(0.14, 0.36));
    expect(t.screen.getByText("B中").bounds.column).toBe(3);
  });
});

it("keeps B in row 3 when padding and gap add up to half a cell", async (test) => {
  await using t = await fixture(test);

  function column(top: number, gap: number) {
    return [
      open("column", {
        layout: { height: grow(), direction: "ttb", padding: { top }, gap },
      }),
      open("first", { layout: { height: fixed(3) } }),
      text("中A"),
      close(),
      open("second", { layout: { height: fixed(1) } }),
      text("B中"),
      close(),
      close(),
    ];
  }

  await t.capture(async ({ draw }) => {
    await draw(column(0.25, 0.25));
    expect(t.screen.getByText("B中").bounds.row).toBe(3);

    await draw(column(0.14, 0.36));
    expect(t.screen.getByText("B中").bounds.row).toBe(3);
  });
});

it("moves B past the cell center and clears its old cells on the way back", async (test) => {
  await using t = await fixture(test);

  await t.capture(async ({ draw }) => {
    await draw(row(0.25, 0.25));
    expect(t.screen.getText().trimEnd()).toBe("中AB中");

    await draw(row(0.25, 0.375));
    expect(t.screen.getText().trimEnd()).toBe("中A B中");

    await draw(row(0.25, 0.25));
    expect(t.screen.getText().trimEnd()).toBe("中AB中");
  });
});

it("keeps a bordered label in place when the terminal reports a new cell size", async (test) => {
  await using t = await fixture(test);
  let ops = [
    open("root", { layout: { width: grow(), height: grow() } }),
    open("box", {
      layout: {
        width: fixed(8),
        height: fixed(5),
        padding: { left: 0.5, top: 0.625 },
      },
      border: { top: 1, right: 1, bottom: 1, left: 1, color: "#ffffff" },
    }),
    text("中A"),
    close(),
    close(),
  ];

  await t.capture(async ({ draw }) => {
    await draw(ops);
    expect(t.screen.getByText("中A").bounds).toMatchObject({
      column: 1,
      row: 2,
      width: 3,
    });
    let before = t.screen.current().lines;

    t.update([cellSize(11, 23)]);
    await draw(ops);
    expect(t.screen.current().lines).toEqual(before);
  });
});
