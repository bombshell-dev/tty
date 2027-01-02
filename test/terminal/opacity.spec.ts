import "ghostwright/vitest";
import { expect, it } from "vitest";
import { close, fixed, grow, open, text } from "../../mod.ts";
import { fixture } from "./terminal.ts";

// Group opacity (renderer-spec §7.17) on a blue paper.
const VIEWPORT = { columns: 12, rows: 5 };
const PAPER = "#0000ff";

function paper() {
  return open("paper", {
    bg: PAPER,
    layout: { width: grow(), height: grow(), direction: "ttb" },
  });
}

it("fades overlapping boxes as one layer", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  await t.capture(async ({ draw }) => {
    await draw([
      paper(),
      open("card", {
        bg: "#ff0000",
        opacity: 0.5,
        layout: {
          width: fixed(8),
          height: fixed(3),
          padding: { left: 1, top: 1 },
        },
      }),
      open("inner", {
        bg: "#00ff00",
        layout: { width: fixed(4), height: fixed(2) },
      }),
      close(),
      close(),
      close(),
    ]);

    // The green box hides the red card beneath it: only green and blue mix.
    expect(t.screen.cell(2, 1)).toHaveStyle({ background: "#00807f" });
    expect(t.screen.cell(0, 0)).toHaveStyle({ background: "#80007f" });
    expect(t.screen.cell(10, 0)).toHaveStyle({ background: PAPER });
  });
});

it("fades text drawn in the group over the paper", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  await t.capture(async ({ draw }) => {
    await draw([
      paper(),
      open("label", { opacity: 0.5 }),
      text("faded", { color: "#ffffff" }),
      close(),
      close(),
    ]);

    expect(t.screen.cell(0, 0)).toHaveTextStyle("f", {
      foreground: "#8080ff",
      background: PAPER,
    });
  });
});

it("shows the text beneath through a faded panel", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  await t.capture(async ({ draw }) => {
    await draw([
      paper(),
      text("beneath", { color: "#ffffff" }),
      open("panel", {
        bg: "#ff0000",
        opacity: 0.5,
        layout: { width: fixed(4), height: fixed(2) },
        floating: { attachTo: "root", zIndex: 1 },
      }),
      close(),
      close(),
    ]);

    expect(t.screen.cell(0, 0)).toHaveTextStyle("b", {
      foreground: "#ff7f7f",
      background: "#80007f",
    });
    expect(t.screen.cell(4, 0)).toHaveTextStyle("a", {
      foreground: "#ffffff",
      background: PAPER,
    });
  });
});

it("fades a bordered card in over successive frames", async (test) => {
  await using t = await fixture(test, { viewport: VIEWPORT });
  let steps = [
    [0, PAPER],
    [0.25, "#4000bf"],
    [0.5, "#80007f"],
    [0.75, "#bf0040"],
    [1, "#ff0000"],
  ] as const;

  await t.capture(async ({ draw }) => {
    for (let [opacity, background] of steps) {
      await draw([
        paper(),
        open("card", {
          bg: "#ff0000",
          opacity,
          border: { color: "#ffffff", left: 1, right: 1, top: 1, bottom: 1 },
          layout: {
            width: fixed(8),
            height: fixed(4),
            padding: { left: 1, top: 1 },
          },
        }),
        text("hi", { color: "#ffffff" }),
        close(),
        close(),
      ]);
      expect(t.screen.cell(3, 2)).toHaveStyle({ background });
    }
  });
});
