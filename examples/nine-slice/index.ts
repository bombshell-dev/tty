/**
 * Borders drawn as native-size pieces of one image, with graphic().
 *
 *   deno run -A examples/nine-slice/index.ts            # animate until q
 *   deno run -A examples/nine-slice/index.ts --at 37    # hold one frame
 *
 * Flags: --seconds N (quit after N), --log FILE (write terminal and timing info)
 */

import { deflateSync } from "node:zlib";
import {
  type Asset,
  type Bitmap,
  close,
  createInput,
  createTerm,
  detectTerminal,
  fixed,
  graphic,
  grow,
  type Op,
  open,
  rgba,
  text,
} from "../../mod.ts";

interface Style {
  radius: number;
  thickness: number;
  color: [number, number, number];
  /** Dash and gap length in pixels. */
  dash?: [number, number];
}

interface Frame {
  asset: Asset;
  slice: number;
}

let args = Deno.args;
let encoder = new TextEncoder();

await main();

async function main() {
  let { columns, rows } = Deno.consoleSize();
  let info = await detectTerminal({ env: Deno.env.toObject() });
  let term = await createTerm({ width: columns, height: rows, terminfo: info });
  let input = await createInput({ terminfo: info });

  Deno.stdin.setRaw(true);
  let reader = Deno.stdin.readable.getReader();
  write(info.probe);
  let deadline = performance.now() + 2000;
  let next = reader.read();
  for (let done = false; !done && performance.now() < deadline;) {
    let chunk = await Promise.race([next, sleep(500)]);
    if (!chunk?.value) break;
    next = reader.read();
    let { events } = input.scan(chunk.value);
    term.update(events);
    done = events.some((e) => e.type === "probe-complete");
  }
  let { cellSize, kittyGraphics } = term.capabilities;
  log({ columns, rows, cellSize, kittyGraphics });
  if (!cellSize || !kittyGraphics) {
    Deno.stdin.setRaw(false);
    console.log("needs kitty graphics and a reported cell size", {
      cellSize,
      kittyGraphics,
    });
    Deno.exit(1);
  }

  let unit = Math.max(1, Math.round(cellSize.height / 16));
  let add = (style: Style): Frame => {
    let { slice, ...bitmap } = raster(style);
    return { slice, asset: term.addAsset(bitmap) };
  };
  let frames = {
    solid: add({ radius: 12 * unit, thickness: unit, color: [97, 175, 239] }),
    thick: add({
      radius: 12 * unit,
      thickness: 4 * unit,
      color: [255, 0, 210],
    }),
    dashed: add({
      radius: 8 * unit,
      thickness: 2 * unit,
      color: [152, 195, 121],
      dash: [8 * unit, 4 * unit],
    }),
  };

  let running = true;
  (async () => {
    while (running) {
      let { value } = await next;
      next = reader.read();
      if (!value || value.includes(0x71) || value.includes(0x03)) {
        running = false;
      }
    }
  })();
  let seconds = Number(flag("--seconds") ?? 0);
  if (seconds) setTimeout(() => running = false, seconds * 1000);

  write("\x1b[?1049h\x1b[?25l\x1b[2J");
  let at = flag("--at");
  let count = 0, bytes = 0, first = 0, slowest = 0;
  let errors = new Set<string>();
  while (running) {
    let start = performance.now();
    let frame = at === undefined ? count : Number(at);
    let result = term.render(scene(frames, unit, cellSize.width, frame));
    for (let error of result.errors) errors.add(error.type);
    write(result.output);
    if (count === 0) first = result.output.length;
    else {
      bytes += result.output.length;
      slowest = Math.max(slowest, performance.now() - start);
    }
    count++;
    await sleep(1000 / 60);
  }
  log({
    frames: count,
    firstFrameBytes: first,
    bytesPerFrame: Math.round(bytes / Math.max(1, count - 1)),
    slowest,
    errors: [...errors],
  });
  for (let { asset } of Object.values(frames)) term.removeAsset(asset);
  write(term.render([]).output);
  write("\x1b[?25h\x1b[?1049l");
  Deno.stdin.setRaw(false);
  Deno.exit(0);
}

