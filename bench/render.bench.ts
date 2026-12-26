import { Bench } from "tinybench";
import { sync, withCodSpeed } from "./fixtures/utils.ts";
import { createTerm } from "../term.ts";
import { close, fixed, grow, open, rgba, text } from "../ops.ts";
import type { Op } from "../ops.ts";

let term = await createTerm({ width: 80, height: 24 });

let dashboardOps: Op[] = [
  open("root", {
    layout: { width: grow(), height: grow(), direction: "ttb" },
  }),
  open("header", {
    layout: {
      width: grow(),
      height: fixed(3),
      padding: { left: 1 },
      direction: "ltr",
    },
    bg: rgba(30, 30, 40),
    border: { color: rgba(80, 80, 100), bottom: 1 },
  }),
  text("Dashboard", { color: rgba(255, 255, 255) }),
  close(),
  open("body", {
    layout: { width: grow(), height: grow(), direction: "ltr" },
  }),
  open("sidebar", {
    layout: {
      width: fixed(20),
      height: grow(),
      direction: "ttb",
      padding: { left: 1, top: 1 },
    },
    bg: rgba(25, 25, 35),
    border: { color: rgba(60, 60, 80), right: 1 },
  }),
  text("Nav 1"),
  text("Nav 2"),
  text("Nav 3"),
  text("Nav 4"),
  close(),
  open("main", {
    layout: {
      width: grow(),
      height: grow(),
      direction: "ttb",
      padding: { left: 2, top: 1 },
    },
  }),
  ...Array.from({ length: 10 }, (_, i) => [
    open(`row-${i}`, {
      layout: {
        width: grow(),
        height: fixed(1),
        direction: "ltr",
      },
      bg: i % 2 === 0 ? rgba(35, 35, 45) : undefined,
    }),
    text(`Row ${i}: data value ${i * 42}`),
    close(),
  ]).flat(),
  close(),
  close(),
  open("footer", {
    layout: {
      width: grow(),
      height: fixed(1),
      padding: { left: 1 },
    },
    bg: rgba(30, 30, 40),
  }),
  text("Ready"),
  close(),
  close(),
];

let uiOps: Op[] = [
  open("root", {
    layout: { width: grow(), height: grow(), direction: "ttb" },
  }),
  open("button", {
    layout: {
      width: fixed(20),
      height: fixed(3),
      padding: { left: 1, right: 1 },
    },
    bg: rgba(50, 50, 200),
    border: {
      color: rgba(100, 100, 255),
      left: 1,
      right: 1,
      top: 1,
      bottom: 1,
    },
    cornerRadius: { tl: 1, tr: 1, bl: 1, br: 1 },
  }),
  text("Click me"),
  close(),
  close(),
];

let translucentOps: Op[] = [
  open("root", {
    layout: { width: grow(), height: grow(), direction: "ttb" },
    bg: rgba(20, 20, 30),
  }),
  ...Array.from({ length: 24 }, (_, i) => [
    open(`row-${i}`, {
      layout: { width: grow(), height: fixed(1) },
      bg: i % 2 === 0 ? rgba(60, 60, 80, 128) : undefined,
    }),
    text(`Row ${i}: data value ${i * 42}`, {
      color: rgba(230, 230, 240, 200),
      underline: "solid",
      underlineColor: rgba(90, 160, 255, 128),
    }),
    close(),
  ]).flat(),
  open("backdrop", {
    layout: { width: fixed(80), height: fixed(24) },
    floating: { x: 0, y: 0, attachTo: "root", zIndex: 1 },
    bg: rgba(0, 0, 0, 128),
  }),
  close(),
  open("dialog", {
    layout: {
      width: fixed(40),
      height: fixed(10),
      padding: { left: 2, top: 1 },
    },
    floating: { x: 20, y: 7, attachTo: "root", zIndex: 2 },
    bg: rgba(50, 50, 70, 230),
    border: {
      color: rgba(120, 120, 255, 128),
      bg: rgba(30, 30, 60, 128),
      left: 1,
      right: 1,
      top: 1,
      bottom: 1,
    },
  }),
  text("Are you sure?", { color: rgba(255, 255, 255, 220) }),
  close(),
  close(),
];

let bench = withCodSpeed(new Bench({ name: "render" }));
let translucentTerm = await createTerm({ width: 80, height: 24 });
let replayTerm = await createTerm({ width: 80, height: 24 });
let replayResult = replayTerm.render(dashboardOps);

bench
  .add(
    "render mixed frames",
    sync(() => {
      for (let i = 0; i < 250; i++) {
        term.render(i % 2 === 0 ? dashboardOps : uiOps);
      }
    }),
  )
  .add(
    "render steady diff",
    sync(() => {
      for (let i = 0; i < 250; i++) {
        term.render(dashboardOps);
      }
    }),
  )
  .add(
    "render steady replay",
    sync(() => {
      for (let i = 0; i < 250; i++) {
        replayResult = replayTerm.render([
          replayResult.info.get("root")!.replay,
        ]);
      }
    }),
  )
  .add(
    "render translucent layers",
    sync(() => {
      for (let i = 0; i < 250; i++) {
        translucentTerm.render(translucentOps);
      }
    }),
  );

await bench.run();
console.table(bench.table());
