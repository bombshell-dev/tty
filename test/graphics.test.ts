// deno-lint-ignore-file no-control-regex
import { beforeEach, describe, expect, it } from "./suite.ts";
import { print } from "./print.ts";
import { createTerm, type Term } from "../term.ts";
import {
  type Asset,
  close,
  fixed,
  graphic,
  type GraphicProps,
  grow,
  type Op,
  open,
  rgba,
  text,
} from "../ops.ts";
import type { InputEvent } from "../input.ts";
import { assert as assertOps, validated } from "../validate.ts";

const CELL = { width: 10, height: 20 };
const BLUE = rgba(0, 0, 255);

const GRAPHICS: InputEvent[] = [
  { type: "capability", key: "kitty-graphics", value: true },
  { type: "capability", key: "cell-size", value: CELL },
];

interface Command {
  keys: Record<string, string>;
  payload: string;
  /** Zero-based cell the cursor was on. */
  column: number;
  row: number;
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function commands(bytes: Uint8Array): Command[] {
  let found: Command[] = [];
  let column = 0, row = 0;
  for (
    let [, r, c, control, payload] of decode(bytes).matchAll(
      /\x1b\[(\d+);(\d+)H|\x1b_G([^;\x1b]*);?([^\x1b]*)\x1b\\/g,
    )
  ) {
    if (control === undefined) {
      row = Number(r) - 1;
      column = Number(c) - 1;
    } else {
      let keys = Object.fromEntries(
        control.split(",").map((pair) => pair.split("=")),
      );
      found.push({ keys, payload, column, row });
    }
  }
  return found;
}

const withAction = (bytes: Uint8Array, action: string) =>
  commands(bytes).filter((c) => c.keys.a === action);

const uploads = (bytes: Uint8Array) =>
  withAction(bytes, "t").map((c) => Number(c.keys.i));

const deletions = (bytes: Uint8Array) =>
  withAction(bytes, "d").map((c) =>
    c.keys.d === "I" ? `image ${c.keys.i}` : `placement of ${c.keys.i}`
  );

/** Each placement as "source size at source position → screen position". */
function placements(bytes: Uint8Array, cell = CELL): string[] {
  return withAction(bytes, "p").map((c) => {
    let n = (key: string) => Number(c.keys[key] ?? 0);
    let x = c.column * cell.width + n("X");
    let y = c.row * cell.height + n("Y");
    return `${n("w")}x${n("h")} at ${n("x")},${n("y")} → ${x},${y}`;
  });
}

const depths = (bytes: Uint8Array) =>
  withAction(bytes, "p").map((c) => {
    let z = Number(c.keys.z ?? 0);
    return z < -(2 ** 30) ? "below backgrounds" : z < 0 ? "below text" : "top";
  });

const errorTypes = (errors: { type: string }[]) => errors.map((e) => e.type);

const pixels = (width: number, height: number) =>
  new Uint8Array(width * height * 4).fill(255);

/** A box at a cell position, holding `children`. */
function box(
  [x, y, width, height]: [number, number, number, number],
  children: Op[],
  props: Parameters<typeof open>[1] = {},
): Op[] {
  return [
    open("", {
      ...props,
      layout: { width: fixed(width), height: fixed(height) },
      floating: { x, y, attachTo: "root" },
    }),
    ...children,
    close(),
  ];
}

describe("graphics", () => {
  let term: Term;
  let asset: Asset;

  beforeEach(async () => {
    term = await createTerm({ width: 20, height: 10 });
    term.update(GRAPHICS);
    asset = term.addAsset({ width: 30, height: 30, pixels: pixels(30, 30) });
    term.render([]);
  });

  let draw = (
    props: Omit<GraphicProps, "asset"> = {},
    at: [number, number, number, number] = [0, 0, 10, 5],
  ) => term.render(box(at, [graphic({ asset, ...props })]));

  describe("assets", () => {
    it("uploads an asset once, in the first render that draws it", () => {
      expect(uploads(term.render([]).output)).toEqual([]);
      expect(uploads(draw().output)).toEqual([asset.id]);
      expect(uploads(draw({ x: 1 }).output)).toEqual([]);
    });

    it("returns the size and a distinct id", () => {
      let other = term.addAsset({ width: 2, height: 1, pixels: pixels(2, 1) });
      expect(other.width).toBe(2);
      expect(other.height).toBe(1);
      expect(other.id).not.toBe(asset.id);
    });

    it("sends the rows in chunks of at most 4096 characters", () => {
      let size = 40;
      let bytes = Uint8Array.from(
        { length: size * size * 4 },
        (_, i) => (i * 7) % 251,
      );
      let big = term.addAsset({ width: size, height: size, pixels: bytes });
      let sent = commands(
        term.render(box([0, 0, 4, 4], [graphic({ asset: big })])).output,
      ).filter((c) => c.payload);

      expect(sent[0].keys).toMatchObject({
        a: "t",
        f: "32",
        s: "40",
        v: "40",
        q: "2",
      });
      expect(sent.length).toBeGreaterThan(1);
      expect(sent.map((c) => c.payload.length <= 4096)).not.toContain(false);
      expect(sent.map((c) => c.keys.m)).toEqual([
        ...sent.slice(1).map(() => "1"),
        "0",
      ]);
      let joined = atob(sent.map((c) => c.payload).join(""));
      expect(Uint8Array.from(joined, (c) => c.charCodeAt(0))).toEqual(bytes);
    });

    it("sends payloads of every length with the right padding", () => {
      for (let length of [1, 2, 3, 4]) {
        let bytes = Uint8Array.from({ length }, (_, i) => 250 + i);
        let png = term.addAsset({
          width: 4,
          height: 4,
          pixels: bytes,
          encoding: "png",
        });
        let out = term.render(box([0, 0, 4, 4], [graphic({ asset: png })]));
        expect(withAction(out.output, "t")[0].payload).toBe(
          btoa(String.fromCharCode(...bytes)),
        );
      }
    });

    it("names the encoding of deflated rows and PNG files", () => {
      let send = (encoding: "deflate" | "png") => {
        let encoded = term.addAsset({
          width: 8,
          height: 8,
          pixels: new Uint8Array([1, 2, 3]),
          encoding,
        });
        let out = term.render(box([0, 0, 4, 4], [graphic({ asset: encoded })]));
        return withAction(out.output, "t")[0].keys;
      };
      expect(send("deflate")).toMatchObject({ f: "32", o: "z" });
      let png = send("png");
      expect(png.f).toBe("100");
      expect(png.o).toBeUndefined();
    });

    it("copies the bytes it is given", () => {
      let bytes = pixels(1, 1);
      let one = term.addAsset({ width: 1, height: 1, pixels: bytes });
      bytes.fill(0);
      let out = term.render(box([0, 0, 1, 1], [graphic({ asset: one })]));
      expect(withAction(out.output, "t")[0].payload).toBe("/////w==");
    });

    it("deletes the image of a removed asset in the next render", () => {
      draw();
      term.removeAsset(asset);
      term.removeAsset(asset);
      expect(deletions(term.render([]).output)).toEqual([`image ${asset.id}`]);
      expect(decode(term.render([]).output)).toBe("");
    });

    it("emits nothing for an asset removed before it was drawn", () => {
      term.removeAsset(asset);
      expect(decode(term.render([]).output)).toBe("");
    });

    it("keeps other assets intact when one is removed", () => {
      let b = term.addAsset({
        width: 1,
        height: 1,
        pixels: new Uint8Array([1, 2, 3, 4]),
      });
      term.removeAsset(asset);
      let out = term.render(box([0, 0, 1, 1], [graphic({ asset: b })]));
      expect(withAction(out.output, "t")[0].payload).toBe("AQIDBA==");
    });

    it("rejects a size that is not a positive integer", () => {
      for (let width of [0, -1, 1.5, NaN, Infinity]) {
        expect(() =>
          term.addAsset({ width, height: 1, pixels: new Uint8Array(4) })
        ).toThrow(RangeError);
      }
    });

    it("rejects rows that do not match the size", () => {
      expect(() =>
        term.addAsset({ width: 2, height: 2, pixels: new Uint8Array(15) })
      ).toThrow(RangeError);
    });

    it("rejects pixels that are not bytes, and unknown encodings", () => {
      let bad = [
        { width: 1, height: 1, pixels: [255, 255, 255, 255] },
        { width: 1, height: 1, pixels: new Uint16Array(4) },
        { width: 1, height: 1, pixels: new Uint8Array(3), encoding: "rgba" },
        { width: 1, height: 1, pixels: new Uint8Array(3), encoding: "jpeg" },
      ];
      for (let bitmap of bad) {
        expect(() => term.addAsset(bitmap as never)).toThrow(TypeError);
      }
    });

    it("rejects an assetBytes that is not a 32-bit size", async () => {
      for (let assetBytes of [-1, 0.5, NaN, Infinity, 2 ** 32]) {
        let error = await createTerm({ width: 2, height: 2, assetBytes })
          .then(() => undefined, (e) => e);
        expect(error).toBeInstanceOf(RangeError);
      }
    });

    it("ignores a handle it did not issue", () => {
      term.removeAsset({ ...asset });
      expect(uploads(draw().output)).toEqual([asset.id]);
    });

    it("numbers assets from a random start", async () => {
      let first = async () => {
        let t = await createTerm({ width: 2, height: 2 });
        return t.addAsset({ width: 1, height: 1, pixels: pixels(1, 1) }).id;
      };
      let ids = await Promise.all([first(), first(), first()]);
      expect(new Set(ids).size).toBe(3);
      let next = term.addAsset({ width: 1, height: 1, pixels: pixels(1, 1) });
      expect(next.id).toBe(asset.id % 0xFFFFFFFF + 1);
    });

    it("writes ids past 2^31 unsigned", async () => {
      for (let tries = 0; tries < 64; tries++) {
        let t = await createTerm({ width: 2, height: 2 });
        t.update(GRAPHICS);
        let big = t.addAsset({ width: 1, height: 1, pixels: pixels(1, 1) });
        if (big.id <= 0x80000000) continue;
        let out = t.render(box([0, 0, 1, 1], [graphic({ asset: big })])).output;
        expect(uploads(out)).toEqual([big.id]);
        return;
      }
      throw new Error("no id past 2^31 in 64 Terms");
    });

    it("rejects bytes past assetBytes, and reuses removed space", async () => {
      let small = await createTerm({ width: 2, height: 2, assetBytes: 64 });
      let first = small.addAsset({ width: 4, height: 4, pixels: pixels(4, 4) });
      let one = { width: 1, height: 1, pixels: pixels(1, 1) };
      expect(() => small.addAsset(one)).toThrow(RangeError);
      small.removeAsset(first);
      expect(() => small.addAsset(one)).not.toThrow();
    });

    it("survives frames and resizes that grow the output and the grid", () => {
      let bytes = Uint8Array.from({ length: 4 * 64 * 64 }, (_, i) => i % 256);
      let late = term.addAsset({ width: 64, height: 64, pixels: bytes });
      let huge = term.addAsset({
        width: 500,
        height: 500,
        pixels: pixels(500, 500),
      });
      term.render(box([0, 0, 1, 1], [graphic({ asset: huge })]));
      term.update([{ type: "resize", width: 200, height: 80 }]);
      let out = term.render(box([0, 0, 1, 1], [graphic({ asset: late })]));
      let sent = commands(out.output).filter((c) => c.payload);
      let joined = atob(sent.map((c) => c.payload).join(""));
      expect(Uint8Array.from(joined, (c) => c.charCodeAt(0))).toEqual(bytes);
    });
  });

  describe("without slice", () => {
    it("draws the source once at the top left of the box", () => {
      expect(placements(draw({}, [2, 1, 10, 5]).output)).toEqual([
        "30x30 at 0,0 → 20,20",
      ]);
    });

    it("positions by device pixel", () => {
      expect(placements(draw({ x: 13, y: 25 }, [0, 0, 10, 5]).output)).toEqual([
        "30x30 at 0,0 → 13,25",
      ]);
    });

    it("shares a pixel edge across six clipped graphics in an inset row", () => {
      let cell = { width: 19, height: 20 };
      term.update([
        { type: "resize", width: 31, height: 4 },
        { type: "capability", key: "cell-size", value: cell },
      ]);
      let stripe = term.addAsset({
        width: 100,
        height: 20,
        pixels: pixels(100, 20),
      });
      let row = term.render(
        box(
          [4, 1, 23, 1],
          Array.from({ length: 6 }, (_, i) => [
            open("tile" + i, {
              layout: { width: grow(), height: fixed(1) },
              clip: { horizontal: true },
            }),
            graphic({ asset: stripe }),
            close(),
          ]).flat(),
        ),
      );
      expect(row.errors).toEqual([]);
      // The middle seam lies at 15.5 cells, or 294.5 pixels.
      expect(placements(row.output, cell)).toEqual([
        "73x20 at 0,0 → 76,20",
        "73x20 at 0,0 → 149,20",
        "73x20 at 0,0 → 222,20",
        "72x20 at 0,0 → 295,20",
        "73x20 at 0,0 → 367,20",
        "73x20 at 0,0 → 440,20",
      ]);
    });

    it("keeps adjacent images together as their heights grow", () => {
      let cell = { width: 10, height: 9 };
      term.update([
        { type: "resize", width: 2, height: 23 },
        { type: "capability", key: "cell-size", value: cell },
      ]);
      let stripe = term.addAsset({
        width: 10,
        height: 72,
        pixels: pixels(10, 72),
      });
      let column = (tall: boolean): Op[] => [
        open("column", {
          layout: {
            width: fixed(1),
            height: grow(),
            direction: "ttb",
            alignY: "center",
          },
        }),
        ...[0, 1, 2].flatMap((i) => [
          open("tile" + i, {
            layout: { width: fixed(1), height: tall ? grow() : fixed(5) },
            transition: {
              duration: 0.5,
              easing: "easeInOut",
              properties: ["height", "position"],
            },
          }),
          graphic({ asset: stripe }),
          close(),
        ]),
        close(),
      ];
      term.render(column(false));
      term.render(column(true), { deltaTime: 0.125 });
      let frame = term.render(column(true));
      expect(frame.errors).toEqual([]);
      expect(placements(frame.output, cell)).toEqual([
        // The first seam is at 79.5 px before it rounds to the layout grid.
        "10x47 at 0,0 → 0,32",
        "10x49 at 0,0 → 0,79",
        "10x48 at 0,0 → 0,128",
      ]);
    });

    it("leaves space for a neighbor still moving into place", () => {
      let row = (width: number) => [
        open("row", { layout: { direction: "ltr" } }),
        open("left", { layout: { width: fixed(width), height: fixed(1) } }),
        graphic({ asset }),
        close(),
        open("right", {
          layout: { width: fixed(2), height: fixed(1) },
          transition: { duration: 0.5, properties: ["position"] },
        }),
        graphic({ asset }),
        close(),
        close(),
      ];
      term.render(row(3));
      // The left image shrinks at once. The right image is still at x = 30.
      let frame = term.render(row(1), { deltaTime: 0.125 });
      expect(frame.errors).toEqual([]);
      expect(placements(frame.output)).toEqual(["10x20 at 0,0 → 0,0"]);
    });

    it("rounds the box's fractional edges to pixels", () => {
      expect(placements(draw({}, [1.25, 0.5, 10, 5]).output)).toEqual([
        "30x30 at 0,0 → 13,10",
      ]);
    });

    it("joins touching graphics at the same half-pixel edge", () => {
      // At 10 px per cell the seam is at 21.5 px. The first image must
      // end on the same pixel where Clay places its neighbor.
      let row = term.render([
        open("row", { layout: { direction: "ltr" } }),
        open("spacer", { layout: { width: fixed(1) } }),
        close(),
        open("left", { layout: { width: fixed(1.15), height: fixed(1) } }),
        graphic({ asset }),
        close(),
        open("right", { layout: { width: fixed(2), height: fixed(1) } }),
        graphic({ asset }),
        close(),
        close(),
      ]);
      expect(row.errors).toEqual([]);
      expect(placements(row.output)).toEqual([
        "12x20 at 0,0 → 10,0",
        "20x20 at 0,0 → 22,0",
      ]);
    });

    it("draws only the source rectangle", () => {
      let source = { x: 5, y: 6, width: 7, height: 8 };
      expect(placements(draw({ source }).output)).toEqual([
        "7x8 at 5,6 → 0,0",
      ]);
    });

    it("crops to the box", () => {
      expect(placements(draw({}, [0, 0, 2, 1]).output)).toEqual([
        "20x20 at 0,0 → 0,0",
      ]);
    });

    it("repeats to cover the box, cropping the last copies", () => {
      expect(placements(draw({ repeat: true }, [0, 0, 4, 2]).output)).toEqual([
        "30x30 at 0,0 → 0,0",
        "10x30 at 0,0 → 30,0",
        "30x10 at 0,0 → 0,30",
        "10x10 at 0,0 → 30,30",
      ]);
    });

    it("grows the box by the outset", () => {
      expect(
        placements(
          draw({ outset: { top: 1, right: 2, bottom: 3, left: 4 } }, [
            1,
            1,
            2,
            1,
          ]).output,
        ),
      ).toEqual(["26x24 at 0,0 → 6,19"]);
    });

    it("crops to the screen", () => {
      expect(placements(draw({ x: -8, y: -9 }).output)).toEqual([
        "22x21 at 8,9 → 0,0",
      ]);
      expect(placements(draw({}, [19, 9, 10, 5]).output)).toEqual([
        "10x20 at 0,0 → 190,180",
      ]);
    });

    it("never asks the terminal to scale or to move the cursor", () => {
      let [placement] = withAction(draw().output, "p");
      expect(placement.keys).toMatchObject({ C: "1", q: "2" });
      expect(placement.keys.c).toBeUndefined();
      expect(placement.keys.r).toBeUndefined();
    });
  });

  describe("with slice", () => {
    it("draws corners and edges without the middle", () => {
      // a 60x40 box around a 30x30 asset cut at 10
      expect(placements(draw({ slice: 10 }, [0, 0, 6, 2]).output).sort())
        .toEqual([
          "10x10 at 0,0 → 0,0",
          "10x10 at 0,10 → 0,10",
          "10x10 at 0,10 → 0,20",
          "10x10 at 0,20 → 0,30",
          "10x10 at 10,0 → 10,0",
          "10x10 at 10,0 → 20,0",
          "10x10 at 10,0 → 30,0",
          "10x10 at 10,0 → 40,0",
          "10x10 at 10,20 → 10,30",
          "10x10 at 10,20 → 20,30",
          "10x10 at 10,20 → 30,30",
          "10x10 at 10,20 → 40,30",
          "10x10 at 20,0 → 50,0",
          "10x10 at 20,10 → 50,10",
          "10x10 at 20,10 → 50,20",
          "10x10 at 20,20 → 50,30",
        ].sort());
    });

    it("crops the last copy of an edge", () => {
      let out = placements(
        draw({ slice: 10, outset: { top: 0, right: 5, bottom: 0, left: 0 } }, [
          0,
          0,
          3,
          2,
        ]).output,
      );
      expect(out.filter((p) => p.includes("at 10,0"))).toEqual([
        "10x10 at 10,0 → 10,0",
        "5x10 at 10,0 → 20,0",
      ]);
    });

    it("draws each edge once without repeat", () => {
      let out = draw({ slice: 10, repeat: false }, [0, 0, 6, 4]).output;
      expect(placements(out)).toHaveLength(8);
    });

    it("draws the middle with fill", () => {
      let out = placements(
        draw({ slice: 10, fill: true }, [0, 0, 4, 2]).output,
      );
      expect(out.filter((p) => p.includes("at 10,10"))).toEqual([
        "10x10 at 10,10 → 10,10",
        "10x10 at 10,10 → 20,10",
        "10x10 at 10,10 → 10,20",
        "10x10 at 10,10 → 20,20",
      ]);
    });

    it("takes a different inset for each side", () => {
      let slice = { top: 5, right: 6, bottom: 7, left: 8 };
      let out = placements(draw({ slice, repeat: false }).output);
      expect(out).toContain("8x5 at 0,0 → 0,0");
      expect(out).toContain("6x5 at 24,0 → 94,0");
      expect(out).toContain("8x7 at 0,23 → 0,93");
      expect(out).toContain("6x7 at 24,23 → 94,93");
    });

    it("crops corners on their inner sides when they do not fit", () => {
      // 10 wide for insets of 15 and 5; 20 tall for insets of 10 and 10
      let slice = { top: 10, right: 5, bottom: 10, left: 15 };
      expect(placements(draw({ slice }, [0, 0, 1, 1]).output).sort()).toEqual([
        "2x10 at 28,0 → 8,0",
        "2x10 at 28,20 → 8,10",
        "8x10 at 0,0 → 0,0",
        "8x10 at 0,20 → 0,10",
      ]);
    });
  });

  describe("layout", () => {
    let frame = (middle: Op[], available = true) => {
      let events = available ? GRAPHICS : [];
      return createTerm({ width: 12, height: 3 }).then((t) => {
        t.update(events);
        let a = t.addAsset({ width: 4, height: 4, pixels: pixels(4, 4) });
        let filled = middle.map((op) =>
          op.directive === graphic({ asset: a }).directive
            ? graphic({ asset: a })
            : op
        );
        let { output } = t.render([
          open("", { layout: { gap: 2 } }),
          text("a"),
          ...filled,
          text("b"),
          close(),
        ]);
        return print(
          decode(output).replace(/\x1b_G[^\x1b]*\x1b\\/g, ""),
          12,
          3,
        );
      });
    };

    it("takes no space and adds no gap", async () => {
      let g = graphic({ asset });
      expect(await frame([g, g])).toBe(await frame([]));
      expect(await frame([g, g], false)).toBe(await frame([]));
    });

    it("is not under the pointer", () => {
      let { info } = term.render([
        open("card", { layout: { width: fixed(3), height: fixed(2) } }),
        graphic({ asset, outset: 20 }),
        close(),
      ]);
      expect(info.at(1, 1)).toEqual(["card"]);
      expect(info.at(4, 1)).toEqual([]);
    });

    it("draws in the viewport outside any element", () => {
      expect(
        placements(term.render([graphic({ asset, x: 4 })]).output),
      ).toEqual(["30x30 at 0,0 → 4,0"]);
    });

    it("is drawn again by a replay of its element", () => {
      let ops = [
        open("card", { layout: { width: fixed(3), height: fixed(2) } }),
        graphic({ asset }),
        text("x"),
        close(),
      ];
      let { info } = term.render(ops);
      let { replay } = info.get("card")!;
      expect(decode(term.render([replay]).output)).toBe("");
    });
  });

  describe("clipping", () => {
    let clipped = (props: Omit<GraphicProps, "asset">) =>
      placements(
        term.render(
          box([2, 1, 4, 2], [
            open("", { layout: { width: fixed(4), height: fixed(2) } }),
            graphic({ asset, ...props }),
            close(),
          ], { clip: { horizontal: true, vertical: true } }),
        ).output,
      );

    it("crops on every side of the clip region", () => {
      expect(clipped({ x: -5, y: -6, outset: 30 })).toEqual([]);
      expect(clipped({ x: 25, y: 26, outset: 30 })).toEqual([
        "25x26 at 5,4 → 20,20",
      ]);
      expect(clipped({ x: 22, y: 23 })).toEqual(["18x17 at 0,0 → 42,43"]);
    });

    for (let nested of [false, true]) {
      let target = nested ? "nested clip" : "image";
      it(`scrolls both edges of the ${target} by the same offset`, () => {
        let out = term.render([
          open("viewport", {
            layout: { width: fixed(3), height: fixed(1) },
            clip: { horizontal: true, offset: { x: 1 } },
          }),
          open("tile", {
            layout: { width: fixed(2), height: fixed(1) },
            clip: nested ? { horizontal: true } : undefined,
          }),
          graphic({
            asset,
            outset: nested ? { top: 0, right: 10, bottom: 0, left: 0 } : 0,
          }),
          close(),
          open("next", { layout: { width: fixed(2), height: fixed(1) } }),
          close(),
          close(),
        ]);
        expect(placements(out.output)).toEqual(["10x20 at 10,0 → 0,0"]);
      });
    }

    it("clips at pixels, not at whole cells", () => {
      let out = term.render(
        box([0.5, 0.5, 2, 1], [graphic({ asset })], {
          clip: { horizontal: true, vertical: true },
        }),
      );
      expect(placements(out.output)).toEqual(["20x20 at 0,0 → 5,10"]);
    });

    it("crops only on the axes the clip region selects", () => {
      let out = term.render(
        box([1, 1, 1, 1], [graphic({ asset, outset: 5 })], {
          clip: { vertical: true },
        }),
      );
      expect(placements(out.output)).toEqual(["20x20 at 0,5 → 5,20"]);
    });

    it("does not let an element's outset escape its own clip", () => {
      let out = term.render(
        box([1, 1, 1, 1], [graphic({ asset, outset: 5 })], {
          clip: { horizontal: true, vertical: true },
        }),
      );
      expect(placements(out.output)).toEqual(["10x20 at 5,5 → 10,20"]);
    });

    it("ends with the clipping element", () => {
      let out = term.render([
        ...box([0, 0, 1, 1], [text("a")], {
          clip: { horizontal: true, vertical: true },
        }),
        ...box([1, 0, 3, 2], [graphic({ asset })]),
      ]);
      expect(placements(out.output)).toEqual(["30x30 at 0,0 → 10,0"]);
    });
  });

  describe("paint order", () => {
    let at: [number, number, number, number] = [0, 0, 3, 2];
    let layers = (...ops: Op[][]) => term.render(ops.flat()).output;
    let image = () => box(at, [graphic({ asset, repeat: true })]);

    it("goes below backgrounds when nothing is under it", () => {
      expect(depths(draw().output)).toEqual(["below backgrounds"]);
    });

    it("goes over a background painted before it", () => {
      let out = layers(box(at, [], { bg: BLUE }), image());
      expect(depths(out)).toEqual(["below text", "below text"]);
    });

    it("goes over the background of its own element", () => {
      let out = layers(box(at, [graphic({ asset })], { bg: BLUE }));
      expect(depths(out)).toEqual(["below text"]);
    });

    it("goes over a glyph painted before it", () => {
      let out = layers(box(at, [text("hi"), graphic({ asset })]));
      expect(depths(out)).toEqual(["top"]);
    });

    it("goes over the second column of a wide glyph", () => {
      let out = layers(
        box([0, 0, 2, 1], [text("中")]),
        box([1, 0, 1, 1], [graphic({ asset })]),
      );
      expect(depths(out)).toEqual(["top"]);
    });

    it("stays whole under later glyphs without a background", () => {
      let out = layers(image(), box(at, [text("hi")]));
      expect(placements(out)).toEqual([
        "30x30 at 0,0 → 0,0",
        "30x10 at 0,0 → 0,30",
      ]);
      expect(depths(out)).toEqual(["below backgrounds", "below backgrounds"]);
    });

    it("needs no hole under a later colored background", () => {
      let out = layers(image(), box([1, 0, 1, 1], [], { bg: BLUE }));
      expect(placements(out)).toHaveLength(2);
      expect(depths(out)).toEqual(["below backgrounds", "below backgrounds"]);
    });

    it("cuts a hole for a later default background", () => {
      let out = layers(
        box(at, [graphic({ asset })]),
        box([1, 0, 1, 1], [], { bg: "Canvas" }),
      );
      expect(placements(out).sort()).toEqual([
        "10x20 at 0,0 → 0,0",
        "10x20 at 20,0 → 20,0",
        "30x10 at 0,20 → 0,20",
      ]);
    });

    it("cuts a hole for a background that matches the terminal's", () => {
      term.update([{
        type: "capability",
        key: "background-color",
        value: { r: 0, g: 0, b: 255 },
      }]);
      let out = layers(
        box([0, 0, 2, 1], [graphic({ asset })]),
        box([1, 0, 1, 1], [], { bg: BLUE }),
      );
      expect(placements(out)).toEqual(["10x20 at 0,0 → 0,0"]);
    });

    it("cuts a hole for a later background when it is over one", () => {
      let out = layers(
        box([0, 0, 2, 1], [graphic({ asset })], { bg: BLUE }),
        box([1, 0, 1, 1], [], { bg: rgba(255, 0, 0) }),
      );
      expect(placements(out)).toEqual(["10x20 at 0,0 → 0,0"]);
    });

    it("cuts a hole for a later translucent background", () => {
      let out = layers(
        box([0, 0, 2, 1], [graphic({ asset })], { bg: BLUE }),
        box([1, 0, 1, 1], [], { bg: rgba(255, 0, 0, 64) }),
      );
      expect(placements(out)).toEqual(["10x20 at 0,0 → 0,0"]);
      expect(decode(out)).toContain("\x1b[48;5;");
    });

    it("stays whole under a later background too faint to blend", () => {
      for (let bg of [rgba(255, 0, 0, 0), rgba(255, 0, 0, 64)]) {
        term.render([]);
        let out = layers(
          box([0, 0, 2, 1], [graphic({ asset })], { bg: "-ansi-blue" }),
          box([1, 0, 1, 1], [], { bg }),
        );
        expect(depths(out)).toEqual(["below text"]);
      }
    });

    it("cuts a hole for a later glyph when it is over one", () => {
      let out = layers(
        box([0, 0, 2, 1], [text("ab"), graphic({ asset })]),
        box([1, 0, 1, 1], [text("c")]),
      );
      expect(placements(out)).toEqual(["10x20 at 0,0 → 0,0"]);
    });

    it("draws nothing that later content covers completely", () => {
      let out = layers(
        box([0, 0, 2, 1], [graphic({ asset })], { bg: BLUE }),
        box([0, 0, 2, 1], [], { bg: rgba(255, 0, 0) }),
      );
      expect(placements(out)).toEqual([]);
      expect(uploads(out)).toEqual([]);
    });

    it("stacks overlapping graphics in directive order", () => {
      let other = term.addAsset({ width: 5, height: 5, pixels: pixels(5, 5) });
      let order = (first: Asset, second: Asset) =>
        withAction(
          layers(
            box(at, [graphic({ asset: first }), graphic({ asset: second })]),
          ),
          "p",
        )
          .sort((a, b) => Number(a.keys.z) - Number(b.keys.z))
          .map((c) => Number(c.keys.i));
      expect(order(asset, other)).toEqual([asset.id, other.id]);
      expect(order(other, asset)).toEqual([other.id, asset.id]);
    });

    it("keeps a later graphic over one that is over a glyph", () => {
      let out = layers(
        box([0, 0, 3, 2], [text("a"), graphic({ asset })]),
        box([1, 0, 1, 1], [graphic({ asset })]),
      );
      expect(depths(out)).toEqual(["top", "top"]);
      let [under, over] = withAction(out, "p").map((c) => Number(c.keys.z));
      expect(over).toBeGreaterThan(under);
    });

    it("paints between the siblings around it", () => {
      let before = layers(
        box([0, 0, 3, 1], [graphic({ asset }), text("a")]),
      );
      expect(depths(before)).toEqual(["below backgrounds"]);
      let after = layers(box([0, 0, 3, 1], [text("a"), graphic({ asset })]));
      expect(depths(after)).toEqual(["top"]);
    });

    it("paints under its element's border", () => {
      let out = layers(
        box([0, 0, 3, 3], [graphic({ asset })], {
          border: { color: BLUE, left: 1, right: 1, top: 1, bottom: 1 },
        }),
      );
      expect(depths(out)).toEqual(["below backgrounds"]);
    });
  });

  describe("frames", () => {
    it("emits nothing for an unchanged frame", () => {
      draw({ slice: 10 });
      expect(decode(draw({ slice: 10 }).output)).toBe("");
    });

    it("replaces a moved placement in place", () => {
      let [before] = withAction(draw().output, "p");
      let moved = draw({ x: 1 }).output;
      let [after] = withAction(moved, "p");
      expect(after.keys.p).toBe(before.keys.p);
      expect(commands(moved)).toHaveLength(1);
    });

    it("leaves the pieces that did not change alone", () => {
      draw({ slice: 10 }, [0, 0, 6, 2]);
      let outset = { top: 0, right: 1, bottom: 0, left: 0 };
      let grown = draw({ slice: 10, outset }, [0, 0, 6, 2]).output;
      expect(withAction(grown, "p")).toHaveLength(6);
      expect(deletions(grown)).toEqual([]);
    });

    it("gives every live placement of an asset its own id", () => {
      let out = draw({ slice: 10 }).output;
      let ids = withAction(out, "p").map((c) => c.keys.p);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).not.toContain("0");
    });

    it("deletes placements it stops drawing, and keeps the image", () => {
      draw();
      expect(deletions(term.render([]).output)).toEqual([
        `placement of ${asset.id}`,
      ]);
      expect(uploads(draw().output)).toEqual([]);
    });

    it("orders uploads, cells, placements and deletions", () => {
      let next = term.addAsset({ width: 4, height: 4, pixels: pixels(4, 4) });
      draw();
      term.removeAsset(asset);
      let out = decode(
        term.render(box([0, 0, 4, 1], [graphic({ asset: next }), text("hi")]))
          .output,
      );
      let order = [
        out.indexOf("\x1b_Ga=t"),
        out.indexOf("h"),
        out.indexOf("\x1b_Ga=p"),
        out.indexOf("\x1b_Ga=d"),
      ];
      expect(order).not.toContain(-1);
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it("suppresses every reply", () => {
      let out = [draw().output, term.render([]).output].map((b) => commands(b));
      expect(out.flat().map((c) => c.keys.q)).toEqual(
        out.flat().map(() => "2"),
      );
    });

    it("stays inside the synchronized update", () => {
      term.update([{ type: "capability", key: "sync-output", value: true }]);
      let out = decode(draw().output);
      expect(out.startsWith("\x1b[?2026h")).toBe(true);
      expect(out.endsWith("\x1b[?2026l")).toBe(true);
      expect(decode(draw().output)).toBe("");
    });

    it("leaves the cursor on a declared caret", () => {
      let out = decode(
        term.render(
          box([0, 0, 4, 1], [graphic({ asset }), text("ab", { caret: 1 })]),
        ).output,
      );
      expect(out.endsWith("\x1b[1;2H\x1b[?25h")).toBe(true);
    });
  });

  describe("resize and capabilities", () => {
    it("draws every placement again after a resize", () => {
      draw();
      term.update([{ type: "resize", width: 30, height: 12 }]);
      let out = draw().output;
      expect(placements(out)).toEqual(["30x30 at 0,0 → 0,0"]);
      expect(uploads(out)).toEqual([]);
    });

    it("removes what a resized frame does not draw", () => {
      draw();
      term.update([{ type: "resize", width: 30, height: 12 }]);
      expect(deletions(term.render([]).output)).toEqual([
        `placement of ${asset.id}`,
      ]);
    });

    it("follows a change of cell size", () => {
      draw({ repeat: true }, [0, 0, 3, 1]);
      term.update([{
        type: "capability",
        key: "cell-size",
        value: { width: 12, height: 24 },
      }]);
      let out = draw({ repeat: true }, [0, 0, 3, 1]).output;
      expect(withAction(out, "p").map((c) => [c.keys.w, c.keys.h])).toEqual([
        ["30", "24"],
        ["6", "24"],
      ]);
    });

    it("draws nothing until graphics are available", async () => {
      let plain = await createTerm({ width: 20, height: 10 });
      let a = plain.addAsset({ width: 4, height: 4, pixels: pixels(4, 4) });
      let ops = box([0, 0, 4, 4], [graphic({ asset: a })]);
      expect(commands(plain.render(ops).output)).toEqual([]);
      plain.update([GRAPHICS[0]]);
      expect(commands(plain.render(ops).output)).toEqual([]);
      plain.update([GRAPHICS[1]]);
      expect(uploads(plain.render(ops).output)).toEqual([a.id]);
    });

    it("deletes images when graphics go away, and uploads them again", () => {
      draw();
      let set = (value: boolean) =>
        term.update([{ type: "capability", key: "kitty-graphics", value }]);
      set(false);
      let gone = draw().output;
      expect(deletions(gone)).toEqual([`image ${asset.id}`]);
      expect(placements(gone)).toEqual([]);
      set(true);
      let back = draw().output;
      expect(uploads(back)).toEqual([asset.id]);
      expect(placements(back)).toHaveLength(1);
    });

    it("leaves graphics alone in line mode", () => {
      draw();
      let ops = box([0, 0, 10, 5], [graphic({ asset, x: 3 })]);
      expect(commands(term.render(ops, { mode: "line" }).output)).toEqual([]);
      expect(placements(term.render(ops).output)).toEqual([
        "30x30 at 0,0 → 3,0",
      ]);
      expect(deletions(term.render([]).output)).toEqual([
        `placement of ${asset.id}`,
      ]);
    });
  });

  describe("limits", () => {
    it("drops a graphic whose pieces do not all fit", () => {
      let dot = term.addAsset({ width: 1, height: 1, pixels: pixels(1, 1) });
      let result = term.render([
        ...box([0, 0, 10, 5], [graphic({ asset: dot, repeat: true })]),
        ...box([0, 0, 10, 5], [graphic({ asset })]),
      ]);
      expect(errorTypes(result.errors)).toEqual(["GRAPHICS_CAPACITY"]);
      expect(uploads(result.output)).toEqual([asset.id]);
      expect(placements(result.output)).toHaveLength(1);
    });

    it("draws exactly 1024 placements", () => {
      let tile = term.addAsset({ width: 5, height: 5, pixels: pixels(5, 5) });
      let ops = (right: number) =>
        box([0, 0, 16, 8], [
          graphic({
            asset: tile,
            repeat: true,
            outset: { top: 0, right, bottom: 0, left: 0 },
          }),
        ]);
      let full = term.render(ops(0));
      expect(full.errors).toEqual([]);
      expect(placements(full.output)).toHaveLength(1024);
      expect(errorTypes(term.render(ops(1)).errors)).toEqual([
        "GRAPHICS_CAPACITY",
      ]);
    });

    it("does not draw a source or slice outside the stored asset", () => {
      let forged = { id: asset.id, width: 1000, height: 1000 };
      for (
        let props of [
          { source: { x: 500, y: 500, width: 40, height: 40 } },
          { source: { x: 0, y: 0, width: 30, height: 30 }, slice: 20 },
        ]
      ) {
        let result = term.render(
          box([0, 0, 10, 5], [graphic({ asset: forged, ...props })]),
        );
        expect(errorTypes(result.errors)).toEqual(["GRAPHICS_ASSET"]);
        expect(placements(result.output)).toEqual([]);
      }
    });

    it("clamps offsets and outsets to 2^24", () => {
      let max = 2 ** 24;
      let wide = (x: number, side: number) =>
        placements(
          term.render(box([0, 0, 4, 2], [
            graphic({
              asset,
              repeat: true,
              x,
              outset: { top: 0, right: side, bottom: 0, left: side },
            }),
          ])).output,
        );
      let clamped = wide(-max, max);
      expect(clamped.length).toBeGreaterThan(0);
      term.render([]);
      expect(wide(-(2 ** 31), 2 ** 31 - 1)).toEqual(clamped);
    });

    it("skips a graphic that a replay cuts short", () => {
      term.render([graphic({ asset })]);
      let result = term.render([{ directive: 0x05, offset: 0, length: 4 }]);
      expect(result.errors).toEqual([]);
      expect(placements(result.output)).toEqual([]);
    });

    it("reports a removed asset and draws the rest", () => {
      let gone = term.addAsset({ width: 1, height: 1, pixels: pixels(1, 1) });
      term.removeAsset(gone);
      let result = term.render(
        box([0, 0, 3, 3], [graphic({ asset: gone }), graphic({ asset })]),
      );
      expect(errorTypes(result.errors)).toEqual(["GRAPHICS_ASSET"]);
      expect(placements(result.output)).toHaveLength(1);
    });

    describe("in the terminal", () => {
      // 48 MiB decoded each, so two fit in 128 MiB and three do not
      let big = () =>
        term.addAsset({
          width: 4096,
          height: 3072,
          pixels: new Uint8Array([0]),
          encoding: "png",
        });
      let show = (...assets: Asset[]) =>
        term.render(
          box([0, 0, 2, 2], assets.map((asset) => graphic({ asset }))),
        );

      it("deletes the least recently drawn image", () => {
        let [a, b, c] = [big(), big(), big()];
        show(a);
        show(b);
        show(a);
        let out = show(c).output;
        expect(uploads(out)).toEqual([c.id]);
        expect(deletions(out)).toContain(`image ${b.id}`);
        expect(deletions(out)).not.toContain(`image ${a.id}`);
        expect(uploads(show(b).output)).toEqual([b.id]);
      });

      it("drops a graphic that cannot fit beside what is drawn", () => {
        let [a, b, c] = [big(), big(), big()];
        let result = show(a, b, c);
        expect(errorTypes(result.errors)).toEqual(["GRAPHICS_CAPACITY"]);
        expect(uploads(result.output)).toEqual([a.id, b.id]);
      });
    });
  });

  describe("validation", () => {
    let check = (props: Record<string, unknown>) => () =>
      assertOps([
        open(""),
        graphic({ asset, ...props } as GraphicProps),
        close(),
      ]);

    it("accepts every property", () => {
      expect(check({
        source: { x: 1, y: 2, width: 29, height: 28 },
        slice: { top: 1, right: 2, bottom: 3, left: 4 },
        fill: true,
        repeat: false,
        x: -3,
        y: 4,
        outset: 5,
      })).not.toThrow();
    });

    it("rejects a source or slice that reaches outside the asset", () => {
      let source = { x: 1, y: 0, width: 30, height: 30 };
      expect(check({ source })).toThrow(TypeError);
      expect(check({ slice: 16 })).toThrow(TypeError);
      expect(check({
        source: { x: 0, y: 0, width: 10, height: 10 },
        slice: { top: 0, right: 5, bottom: 0, left: 6 },
      })).toThrow(TypeError);
    });

    it("rejects lengths that are not whole pixels", () => {
      expect(check({ x: 0.5 })).toThrow(TypeError);
      expect(check({ outset: 0.5 })).toThrow(TypeError);
      expect(check({ slice: -1 })).toThrow(TypeError);
    });

    it("rejects offsets and outsets past 2^24", () => {
      let max = 2 ** 24;
      expect(check({ x: -max, y: max, outset: max })).not.toThrow();
      expect(check({ x: max + 1 })).toThrow(TypeError);
      expect(check({ y: -max - 1 })).toThrow(TypeError);
      expect(check({ outset: { top: 0, right: max + 1, bottom: 0, left: 0 } }))
        .toThrow(TypeError);
    });

    it("rejects an asset from another Term", async () => {
      let other = await createTerm({ width: 2, height: 2 });
      let theirs = other.addAsset({
        width: 1,
        height: 1,
        pixels: pixels(1, 1),
      });
      let checked = validated(validated(term));
      let ops = box([0, 0, 1, 1], [graphic({ asset: theirs })]);
      expect(() => checked.render(ops)).toThrow(TypeError);
      let ours = checked.addAsset({
        width: 1,
        height: 1,
        pixels: pixels(1, 1),
      });
      expect(() =>
        checked.render(box([0, 0, 1, 1], [graphic({ asset: ours })]))
      )
        .not.toThrow();
    });

    it("passes assets through a validated term", () => {
      let checked = validated(term);
      let a = checked.addAsset({ width: 2, height: 2, pixels: pixels(2, 2) });
      let ops = box([0, 0, 2, 2], [graphic({ asset: a })]);
      expect(uploads(checked.render(ops).output)).toEqual([a.id]);
      checked.removeAsset(a);
      expect(errorTypes(checked.render(ops).errors)).toEqual([
        "GRAPHICS_ASSET",
      ]);
    });
  });
});