function scene(
  { solid, thick, dashed }: Record<"solid" | "thick" | "dashed", Frame>,
  unit: number,
  cellWidth: number,
  frame: number,
): Op[] {
  let wave = (1 - Math.cos(frame / 60)) / 2;
  let wide = 18 + Math.round(wave * 20 * cellWidth) / cellWidth;
  return [
    open("root", {
      layout: {
        width: grow(),
        height: grow(),
        direction: "ttb",
        gap: 1,
        padding: { left: 2, right: 2, top: 1, bottom: 1 },
      },
    }),
    ...row("borders", [
      box("solid", solid, "1px", {}),
      box("thick", thick, "4px", {}),
      box("dashed", dashed, "dashed", {}),
    ]),
    ...row("backgrounds", [
      box("filled", solid, "over its bg", { bg: rgba(40, 44, 52) }),
      box("outset", thick, "outset", {
        bg: rgba(40, 44, 52),
        outset: 6 * unit,
      }),
      box("badge", dashed, "under a badge", { badge: true }),
    ]),
    ...row("moving", [box("wide", thick, "grows by pixels", { width: wide })]),
    close(),
  ];
}

function row(id: string, boxes: Op[][]): Op[] {
  return [
    open(id, {
      layout: { width: grow(), height: fixed(5), direction: "ltr", gap: 3 },
    }),
    ...boxes.flat(),
    close(),
  ];
}

function box(
  id: string,
  { asset, slice }: Frame,
  label: string,
  props: { width?: number; bg?: number; outset?: number; badge?: boolean },
): Op[] {
  return [
    open(id, {
      bg: props.bg,
      layout: {
        width: props.width ? fixed(props.width) : grow(),
        height: fixed(5),
        direction: "ttb",
        padding: { left: 3, top: 2 },
      },
    }),
    graphic({ asset, slice, outset: props.outset }),
    text(label),
    ...(props.badge
      ? [
        open(`${id}-badge`, {
          bg: rgba(255, 0, 210),
          layout: { width: fixed(6), height: fixed(1) },
          floating: { attachTo: "parent", x: 3, y: 0 },
        }),
        text(" new ", { color: rgba(255, 255, 255) }),
        close(),
      ]
      : []),
    close(),
  ];
}

/** A rounded rectangle with a transparent middle, big enough to slice. */
function raster(style: Style): Bitmap & { slice: number } {
  let { radius: r, thickness: t, color, dash } = style;
  let slice = r + t;
  let period = dash ? dash[0] + dash[1] : 1;
  let run = Math.ceil(256 / period) * period;
  let size = run + 2 * slice;
  let pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let along = x >= slice && x < size - slice
        ? x - slice
        : y >= slice && y < size - slice
        ? y - slice
        : -1;
      if (dash && along >= 0 && (along + dash[0] / 2) % period >= dash[0]) {
        continue;
      }
      let px = x + 0.5, py = y + 0.5;
      let dx = Math.max(r - px, px - (size - r), 0);
      let dy = Math.max(r - py, py - (size - r), 0);
      let edge = Math.min(px, py, size - px, size - py);
      let depth = dx > 0 && dy > 0 ? r - Math.hypot(dx, dy) : edge;
      let cover = Math.min(clamp(depth + 0.5), clamp(t - depth + 0.5));
      if (cover > 0) {
        pixels.set([...color, Math.round(cover * 255)], (y * size + x) * 4);
      }
    }
  }
  return {
    slice,
    width: size,
    height: size,
    pixels: deflateSync(pixels),
    encoding: "deflate",
  };
}

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function flag(name: string): string | undefined {
  let at = args.indexOf(name);
  return at < 0 ? undefined : args[at + 1];
}

function log(data: unknown): void {
  let file = flag("--log");
  if (file) {
    Deno.writeTextFileSync(file, JSON.stringify(data) + "\n", { append: true });
  }
}

function write(output: string | Uint8Array): void {
  let bytes = typeof output === "string" ? encoder.encode(output) : output;
  while (bytes.length) bytes = bytes.subarray(Deno.stdout.writeSync(bytes));
}

function sleep(ms: number): Promise<undefined> {
  return new Promise((resolve) => setTimeout(() => resolve(undefined), ms));
}
