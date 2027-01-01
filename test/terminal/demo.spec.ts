import { initialState, view } from "../../examples/transitions/subcell.ts";
import "ghostwright/vitest";
import { expect, it } from "vitest";
import { fixture } from "./terminal.ts";

const VIEWPORT = { columns: 39, rows: 14 };

it("keeps the hints on one row at 39 columns", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  await t.capture(async ({ draw }) => {
    await draw(view(initialState(), VIEWPORT.columns));
    expect(t.element("hintbar")).toContainText("q quit");
    expect(t.element("grid").edge("top").text().trim()).toBe("");
  });
});
