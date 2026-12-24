// deno-lint-ignore-file no-control-regex
import { beforeEach, describe, expect, it } from "./suite.ts";
import { createTerm, type Term } from "../term.ts";
import type { InputEvent } from "../input.ts";
import { close, fixed, grow, type Op, open, rgba, text } from "../ops.ts";
import { print } from "./print.ts";
import { TRUECOLOR_INFO, trueColorDetect } from "./caps.ts";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const trim = (s: string) => s.split("\n").map((l) => l.trimEnd()).join("\n");

describe("term", () => {
  let term: Term;

  beforeEach(async () => {
    term = await createTerm({ width: 40, height: 10 });
  });

  it("renders hello world", () => {
    let out = print(
      decode(
        term.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("Hello, World!"),
          close(),
        ]).output,
      ),
      40,
      10,
    );

    expect(out).toContain("Hello, World!");
  });

  it("text inherits parent background", async () => {
    // Truecolor evidence selects the truecolor tier (color-encoding-spec
    // §5); this test pins truecolor background bytes.
    let local = await createTerm({
      width: 40,
      height: 10,
      terminfo: TRUECOLOR_INFO,
    });
    let ansi = decode(
      local.render([
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
          bg: rgba(255, 0, 0),
        }),
        text("hi"),
        close(),
      ]).output,
    );

    // The SGR active when "h" is emitted should include the parent's red
    // background, not the terminal default.
    let before = ansi.slice(0, ansi.indexOf("h"));
    expect(before).toContain("\x1b[48;2;255;0;0");
  });

  it("renders borders and padding", () => {
    let out = print(
      decode(
        term.render([
          open("box", {
            layout: {
              width: grow(),
              height: grow(),
              padding: { left: 5, top: 5 },
              direction: "ttb",
            },
            border: {
              color: rgba(0, 255, 0),
              left: 1,
              right: 1,
              top: 1,
              bottom: 1,
            },
            cornerRadius: { tl: 1, tr: 1, bl: 1, br: 1 },
          }),
          text("padded"),
          close(),
        ]).output,
      ),
      40,
      10,
    );

    expect(out).toEqual(`
╭──────────────────────────────────────╮
│                                      │
│                                      │
│                                      │
│                                      │
│                                      │
│     padded                           │
│                                      │
│                                      │
╰──────────────────────────────────────╯`.trim());
  });

  describe("line mode", () => {
    let box = (msg: string) => [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("box", {
        layout: {
          width: grow(),
          height: grow(),
          direction: "ttb",
        },
        border: {
          color: rgba(255, 255, 255),
          left: 1,
          right: 1,
          top: 1,
          bottom: 1,
        },
      }),
      text(msg),
      close(),
      close(),
    ];

    it("renders with newlines instead of CUP sequences", async () => {
      let term = await createTerm({ width: 20, height: 5 });

      let out = decode(
        term.render(box("hello world"), { mode: "line" }).output,
      );

      expect(out).not.toMatch(/\x1b\[\d+;\d+H/);
      expect(out.split("\n").length).toBe(5);
      expect(trim(print(out, 20, 5))).toEqual(`
┌──────────────────┐
│hello world       │
│                  │
│                  │
└──────────────────┘`.trim());
    });

    it("primes front buffer for subsequent diff render", async () => {
      let term = await createTerm({ width: 20, height: 5 });

      let first = decode(
        term.render(box("hello world"), { mode: "line" }).output,
      );
      let second = decode(term.render(box("goodbye")).output);

      expect(trim(print(first + second, 20, 5))).toEqual(`
┌──────────────────┐
│goodbye           │
│                  │
│                  │
└──────────────────┘`.trim());

      expect(second.length).toBeLessThan(first.length);
    });
  });

  describe("info", () => {
    it("returns bounds for named elements", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      let result = term.render([
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
        }),
        open("child", {
          layout: { width: fixed(20), height: fixed(5) },
        }),
        close(),
        close(),
      ]);

      let root = result.info.get("root");
      expect(root).toBeDefined();
      expect(root!.bounds).toEqual({ x: 0, y: 0, width: 40, height: 10 });

      let child = result.info.get("child");
      expect(child).toBeDefined();
      expect(child!.bounds).toEqual({ x: 0, y: 0, width: 20, height: 5 });
    });

    it("returns undefined for unknown ids", async () => {
      let term = await createTerm({ width: 20, height: 5 });
      term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        close(),
      ]);

      let result = term.render([
        open("root", { layout: { width: grow(), height: grow() } }),
        close(),
      ]);

      expect(result.info.get("nonexistent")).toBeUndefined();
      expect(result.info.get("")).toBeUndefined();
    });

    it("finds only rendered elements when ids disappear and return after empty frames", async () => {
      let term = await createTerm({ width: 8, height: 1 });
      // These distinct Clay string hashes (308121343 and 573026047) share
      // bucket 3839 in the 8192-bucket element index, exercising colliding IDs.
      let a = "item-20";
      let b = "item-73";
      let cases: [string[], string][] = [
        [[a, b], "A  B"],
        [[b, a], "B  A"],
        [[a], "A"],
        [[], ""],
        [[b], "B"],
        [[], ""],
        [[a, b], "A  B"],
        [[b, a], "B  A"],
      ];

      for (let [ids, expected] of cases) {
        let ops = ids.length
          ? [
            open("root", {
              layout: { width: grow(), height: grow(), direction: "ltr" },
            }),
            ...ids.flatMap((id) => [
              open(id, { layout: { width: fixed(3), height: fixed(1) } }),
              text(id === a ? "A" : "B"),
              close(),
            ]),
            close(),
          ]
          : [];
        let result = term.render(ops, { mode: "line" });
        expect(trim(print(decode(result.output), 8, 1))).toEqual(expected);
        for (let id of [a, b]) {
          let position = ids.indexOf(id);
          if (position === -1) {
            expect(result.info.get(id)).toBeUndefined();
          } else {
            expect(result.info.get(id)?.bounds).toEqual({
              x: position * 3,
              y: 0,
              width: 3,
              height: 1,
            });
          }
        }
        if (!ids.length) expect(result.info.get("root")).toBeUndefined();
        expect(result.errors).toEqual([]);
      }
    });

    it("looks up fresh bounds for reused ids after changing layout and resizing", async () => {
      let term = await createTerm({ width: 12, height: 3 });
      let frame = (left: number, top: number) => [
        open("root", {
          layout: {
            width: grow(),
            height: grow(),
            padding: { left, top },
          },
        }),
        open("child", { layout: { width: grow(), height: grow() } }),
        text("X"),
        close(),
        close(),
      ];

      for (let i = 0; i < 4; i++) {
        let shifted = i % 2 === 1;
        let result = term.render(shifted ? frame(3, 1) : frame(1, 0), {
          mode: "line",
        });
        expect(trim(print(decode(result.output), 12, 3))).toEqual(
          shifted ? "\n   X\n" : " X\n\n",
        );
        expect(result.info.get("missing-id:".repeat(80))).toBeUndefined();
        expect(result.info.get("child")?.bounds).toEqual(
          shifted
            ? { x: 3, y: 1, width: 9, height: 2 }
            : { x: 1, y: 0, width: 11, height: 3 },
        );
      }

      term.update([{ type: "resize", width: 20, height: 4 }]);
      let result = term.render(frame(2, 1), { mode: "line" });
      expect(trim(print(decode(result.output), 20, 4))).toEqual("\n  X\n\n");
      expect(result.info.get("missing-id:".repeat(80))).toBeUndefined();
      expect(result.info.get("child")?.bounds).toEqual({
        x: 2,
        y: 1,
        width: 18,
        height: 3,
      });
      expect(result.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 20,
        height: 4,
      });
    });

    it("keeps metadata and pointer ids intact across lookups and changing frames", async () => {
      let term = await createTerm({ width: 8, height: 1 });
      let previousId: string | undefined;
      let firstEvents;
      for (let i = 0; i < 4; i++) {
        let id = `item:α:${i}`;
        let result = term.render([
          open("root:metadata", {
            layout: { width: grow(), height: grow() },
          }),
          open(id, { layout: { width: fixed(4), height: fixed(1) } }),
          text(`row${i}`),
          close(),
          close(),
        ], { pointer: { x: 1, y: 0, down: false }, mode: "line" });

        expect(trim(print(decode(result.output), 8, 1))).toEqual(`row${i}`);
        expect(result.info.get("missing-id:".repeat(80))).toBeUndefined();
        expect(result.info.get("root:metadata")?.bounds).toEqual({
          x: 0,
          y: 0,
          width: 8,
          height: 1,
        });
        expect(result.info.get(id)?.bounds).toEqual({
          x: 0,
          y: 0,
          width: 4,
          height: 1,
        });
        expect(result.info.get("")).toBeUndefined();
        expect(result.info.get(id)?.bounds.width).toBe(4);
        expect(result.events).toContainEqual({ type: "pointerenter", id });
        if (previousId) {
          expect(result.info.get(previousId)).toBeUndefined();
          expect(result.events).toContainEqual({
            type: "pointerleave",
            id: previousId,
          });
        } else {
          firstEvents = result.events;
        }
        previousId = id;
      }
      expect(firstEvents).toContainEqual({
        type: "pointerenter",
        id: "root:metadata",
      });
      expect(firstEvents).toContainEqual({
        type: "pointerenter",
        id: "item:α:0",
      });
    });
  });

  it("renders a floating frame with structured attach points", () => {
    let out = print(
      decode(
        term.render([
          open("root", {
            layout: { width: fixed(40), height: fixed(10), direction: "ttb" },
          }),
          open("frame", {
            layout: {
              width: fixed(12),
              height: fixed(5),
              direction: "ttb",
            },
            border: {
              color: rgba(255, 255, 255),
              left: 1,
              right: 1,
              top: 1,
              bottom: 1,
            },
            floating: {
              x: 3,
              y: 1,
              attachTo: "root",
              attachPoints: {
                element: "center-center",
                parent: "center-center",
              },
            },
          }),
          text("box"),
          close(),
          close(),
        ]).output,
      ),
      40,
      10,
    );

    expect(out).toContain("│box       │");
    expect(out).toContain("┌──────────┐");
  });

  describe("replay", () => {
    it("renews a complete styled, clipped tree and then replays a descendant", async () => {
      let direct = await createTerm({ width: 12, height: 4 });
      let cached = await createTerm({ width: 12, height: 4 });
      let leafId = "leaf:" + "long-id-".repeat(40);
      let leaf = [
        open(leafId, { layout: { width: fixed(8), height: fixed(1) } }),
        text("ABCDEFGH", { color: rgba(255, 200, 0), attrs: 1 }),
        close(),
      ];
      let ops = [
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
          bg: rgba(0, 0, 128),
        }),
        open("panel", {
          layout: { width: fixed(8), height: fixed(3), direction: "ttb" },
          border: {
            color: rgba(255, 255, 255),
            left: 1,
            right: 1,
            top: 1,
            bottom: 1,
          },
        }),
        open("clip", {
          layout: { width: fixed(4), height: fixed(1) },
          clip: { horizontal: true, vertical: true },
        }),
        ...leaf,
        close(),
        close(),
        text("tail"),
        close(),
      ];
      direct.render(ops);
      let previous = cached.render(ops);
      let expectedGrid = "┌──────┐\n│ABCD  │\n└──────┘\ntail";
      expect(trim(print(decode(previous.output), 12, 4))).toEqual(expectedGrid);

      for (let i = 0; i < 8; i++) {
        let replay: Op = previous.info.get("root")!.replay;
        expect(previous.info.get(leafId)).toBeDefined();
        expect(previous.info.get("missing:".repeat(100))).toBeUndefined();
        let mode = i % 2 === 0 ? "line" as const : undefined;
        let expected = direct.render(ops, { mode });
        previous = cached.render([replay], { mode });
        expect(decode(previous.output)).toEqual(decode(expected.output));
        expect(previous.errors).toEqual([]);
        for (let id of ["root", "panel", "clip", leafId]) {
          expect(previous.info.get(id)?.bounds).toEqual(
            expected.info.get(id)?.bounds,
          );
        }
        if (mode === "line") {
          expect(trim(print(decode(previous.output), 12, 4))).toEqual(
            expectedGrid,
          );
        } else {
          expect(previous.output.length).toBe(0);
        }
      }

      let old = previous;
      let result = cached.render([
        open("new-parent", { layout: { width: grow(), height: grow() } }),
        previous.info.get(leafId)!.replay,
        close(),
      ], { mode: "line" });
      expect(trim(print(decode(result.output), 12, 4))).toEqual(
        "ABCDEFGH\n\n\n",
      );
      expect(result.info.get("panel")).toBeUndefined();
      expect(result.info.get(leafId)?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 8,
        height: 1,
      });
      expect(old.info.get("new-parent")).toBeUndefined();
    });

    it("relayouts reordered replays alongside fresh siblings and new parents after resize", async () => {
      let direct = await createTerm({ width: 10, height: 3 });
      let cached = await createTerm({ width: 10, height: 3 });
      let a = [
        open("a", { layout: { width: fixed(3), height: fixed(1) } }),
        text("AAA"),
        close(),
      ];
      let b = [
        open("b", { layout: { width: grow(), height: fixed(1) } }),
        text("B"),
        close(),
      ];
      let root = open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      });
      direct.render([root, ...a, ...b, close()]);
      let previous = cached.render([root, ...a, ...b, close()]);

      for (
        let [width, height, left] of [[10, 3, 1], [10, 3, 2], [14, 2, 0], [
          8,
          2,
          1,
        ]]
      ) {
        let replayA = previous.info.get("a")!.replay;
        let replayB = previous.info.get("b")!.replay;
        direct.update([{ type: "resize", width, height }]);
        cached.update([{ type: "resize", width, height }]);
        let frame = (first: Op[], second: Op[]) => [
          root,
          open("prefix", { layout: { width: fixed(left), height: fixed(1) } }),
          text(".".repeat(left)),
          close(),
          open(`parent-${width}-${left}`, {
            layout: { width: grow(), height: fixed(1) },
          }),
          ...first,
          close(),
          ...second,
          close(),
        ];
        let expected = direct.render(frame(b, a), { mode: "line" });
        previous = cached.render(frame([replayB], [replayA]), { mode: "line" });
        expect(decode(previous.output)).toEqual(decode(expected.output));
        expect(trim(print(decode(previous.output), width, height))).toEqual(
          ".".repeat(left) + "B" + " ".repeat(width - left - 4) + "AAA" +
            "\n".repeat(height - 1),
        );
        expect(previous.info.get("b")?.bounds).toEqual({
          x: left,
          y: 0,
          width: width - left - 3,
          height: 1,
        });
        expect(previous.info.get("a")?.bounds.x).toBe(width - 3);
        expect(previous.errors).toEqual([]);
      }
    });

    it("resolves caret placement and pointer events in the new render context", async () => {
      let direct = await createTerm({ width: 8, height: 2 });
      let cached = await createTerm({ width: 8, height: 2 });
      let field = [
        open("field", { layout: { width: fixed(4), height: fixed(1) } }),
        text("edit", { caret: 2 }),
        close(),
      ];
      let frame = (left: number, content: Op[]) => [
        open("root", {
          layout: { width: grow(), height: grow(), padding: { left } },
        }),
        ...content,
        close(),
      ];
      direct.render(frame(0, field));
      let previous = cached.render(frame(0, field));
      let ansi = decode(previous.output);
      let steps = [
        { left: 0, pointer: { x: 1, y: 0, down: true }, event: "pointerenter" },
        {
          left: 3,
          pointer: { x: 4, y: 0, down: false },
          event: "pointerclick",
        },
        { left: 1, pointer: undefined, event: "pointerleave" },
      ];
      for (let { left, pointer, event } of steps) {
        let expected = direct.render(frame(left, field), { pointer });
        previous = cached.render(
          frame(left, [previous.info.get("field")!.replay]),
          { pointer },
        );
        expect(decode(previous.output)).toEqual(decode(expected.output));
        expect(previous.events).toEqual(expected.events);
        expect(previous.events).toContainEqual({ type: event, id: "field" });
        ansi += decode(previous.output);
        expect(trim(print(ansi, 8, 2))).toEqual(" ".repeat(left) + "edi̲t\n");
      }
    });

    it("preserves the completed frame when a later replay exceeds source bounds", async () => {
      let cached = await createTerm({ width: 8, height: 2 });
      let control = await createTerm({ width: 8, height: 2 });
      let older = [open("older"), text("before"), close()];
      let latest = [
        open("root", { layout: { width: grow(), height: grow() } }),
        open("kept", { layout: { width: fixed(4), height: fixed(1) } }),
        text("KEEP"),
        close(),
        close(),
      ];
      control.render(older);
      let ansi = decode(cached.render(older).output);
      let down = { pointer: { x: 1, y: 0, down: true } };
      control.render(latest, down);
      let previous = cached.render(latest, down);
      let output = decode(previous.output);
      ansi += output;
      let replay = previous.info.get("root")!.replay;

      expect(() =>
        Reflect.apply(cached.render, cached, [[
          replay,
          { ...replay, offset: 0xFFFFFFFC },
        ]])
      ).toThrow(RangeError);
      expect(decode(previous.output)).toEqual(output);
      expect(previous.info.get("kept")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 4,
        height: 1,
      });
      expect(previous.info.get("older")).toBeUndefined();

      let up = { pointer: { x: 1, y: 0, down: false } };
      let expected = control.render(latest, up);
      let recovered = cached.render([replay], up);
      expect(decode(recovered.output)).toEqual(decode(expected.output));
      expect(recovered.events).toEqual(expected.events);
      expect(recovered.events).toContainEqual({
        type: "pointerclick",
        id: "kept",
      });
      expect(recovered.errors).toEqual([]);
      expect(recovered.info.get("kept")?.bounds).toEqual(
        expected.info.get("kept")?.bounds,
      );
      ansi += decode(recovered.output);
      expect(trim(print(ansi, 8, 2))).toEqual("KEEP\n");
    });

    it("preserves replay after transfer and expanded-frame capacity failures", async () => {
      let cached = await createTerm({ width: 8, height: 1 });
      cached.render([open("older"), text("before"), close()]);
      // Each payload fits the transfer budget; two expanded payloads exceed it.
      let payload = "X".repeat(1_100_000);
      let previous = cached.render([
        open("payload", { layout: { width: fixed(8), height: fixed(1) } }),
        open("left", { layout: { width: fixed(4), height: fixed(1) } }),
        text(payload.slice(0, payload.length / 2)),
        close(),
        open("right", { layout: { width: fixed(4), height: fixed(1) } }),
        text(payload.slice(payload.length / 2)),
        close(),
        close(),
      ]);
      expect(trim(print(decode(previous.output), 8, 1))).toEqual("XXXXXXXX");
      let replay = previous.info.get("payload")!.replay;
      expect(() => cached.render([text(payload + payload)])).toThrow(
        RangeError,
      );
      expect(() =>
        cached.render([
          open("root", { layout: { width: grow(), height: grow() } }),
          replay,
          text(payload),
          close(),
        ])
      ).toThrow(RangeError);
      expect(() =>
        cached.render([
          previous.info.get("left")!.replay,
          text(payload),
          previous.info.get("right")!.replay,
        ])
      ).toThrow(RangeError);
      expect(previous.info.get("payload")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 8,
        height: 1,
      });
      let recovered = cached.render([replay]);
      expect(recovered.output.length).toBe(0);
      expect(recovered.errors).toEqual([]);
      expect(recovered.info.get("payload")).toBeDefined();
    });
  });

  describe("element capacity", () => {
    let rows = (count: number) => {
      let ops: Op[] = [
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
        }),
      ];
      for (let i = 0; i < count; i++) {
        ops.push(
          open(`row-${i}`, { layout: { width: grow(), height: fixed(1) } }),
          text(`row ${i}`),
          close(),
        );
      }
      ops.push(close());
      return ops;
    };

    // 400 columns is wide enough for Clay's own error text to be on screen.
    for (let width of [40, 400]) {
      it(`reports an overflowing frame and leaves it blank at ${width} columns`, async () => {
        let local = await createTerm({ width, height: 3 });
        let before = local.render(rows(2));
        let ansi = decode(before.output);
        expect(trim(print(ansi, width, 3))).toEqual("row 0\nrow 1\n");

        let overflow = local.render(rows(10_000), {
          pointer: { x: 0, y: 0, down: false },
        });
        ansi += decode(overflow.output);
        expect(trim(print(ansi, width, 3))).toEqual("\n\n");
        expect(overflow.errors.map((e) => e.type)).toContain(
          "ELEMENTS_CAPACITY_EXCEEDED",
        );
        expect(overflow.info.at(0, 0)).toEqual([]);
        expect(overflow.info.get("row-0")).toBeUndefined();

        let after = local.render(rows(2), {
          pointer: { x: 0, y: 0, down: false },
        });
        ansi += decode(after.output);
        expect(trim(print(ansi, width, 3))).toEqual("row 0\nrow 1\n");
        expect(after.errors).toEqual([]);
        expect(after.info.at(0, 0)).toEqual(["row-0", "root"]);
      });
    }

    it("hit tests new ids in the frame after an overflow", async () => {
      let local = await createTerm({ width: 40, height: 3 });
      local.render(rows(10_000));

      let after = local.render([
        open("other", { layout: { width: grow(), height: grow() } }),
        close(),
      ], { pointer: { x: 0, y: 0, down: false } });
      expect(after.info.at(0, 0)).toEqual(["other"]);
      expect(after.events).toContainEqual({
        type: "pointerenter",
        id: "other",
      });
    });
  });

  describe("grapheme clusters", () => {
    let border = {
      color: rgba(255, 255, 255),
      left: 1,
      right: 1,
      top: 1,
      bottom: 1,
    };

    async function render(content: string): Promise<string> {
      let t = await createTerm({ width: 12, height: 3 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
            border,
          }),
          text(content),
          close(),
        ]).output,
      );
      return trim(print(ansi, 12, 3));
    }

    it("preserves combining accent (e + U+0301)", async () => {
      expect(await render("cafe\u0301")).toEqual(`\
┌──────────┐
│cafe\u0301      │
└──────────┘`);
    });

    it("preserves kitty-graphics placeholder cluster (base + 2 combining marks)", async () => {
      expect(await render("\u{10EEEE}\u0305\u030D")).toEqual(`\
┌──────────┐
│\u{10EEEE}\u0305\u030D         │
└──────────┘`);
    });

    it("preserves ZWJ (ZWJ is per-cell combining; following emoji start new cells)", async () => {
      // The trailing half of each wide emoji is the blank column after it.
      expect(await render("👨\u200D👩\u200D👧\u200D👦")).toEqual(`\
┌──────────┐
│👨\u200D 👩\u200D 👧\u200D 👦   │
└──────────┘`);
    });

    it("truncates excess combining marks from the end (first 8 survive)", async () => {
      let grave = "\u0300";
      expect(await render("a" + grave.repeat(9))).toEqual(`\
┌──────────┐
│a${grave.repeat(8)}         │
└──────────┘`);
    });

    it("reports COMBINING_MARKS_EXCEEDED once per frame on truncation", async () => {
      let t = await createTerm({ width: 12, height: 3 });
      let frame = (content: string) => [
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
        }),
        text(content),
        close(),
      ];
      let types = (content: string) =>
        t.render(frame(content)).errors.map((e) => e.type);
      let grave = "̀";

      expect(types("a" + grave.repeat(9) + "b" + grave.repeat(9))).toEqual([
        "COMBINING_MARKS_EXCEEDED",
      ]);
      expect(types("a" + grave.repeat(8))).toEqual([]);
      expect(types("c" + grave.repeat(10))).toEqual([
        "COMBINING_MARKS_EXCEEDED",
      ]);
    });

    it("drops combining marks whose base cell is clipped", async () => {
      let t = await createTerm({ width: 6, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ltr" },
          }),
          open("clip", {
            layout: { width: fixed(2), height: fixed(1) },
            clip: { horizontal: true, vertical: true },
          }),
          text("abe\u0301"),
          close(),
          close(),
        ]).output,
      );
      expect(print(ansi, 6, 1)).toEqual("ab    ");
    });
  });

  describe("caret placement", () => {
    // These tests use `print()`, which marks the terminal's final
    // cursor position by appending U+0332 COMBINING LOW LINE to that
    // cell's base character (so the underlying char is preserved and
    // the underline spans its rendered width, including wide chars).

    it("renders the caret at the declared offset", async () => {
      let t = await createTerm({ width: 6, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          // caret at code-point 2 sits before the first 'l' — that 'l'
          // is the underlined cell.
          text("Hello", { caret: 2 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 6, 1))).toEqual("Hel̲lo");
    });

    it("uses the first caret declaration when multiple are present", async () => {
      let t = await createTerm({ width: 2, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("AA", { caret: 1 }),
          text("BB", { caret: 2 }),
          close(),
        ]).output,
      );
      // First caret wins: offset 1 of "AA" → underline the second 'A'.
      // No caret marker appears anywhere in "BB".
      expect(trim(print(ansi, 2, 2))).toEqual(`\
AA̲
BB`);
    });

    it("accounts for wide characters when positioning the caret", async () => {
      let t = await createTerm({ width: 5, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          // 中 is a 2-cell wide char. Caret at offset 1 sits after 中,
          // on 'h' at col 3. The extra space between 中 and h in the
          // grid is 中's trailing half (the emulator's grid stores each
          // codepoint in one cell regardless of wcwidth).
          text("中hi", { caret: 1 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 5, 1))).toEqual("中 h̲i");
    });

    it("places the caret on the correct wrapped line", async () => {
      let t = await createTerm({ width: 5, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          // "hello world" wraps to "hello" / "world" at width 5.
          // Code-point 7 is the second 'o' of "world" — caret on it.
          text("hello world", { caret: 7 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 5, 2))).toEqual(`\
hello
wo̲rld`);
    });

    it("snaps to the next wrapped line for a caret at the wrap seam", async () => {
      let t = await createTerm({ width: 5, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          // The space between "hello" and "world" is on the wrap seam.
          // Code-point 6 ('w') starts the second line; the caret lands
          // there rather than orphaned off the end of the first line.
          text("hello world", { caret: 6 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 5, 2))).toEqual(`\
hello
w̲orld`);
    });

    it("places the caret at the start of a wrapped line when whitespace is consumed", async () => {
      let t = await createTerm({ width: 6, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          // "abc def" wraps to "abc" / "def" at width 6. Code-point 4
          // ('d') starts the second line; the dropped space between
          // words is handled by the pre-check that snaps the caret to
          // the slice origin when the slice's first byte is past the
          // target.
          text("abc def", { caret: 4 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 6, 2))).toEqual(`\
abc
d̲ef`);
    });

    it("snaps to the next wrapped line before a wide char at the wrap seam", async () => {
      // "hi 中x" at width 4 wraps to "hi" / "中x". Caret before 中 snaps
      // through the dropped space to the origin of the wrapped line
      // and underlines the wide char.
      let t = await createTerm({ width: 4, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("hi 中x", { caret: 3 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 4, 2))).toEqual(`\
hi
中̲ x`);
    });

    it("advances past a wide char when placing the caret on a wrapped line", async () => {
      // "hi 中x" at width 4 wraps to "hi" / "中x". Caret at offset 4
      // (after 中, before x) — the render walk correctly advances by
      // wcwidth(中)=2 and underlines x's cell.
      let t = await createTerm({ width: 4, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("hi 中x", { caret: 4 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 4, 2))).toEqual(`\
hi
中 x̲`);
    });

    it("places the caret one past the last char after a wrapped wide-char line", async () => {
      // "hi 中x" at width 4 wraps to "hi" / "中x". Caret at offset 5
      // (end-of-content) — the trailing-cell fallback puts the caret
      // one cell past 'x' (underlining the trailing space).
      let t = await createTerm({ width: 4, height: 2 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("hi 中x", { caret: 5 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 4, 2))).toEqual(`\
hi
中 x ̲`);
    });

    it("places the caret one cell past the last character when offset == length", async () => {
      let t = await createTerm({ width: 4, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("Hi", { caret: 2 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 4, 1))).toEqual("Hi ̲");
    });

    it("renders no caret when no caret has ever been declared", async () => {
      let t = await createTerm({ width: 4, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("Hi"),
          close(),
        ]).output,
      );
      // No caret marker anywhere in the grid; also no visibility bytes.
      expect(trim(print(ansi, 4, 1))).toEqual("Hi");
      expect(ansi).not.toContain("\x1b[?25h");
      expect(ansi).not.toContain("\x1b[?25l");
    });

    it("renders the caret at the text origin when content is empty and caret is 0", async () => {
      // Declaring a `caret` on empty content is a rendering commitment:
      // the renderer places the cursor at the cell the caret would
      // occupy if the content were a single space (row 1, col 1).
      let t = await createTerm({ width: 3, height: 1 });
      let ansi = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("", { caret: 0 }),
          close(),
        ]).output,
      );
      expect(trim(print(ansi, 3, 1))).toEqual(" ̲");
    });

    it("hides the cursor when transitioning from caret-present to caret-absent", async () => {
      let t = await createTerm({ width: 3, height: 1 });
      let frame1 = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("Hi", { caret: 1 }),
          close(),
        ]).output,
      );
      let frame2 = decode(
        t.render([
          open("root", {
            layout: { width: grow(), height: grow(), direction: "ttb" },
          }),
          text("Hi"),
          close(),
        ]).output,
      );
      // Streaming both frames through the emulator: frame 1 turns the
      // cursor on; frame 2 MUST emit `?25l` to turn it back off,
      // otherwise the caret marker would linger at frame 1's cell.
      expect(trim(print(frame1 + frame2, 3, 1))).toEqual("Hi");
    });

    it("tracks caret movement and hiding across repeated frames", async () => {
      let term = await createTerm({ width: 4, height: 1 });
      let ansi = "";
      for (
        let [caret, expected] of [
          [0, "A̲BC"],
          [0, "A̲BC"],
          [1, "AB̲C"],
          [undefined, "ABC"],
          [undefined, "ABC"],
          [2, "ABC̲"],
          [undefined, "ABC"],
        ] as const
      ) {
        ansi += decode(
          term.render([
            open("root", { layout: { width: grow(), height: grow() } }),
            text("ABC", { caret }),
            close(),
          ]).output,
        );
        expect(trim(print(ansi, 4, 1))).toEqual(expected);
      }
    });

    it("resolves caret tails afresh when text and its directive position change", async () => {
      let term = await createTerm({ width: 6, height: 3 });
      let frames = [
        {
          content: [text("Hi", { caret: 2 })],
          expected: "Hi ̲\n\n",
        },
        {
          content: [text("none")],
          expected: "none\n\n",
        },
        {
          content: [text("prefix"), text("abc def", { caret: 7 })],
          expected: "prefix\nabc\ndef ̲",
        },
        {
          content: [text("z", { caret: 1 })],
          expected: "z ̲\n\n",
        },
        {
          content: [text("", { caret: 0 })],
          expected: " ̲\n\n",
        },
      ];
      let ansi = "";
      for (let { content, expected } of [...frames, ...frames]) {
        ansi += decode(
          term.render([
            open("root", {
              layout: { width: grow(), height: grow(), direction: "ttb" },
            }),
            ...content,
            close(),
          ]).output,
        );
        expect(trim(print(ansi, 6, 3))).toEqual(expected);
      }
    });

    it("hides a visible caret after resize when the next frame has no caret", async () => {
      let term = await createTerm({ width: 3, height: 1 });
      let frame = (caret?: number) => [
        open("root", { layout: { width: grow(), height: grow() } }),
        text("Hi", { caret }),
        close(),
      ];
      let ansi = decode(term.render(frame(1)).output);
      term.update([{ type: "resize", width: 5, height: 1 }]);
      ansi += decode(term.render(frame()).output);
      expect(trim(print(ansi, 5, 1))).toEqual("Hi");
      expect(term.render(frame()).output.length).toBe(0);
    });

    it("hides a visible caret after an intervening line-mode frame", async () => {
      let term = await createTerm({ width: 4, height: 1 });
      let frame = (caret?: number) => [
        open("root", { layout: { width: grow(), height: grow() } }),
        text("Hi", { caret }),
        close(),
      ];
      let ansi = decode(term.render(frame(1)).output);
      // The host positions line-mode output at the beginning of its region.
      ansi += "\x1b[1;1H" +
        decode(term.render(frame(), { mode: "line" }).output);
      ansi += decode(term.render(frame()).output);
      expect(trim(print(ansi, 4, 1))).toEqual("Hi");
      expect(term.render(frame()).output.length).toBe(0);
    });
  });

  describe("row offset", () => {
    it("renders two frames at the offset position", async () => {
      let term = await createTerm({ width: 20, height: 5 });
      let box = (msg: string) => [
        open("root", {
          layout: { width: grow(), height: grow(), direction: "ttb" },
        }),
        open("box", {
          layout: {
            width: grow(),
            height: grow(),
            direction: "ttb",
          },
          border: {
            color: rgba(255, 255, 255),
            left: 1,
            right: 1,
            top: 1,
            bottom: 1,
          },
        }),
        text(msg),
        close(),
        close(),
      ];

      let header = await createTerm({ width: 20, height: 5 });
      let banner = decode(header.render(box("hello")).output);

      let first = decode(term.render(box("world"), { row: 6 }).output);
      expect(print(banner + first, 20, 10)).toEqual(`\
┌──────────────────┐
│hello             │
│                  │
│                  │
└──────────────────┘
┌──────────────────┐
│world             │
│                  │
│                  │
└──────────────────┘`);

      let second = decode(term.render(box("universe"), { row: 6 }).output);
      expect(print(banner + first + second, 20, 10)).toEqual(`\
┌──────────────────┐
│hello             │
│                  │
│                  │
└──────────────────┘
┌──────────────────┐
│universe          │
│                  │
│                  │
└──────────────────┘`);
    });
  });

  describe("capabilities", () => {
    it("starts from the 256-color baseline without terminfo", () => {
      expect(term.capabilities.colors).toBe(256);
      expect(term.capabilities.trueColor).toBe(false);
    });

    it("seeds static capabilities from terminfo", async () => {
      let terminfo = await trueColorDetect();
      let seeded = await createTerm({ width: 40, height: 10, terminfo });
      expect(seeded.capabilities.trueColor).toBe(true);
      for (let [key, value] of Object.entries(terminfo.capabilities)) {
        expect(seeded.capabilities).toHaveProperty(key, value);
      }
    });

    it("folds color-scheme events into theme.scheme", () => {
      expect(term.capabilities.theme.scheme).toBeUndefined();
      term.update([{
        type: "capability",
        key: "color-scheme",
        value: "light",
      }]);
      expect(term.capabilities.theme.scheme).toBe("light");
      term.update([{ type: "capability", key: "color-scheme", value: "dark" }]);
      expect(term.capabilities.theme.scheme).toBe("dark");
    });

    it("starts with sixteen unreported palette entries", () => {
      expect(term.capabilities.theme.palette).toEqual(
        Array(16).fill(undefined),
      );
    });

    it("holds the latest report of each palette entry", () => {
      let report = (index: number, r: number): InputEvent => ({
        type: "capability",
        key: "palette-color",
        value: { index, color: { r, g: 0, b: 0 } },
      });
      let before = term.capabilities;
      term.update([report(1, 10), report(15, 20), report(1, 30)]);
      let expected = Array(16).fill(undefined);
      expected[1] = { r: 30, g: 0, b: 0 };
      expected[15] = { r: 20, g: 0, b: 0 };
      expect(term.capabilities.theme.palette).toEqual(expected);
      expect(before.theme.palette).toEqual(Array(16).fill(undefined));
    });

    it("ignores palette reports outside the sixteen entries", () => {
      term.update([-1, 16, 1.5, NaN].map((index) => ({
        type: "capability",
        key: "palette-color",
        value: { index, color: { r: 1, g: 2, b: 3 } },
      })));
      expect(term.capabilities.theme.palette).toEqual(
        Array(16).fill(undefined),
      );
    });

    it("starts with no kitty keyboard flags", () => {
      expect(term.capabilities.kittyKeyboardFlags).toEqual([]);
    });

    it("holds the flags of the latest kitty-keyboard-flags event", () => {
      let flags: InputEvent[] = [
        {
          type: "capability",
          key: "kitty-keyboard-flags",
          value: ["disambiguate-escape-codes"],
        },
        {
          type: "capability",
          key: "kitty-keyboard-flags",
          value: ["report-event-types", "report-all-keys-as-escape-codes"],
        },
      ];
      term.update(flags);
      expect(term.capabilities.kittyKeyboardFlags).toEqual([
        "report-event-types",
        "report-all-keys-as-escape-codes",
      ]);
      expect(Object.isFrozen(term.capabilities.kittyKeyboardFlags)).toBe(true);
    });

    it("holds the flags of the latest kitty-keyboard-flags event in reverse order", () => {
      let flags: InputEvent[] = [
        {
          type: "capability",
          key: "kitty-keyboard-flags",
          value: ["report-event-types", "report-all-keys-as-escape-codes"],
        },
        {
          type: "capability",
          key: "kitty-keyboard-flags",
          value: ["disambiguate-escape-codes"],
        },
      ];
      term.update(flags);
      expect(term.capabilities.kittyKeyboardFlags).toEqual([
        "disambiguate-escape-codes",
      ]);
    });

    it("has no cell size until the terminal reports one", () => {
      expect(term.capabilities.cellSize).toBeUndefined();
    });

    it("takes a cell-size event as is", () => {
      term.update([cellSize(9, 19)]);
      expect(term.capabilities.cellSize).toEqual({ width: 9, height: 19 });
      expect(Object.isFrozen(term.capabilities.cellSize)).toBe(true);
    });

    it("divides a text-area-size event by the grid, rounding down", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      term.update([textAreaSize(405, 209)]);
      expect(term.capabilities.cellSize).toEqual({ width: 10, height: 20 });
    });

    it("divides by the grid in effect when the event is folded", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      term.update([
        { type: "resize", width: 20, height: 5 },
        textAreaSize(400, 200),
      ]);
      expect(term.capabilities.cellSize).toEqual({ width: 20, height: 40 });
    });

    it("keeps the cell size when a text area is smaller than the grid", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      term.update([cellSize(8, 17), textAreaSize(39, 200)]);
      expect(term.capabilities.cellSize).toEqual({ width: 8, height: 17 });
    });

    it("ends with the reported cell size when both queries are answered", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      term.update([textAreaSize(400, 200), cellSize(8, 17)]);
      expect(term.capabilities.cellSize).toEqual({ width: 8, height: 17 });
    });

    it("keeps the cell size across a resize", async () => {
      let term = await createTerm({ width: 40, height: 10 });
      term.update([cellSize(8, 17), { type: "resize", width: 20, height: 5 }]);
      expect(term.capabilities.cellSize).toEqual({ width: 8, height: 17 });
    });

    it("treats probe-complete as a no-op", () => {
      let before = term.capabilities;
      term.update([{ type: "probe-complete" }]);
      expect(term.capabilities).toBe(before);
    });
  });

  describe("update", () => {
    let frame: Op[] = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      text("Hi"),
      close(),
    ];

    it("emits a complete redraw on the first render after update", () => {
      term.render(frame);
      expect(term.render(frame).output.length).toBe(0);
      expect(term.update([{ type: "resize", width: 20, height: 5 }]))
        .toBeUndefined();
      let out = decode(term.render(frame).output);
      expect(trim(print(out, 20, 5))).toContain("Hi");
      expect(out.length).toBeGreaterThan(0);
    });

    it("is a no-op when dimensions are unchanged", () => {
      term.render(frame);
      term.update([{ type: "resize", width: 40, height: 10 }]);
      expect(term.render(frame).output.length).toBe(0);
    });

    it("throws on non-positive or non-integer dimensions", () => {
      expect(() => term.update([{ type: "resize", width: 0, height: 10 }]))
        .toThrow(RangeError);
      expect(() => term.update([{ type: "resize", width: 40, height: -1 }]))
        .toThrow(RangeError);
      expect(() => term.update([{ type: "resize", width: 40.5, height: 10 }]))
        .toThrow(
          RangeError,
        );
    });

    it("accepts an update array, last resize wins, non-resize updates applied", () => {
      term.update([
        { type: "resize", width: 30, height: 8 },
        { type: "capability", key: "sync-output", value: false },
        { type: "resize", width: 12, height: 4 },
      ]);
      let result = term.render(frame);
      expect(result.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 12,
        height: 4,
      });
    });

    it("applies updates synchronously and renders the state accumulated across calls", () => {
      expect(term.update([
        { type: "resize", width: 30, height: 8 },
        { type: "capability", key: "sync-output", value: true },
      ])).toBeUndefined();
      expect(term.capabilities.syncOutput).toBe(true);

      expect(term.update([
        { type: "capability", key: "sync-output", value: false },
        { type: "resize", width: 12, height: 3 },
      ])).toBeUndefined();
      expect(term.capabilities.syncOutput).toBe(false);

      expect(term.update([
        { type: "capability", key: "sync-output", value: true },
      ])).toBeUndefined();
      expect(term.capabilities.syncOutput).toBe(true);

      let result = term.render(frame);
      let output = decode(result.output);
      expect(trim(print(output, 12, 3))).toEqual("Hi\n\n");
      expect(result.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 12,
        height: 3,
      });
      expect(output.startsWith("\x1b[?2026h")).toBe(true);
      expect(output.endsWith("\x1b[?2026l")).toBe(true);
    });

    it("treats an update array with no resize as a no-op for layout", () => {
      term.render(frame);
      term.update([{ type: "capability", key: "sync-output", value: false }]);
      expect(term.render(frame).output.length).toBe(0);
      expect(term.update([])).toBeUndefined();
      expect(term.render(frame).output.length).toBe(0);
    });

    it('resizes only on events tagged type: "resize"', () => {
      term.render(frame);
      let untagged = { width: 12, height: 4 } as unknown as InputEvent;
      term.update([untagged]);
      expect(term.render(frame).output.length).toBe(0);
    });

    it("ignores input events that are neither resize nor capability", () => {
      term.render(frame);
      let before = term.capabilities;
      let out = term.update([
        { type: "keydown", key: "a", code: "a", text: "a" },
        { type: "mousemove", button: "left", x: 1, y: 1 },
      ]);
      expect(out).toBeUndefined();
      expect(term.capabilities).toEqual(before);
      expect(term.render(frame).output.length).toBe(0);
    });

    it("discards pointer interaction state on resize", () => {
      let pointer = { x: 1, y: 0, down: false };
      let first = term.render(frame, { pointer });
      expect(first.events).toContainEqual({ type: "pointerenter", id: "root" });
      expect(term.render(frame, { pointer }).events).toEqual([]);
      term.update([{ type: "resize", width: 20, height: 5 }]);
      let after = term.render(frame, { pointer });
      expect(after.events).toContainEqual({ type: "pointerenter", id: "root" });
    });

    it("resizes in place and lays out at the new dimensions", () => {
      term.render(frame);
      term.update([{ type: "resize", width: 12, height: 4 }]);
      let result = term.render(frame);
      expect(result.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 12,
        height: 4,
      });
      expect(trim(print(decode(result.output), 12, 4))).toBe(
        trim(
          [
            "Hi",
            "",
            "",
            "",
          ].join("\n"),
        ),
      );
    });

    it("survives downsize then upsize past the original size", () => {
      term.render(frame);
      term.update([{ type: "resize", width: 10, height: 3 }]);
      let small = term.render(frame);
      expect(small.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 10,
        height: 3,
      });
      term.update([{ type: "resize", width: 120, height: 40 }]);
      let large = term.render(frame);
      expect(large.info.get("root")?.bounds).toEqual({
        x: 0,
        y: 0,
        width: 120,
        height: 40,
      });
      expect(trim(print(decode(large.output), 120, 40))).toContain("Hi");
    });
  });

  describe("pointer events", () => {
    let siblings: Op[] = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ltr" },
      }),
      open("left", { layout: { width: fixed(20), height: grow() } }),
      close(),
      open("right", { layout: { width: fixed(20), height: grow() } }),
      close(),
      close(),
    ];

    let rows: Op[] = [
      open("root", {
        layout: { width: grow(), height: grow(), direction: "ttb" },
      }),
      open("row0", { layout: { width: grow(), height: fixed(1) } }),
      close(),
      open("row1", { layout: { width: grow(), height: fixed(1) } }),
      close(),
      close(),
    ];

    function click(frame: Op[], x: number, y: number): string[] {
      term.render(frame, { pointer: { x, y, down: true } });
      return term.render(frame, { pointer: { x, y, down: false } }).events
        .filter((event) => event.type === "pointerclick")
        .map((event) => event.id);
    }

    it("clicks only the sibling that owns the first cell past a shared edge", () => {
      let ids = click(siblings, 20, 0);
      expect(ids).toContain("right");
      expect(ids).not.toContain("left");
    });

    it("clicks only the row that owns the first row past a shared edge", () => {
      let ids = click(rows, 0, 1);
      expect(ids).toContain("row1");
      expect(ids).not.toContain("row0");
    });

    it("reports no element for a pointer past the last column", () => {
      expect(click(siblings, 40, 0)).toEqual([]);
    });
  });

  describe("synchronized output", () => {
    let frame: Op[] = [
      open("root", { layout: { width: grow(), height: grow() } }),
      text("Hi"),
      close(),
    ];

    let syncOn = {
      type: "capability",
      key: "sync-output",
      value: true,
    } as const;
    let syncOff = {
      type: "capability",
      key: "sync-output",
      value: false,
    } as const;

    it("does not wrap frames by default", () => {
      let out = decode(term.render(frame).output);
      expect(out).not.toContain("\x1b[?2026");
    });

    it("wraps frames when seeded from terminfo capabilities", async () => {
      let t = await createTerm({
        width: 40,
        height: 10,
        terminfo: {
          capabilities: {
            colors: 256,
            trueColor: false,
            bce: true,
            autoMargin: true,
            xenl: true,
            altScreen: true,
            styledUnderline: false,
            syncOutput: true,
            pointerShape: false,
          },
          probe: new Uint8Array(0),
          keys: new Uint8Array(0),
        },
      });
      expect(t.capabilities.syncOutput).toBe(true);
      let out = decode(t.render(frame).output);
      expect(out.startsWith("\x1b[?2026h")).toBe(true);
      expect(out.endsWith("\x1b[?2026l")).toBe(true);
    });

    it("stops wrapping when a probe reply refutes seeded evidence", async () => {
      let t = await createTerm({
        width: 40,
        height: 10,
        terminfo: {
          capabilities: {
            colors: 256,
            trueColor: false,
            bce: true,
            autoMargin: true,
            xenl: true,
            altScreen: true,
            styledUnderline: false,
            syncOutput: true,
            pointerShape: false,
          },
          probe: new Uint8Array(0),
          keys: new Uint8Array(0),
        },
      });
      t.update([syncOff]);
      let out = decode(t.render(frame).output);
      expect(out).not.toContain("\x1b[?2026");
    });

    it("wraps full-screen frames when the capability is on", () => {
      term.update([syncOn]);
      let out = decode(term.render(frame).output);
      expect(out.startsWith("\x1b[?2026h")).toBe(true);
      expect(out.endsWith("\x1b[?2026l")).toBe(true);
    });

    it("emits zero bytes for a no-op frame even when wrapped", () => {
      term.update([syncOn]);
      term.render(frame);
      expect(term.render(frame).output.length).toBe(0);
    });

    it("stops wrapping after the capability turns off", () => {
      term.update([syncOn]);
      term.render(frame);
      term.update([syncOff]);
      let out = decode(term.render(frame).output);
      expect(out).not.toContain("\x1b[?2026");
    });

    it("keeps wrapping through growth and shrink", () => {
      term.update([syncOn]);
      term.render(frame);
      for (let [width, height] of [[120, 40], [20, 5]]) {
        term.update([{ type: "resize", width, height }]);
        expect(term.capabilities.syncOutput).toBe(true);
        let out = decode(term.render(frame).output);
        expect(out.startsWith("\x1b[?2026h")).toBe(true);
        expect(out.endsWith("\x1b[?2026l")).toBe(true);
      }
    });

    it("applies capability changes interleaved with resize updates", () => {
      term.update([syncOn]);
      term.render(frame);
      term.update([
        { type: "resize", width: 120, height: 40 },
        syncOff,
        { type: "resize", width: 20, height: 5 },
      ]);
      expect(term.capabilities.syncOutput).toBe(false);
      let out = decode(term.render(frame).output);
      expect(out.length).toBeGreaterThan(0);
      expect(out).not.toContain("\x1b[?2026");

      term.update([
        { type: "resize", width: 120, height: 40 },
        syncOn,
        { type: "resize", width: 20, height: 5 },
      ]);
      expect(term.capabilities.syncOutput).toBe(true);
      out = decode(term.render(frame).output);
      expect(out.startsWith("\x1b[?2026h")).toBe(true);
      expect(out.endsWith("\x1b[?2026l")).toBe(true);
    });

    it("never wraps line mode output", () => {
      term.update([syncOn]);
      let out = decode(
        term.render(frame, { mode: "line", row: 1 }).output,
      );
      expect(out).not.toContain("\x1b[?2026");
    });
  });
});

function cellSize(width: number, height: number): InputEvent {
  return { type: "capability", key: "cell-size", value: { width, height } };
}

function textAreaSize(width: number, height: number): InputEvent {
  return {
    type: "capability",
    key: "text-area-size",
    value: { width, height },
  };
}
