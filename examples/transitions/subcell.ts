/**
 * Sub-cell rect smoothing demo.
 *
 * The grid uses six solid images when the terminal reports Kitty graphics,
 * truecolor and a cell size. Otherwise each box uses an ordinary background.
 * Both versions use the same Clay layout and transitions.
 *
 *   s — shuffle within rows
 *   v — swap rows
 *   d — slide diagonally through three pairwise crossings
 *   r — rotate 180° through one shared center
 *   w — toggle wide/narrow
 *   q or Ctrl+C — quit
 */

import { deflateSync } from "node:zlib";
import {
  createChannel,
  createSignal,
  each,
  ensure,
  main,
  race,
  resource,
  sleep,
  spawn,
  type Stream,
  until,
} from "effection";
import {
  close,
  createTerm,
  detectTerminal,
  fixed,
  type Graphic,
  graphic,
  grow,
  type InputEvent,
  type Op,
  open,
  rgba,
  type Term,
  text,
} from "../../mod.ts";
import {
  alternateBuffer,
  cursor,
  mouseTracking,
  settings,
} from "../../settings.ts";
import { useInput } from "../use-input.ts";
import { useStdin } from "../use-stdin.ts";

const PALETTE = [
  rgba(225, 138, 50),
  rgba(111, 173, 162),
  rgba(184, 87, 134),
  rgba(87, 134, 184),
  rgba(134, 184, 87),
  rgba(184, 134, 87),
];

const ROOT_BG = rgba(18, 18, 22);
const HINT_BG = rgba(40, 40, 55);
const KEY_COLOR = rgba(255, 220, 120);
const LABEL_COLOR = rgba(200, 200, 220);

interface Box {
  id: number;
  color: number;
}

interface State {
  boxes: Box[];
  wide: boolean;
}

const COLS = 3;
const MARGIN = 2;
const GAP = 2;
const BOX_WIDTH = 7;
const BOX_HEIGHT = 5;
const MAX_PIXELS = 1_048_576;

function shuffleRows<T>(arr: T[]): T[] {
  let out = arr.slice();
  for (let lo = 0; lo < out.length; lo += COLS) {
    let hi = Math.min(lo + COLS, out.length);
    for (let i = hi - 1; i > lo; i--) {
      let j = lo + Math.floor(Math.random() * (i - lo + 1));
      let tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
  }
  return out;
}

/* Swap the two boxes in every column: vertical movement only. */
function swapColumns<T>(arr: T[]): T[] {
  let out = arr.slice();
  for (let c = 0; c < COLS; c++) {
    let tmp = out[c];
    out[c] = out[c + COLS];
    out[c + COLS] = tmp;
  }
  return out;
}

/* Flip every box to the other row and shift it one column: row and column
 * both change, so x and y lerp together and the corners composite. */
export function slideDiagonal<T>(arr: T[]): T[] {
  let out: T[] = new Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let r = Math.floor(i / COLS);
    let c = i % COLS;
    out[(1 - r) * COLS + ((c + 1) % COLS)] = arr[i];
  }
  return out;
}

// Reversing row-major order puts each box in its opposite slot.
export function rotateGrid<T>(arr: T[]): T[] {
  return arr.toReversed();
}

export function view(state: State, columns: number, fills?: Graphic[]): Op[] {
  let ops: Op[] = [];

  function hint(key: string, label: string, short = label): Op[] {
    if (columns < 39) return [text(`${key}   `, { color: KEY_COLOR })];
    return [
      text(key, { color: KEY_COLOR }),
      text(columns < 78 ? ` ${short} ` : ` ${label}   `, {
        color: LABEL_COLOR,
      }),
    ];
  }

  ops.push(
    open("root", {
      layout: { width: grow(), height: grow(), direction: "ttb" },
      bg: ROOT_BG,
    }),
  );

  ops.push(
    open("hintbar", {
      layout: {
        width: grow(),
        height: fixed(1),
        direction: "ltr",
        padding: { left: 2, right: 2, top: 0, bottom: 0 },
        alignY: "center",
      },
      bg: HINT_BG,
      clip: { horizontal: true, vertical: true },
    }),
    ...hint("s", "shuffle", "mix"),
    ...hint("v", "vertical", "swap"),
    ...hint("d", "diagonal", "xy"),
    ...hint("r", "rotate", "180°"),
    ...hint("w", "wide/narrow", "fit"),
    ...hint("q", "quit"),
    close(),
  );

  ops.push(
    open("grid", {
      layout: {
        width: grow(),
        height: grow(),
        direction: "ttb",
        padding: { left: MARGIN, right: MARGIN, top: 1, bottom: 1 },
        gap: 1,
      },
    }),
  );

  for (let r = 0; r < 2; r++) {
    ops.push(
      open(`row:${r}`, {
        layout: {
          width: grow(),
          height: grow(),
          direction: "ltr",
          gap: GAP,
          alignX: "center",
          alignY: "center",
        },
      }),
    );
    for (let c = 0; c < COLS; c++) {
      let b = state.boxes[r * COLS + c];
      let fill = fills?.[b.id];
      ops.push(
        open(`box:${b.id}`, {
          layout: {
            width: state.wide ? grow() : fixed(BOX_WIDTH),
            height: fixed(BOX_HEIGHT),
          },
          bg: fill ? undefined : b.color,
          transition: {
            duration: 0.5,
            easing: "easeInOut",
            properties: ["width", "position"],
          },
        }),
        ...(fill ? [fill] : []),
        close(),
      );
    }
    ops.push(close());
  }

  ops.push(close());
  ops.push(close());

  return ops;
}

// Allocate once per color. The terminal crops each image to the box on
// every draw, including when it passes through a whole-cell position.
export function boxGraphics(term: Term) {
  let fills: Graphic[] = [];
  return (columns: number) => {
    let { kittyGraphics, trueColor, cellSize } = term.capabilities;
    let available = columns - 2 * MARGIN - (COLS - 1) * GAP;
    let maxColumns = Math.max(BOX_WIDTH, available / COLS);
    // Leave a pixel for independently rounded edges during interpolation.
    let width = cellSize ? Math.ceil(maxColumns * cellSize.width) + 1 : 0;
    let height = cellSize ? BOX_HEIGHT * cellSize.height + 1 : 0;
    let useImages = kittyGraphics && trueColor && width > 0 &&
      width * height * PALETTE.length <= MAX_PIXELS;
    if (
      useImages && fills[0]?.asset.width >= width &&
      fills[0].asset.height >= height
    ) return fills;
    // A resize can outgrow the sources or the demo’s pixel budget.
    for (let { asset } of fills) term.removeAsset(asset);
    fills = [];
    if (!useImages) return;

    let pixels = new Uint8Array(width * height * 4);
    for (let color of PALETTE) {
      for (let i = 0; i < pixels.length; i += 4) {
        pixels[i] = color >> 16;
        pixels[i + 1] = color >> 8;
        pixels[i + 2] = color;
        pixels[i + 3] = 255;
      }
      let asset = term.addAsset({
        width,
        height,
        pixels: deflateSync(pixels),
        encoding: "deflate",
      });
      fills.push(graphic({ asset }));
    }
    return fills;
  };
}

function ticker(flag: { animating: boolean }): Stream<void, void> {
  return resource(function* (provide) {
    let ch = createChannel<void, void>();
    yield* spawn(function* () {
      while (true) {
        if (flag.animating) {
          yield* sleep(2);
          yield* ch.send();
        } else {
          yield* sleep(50);
        }
      }
    });
    let sub = yield* ch;
    yield* race([provide(sub), drain(ch)]);
  });
}

function merge<A, B, TClose>(
  a: Stream<A, TClose>,
  b: Stream<B, TClose>,
): Stream<A | B, TClose> {
  return resource(function* (provide) {
    let sub = {
      a: yield* a,
      b: yield* b,
    };
    return yield* provide({
      *next() {
        return yield* race([sub.a.next(), sub.b.next()]);
      },
    });
  });
}

function* drain<T, TClose>(stream: Stream<T, TClose>) {
  for (let _ of yield* each(stream)) {
    yield* each.next();
  }
}

export function initialState(): State {
  return {
    boxes: PALETTE.map((color, id) => ({ id, color })),
    wide: false,
  };
}

function* run() {
  let { columns, rows } = Deno.stdout.isTerminal()
    ? Deno.consoleSize()
    : { columns: 80, rows: 24 };

  Deno.stdin.setRaw(true);
  yield* ensure(() => Deno.stdin.setRaw(false));

  let terminfo = yield* until(detectTerminal());
  let stdin = yield* useStdin();
  let input = useInput(stdin, { terminfo });

  let term = yield* until(
    createTerm({ width: columns, height: rows, terminfo }),
  );

  let tty = settings(alternateBuffer(), cursor(false), mouseTracking());
  Deno.stdout.writeSync(tty.apply);
  yield* ensure(() => {
    Deno.stdout.writeSync(tty.revert);
  });

  Deno.stdout.writeSync(terminfo.probe);
  let state = initialState();

  let graphics = boxGraphics(term);
  let flag = { animating: false };

  function draw(): void {
    let { output, animating } = term.render(
      view(state, columns, graphics(columns)),
    );
    flag.animating = animating;
    Deno.stdout.writeSync(output);
  }

  draw();

  let ticks = ticker(flag);
  let resizes = createSignal<{ type: "resize" }, void>();
  let onWinch = () => resizes.send({ type: "resize" });
  if (Deno.build.os !== "windows" && Deno.stdout.isTerminal()) {
    Deno.addSignalListener("SIGWINCH", onWinch);
    yield* ensure(() => Deno.removeSignalListener("SIGWINCH", onWinch));
  }
  let events = merge(merge(input, ticks), resizes);

  for (let ev of yield* each(events)) {
    if (ev !== undefined && typeof ev === "object" && "type" in ev) {
      if (ev.type === "resize") {
        ({ columns, rows } = Deno.consoleSize());
        term.update([{ type: "resize", width: columns, height: rows }]);
        // CSI 16 t asks for cell pixels again after a font or window resize.
        Deno.stdout.writeSync(new TextEncoder().encode("\x1b[16t"));
      }
      let e = ev as InputEvent;

      if (e.type === "capability") term.update([e]);
      if (e.type === "keydown") {
        if (e.ctrl && e.key === "c") {
          break;
        }
        if (e.key === "q") {
          break;
        }
        if (e.key === "s") {
          state = { ...state, boxes: shuffleRows(state.boxes) };
        }
        if (e.key === "v") {
          state = { ...state, boxes: swapColumns(state.boxes) };
        }
        if (e.key === "d") {
          state = { ...state, boxes: slideDiagonal(state.boxes) };
        }
        if (e.key === "r") {
          state = { ...state, boxes: rotateGrid(state.boxes) };
        }
        if (e.key === "w") {
          state = { ...state, wide: !state.wide };
        }
      }
    }

    draw();
    yield* each.next();
  }
}

if (import.meta.main) await main(run);
