/**
 * img — the graphics tier ladder (graphics-spec).
 *
 * One registry image rendered four ways, side by side:
 *
 *   auto   the ladder: kitty pixels when the terminal answers the graphics
 *          probe, shape-aware ascii art otherwise
 *   kitty  kitty forced; without evidence it falls through to ascii
 *   ascii  forced character art
 *   alt    forced alt text
 *
 * The status line counts what each frame wrote: transmissions, placements,
 * and deletions. Cleanup never leaves through update() or removeImage();
 * it shows up as deletions at the head of the next frame (§5.7).
 *
 * Keys:
 *   1/2/3     switch the image: sphere / alpha checker / plasma
 *   k         fold a kitty-graphics denial (pixels deleted next frame)
 *   g         re-send the probe to recover real evidence
 *   a         pause/resume the plasma's per-tick setImage()
 *   x         removeImage + setImage the active image (delete, re-send)
 *   q/Ctrl+C  quit
 *
 * Run: deno run examples/img/index.ts
 */
import { Buffer } from "node:buffer";
import process from "node:process";
import {
  createChannel,
  each,
  ensure,
  main,
  type Operation,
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
  grow,
  img,
  type Op,
  open,
  type RuntimeCapabilities,
  text,
} from "../../mod.ts";
import { alternateBuffer, cursor, settings } from "../../settings.ts";
import { useInput } from "../use-input.ts";
import { useStdin } from "../use-stdin.ts";
import { checker, type Image, plasma, sphere } from "./images.ts";

const IMAGES: { id: number; name: string; alt: string; make(): Image }[] = [
  {
    id: 1,
    name: "sphere",
    alt: "a shaded sphere on a dark grid",
    make: () => sphere(64),
  },
  {
    id: 2,
    name: "checker",
    alt: "a saturated checkerboard with round holes",
    make: () => checker(64),
  },
  {
    id: 3,
    name: "plasma",
    alt: "a drifting plasma field",
    make: () => plasma(64),
  },
];

const PANELS = ["auto", "kitty", "ascii", "alt"] as const;

interface State {
  width: number;
  height: number;
  active: number;
  animate: boolean;
  last: string;
}

await main(function* () {
  let { columns, rows } = terminalSize();
  let info = yield* until(detectTerminal());

  setRawMode(true);
  let stdin = yield* useStdin();
  let input = useInput(stdin, { terminfo: info });

  let term = yield* until(
    createTerm({ width: columns, height: rows, terminfo: info }),
  );

  let tty = settings(alternateBuffer(), cursor(false));
  writeStdout(tty.apply);
  // The kitty-graphics reply arrives through scan() as a CapabilityEvent
  // and is folded into term.update() below.
  writeStdout(info.probe);

  for (let image of IMAGES) {
    term.setImage(image.id, image.make());
  }

  let state: State = {
    width: columns,
    height: rows,
    active: 0,
    animate: true,
    last: "",
  };

  function draw(): void {
    let { output } = term.render(frame(state, term.capabilities));
    state.last = describe(output);
    writeStdout(output);
  }

  yield* ensure(() => {
    // Removal queues the terminal-side deletions; one last render flushes
    // them before the screen is restored.
    for (let image of IMAGES) term.removeImage(image.id);
    writeStdout(term.render([]).output);
    setRawMode(false);
    writeStdout(tty.revert);
  });

  draw();

  for (let event of yield* each(merge(input, ticker(100)))) {
    if (typeof event === "number") {
      if (state.animate && IMAGES[state.active].name === "plasma") {
        term.setImage(3, plasma(64, event / 1000));
        draw();
      }
      yield* each.next();
      continue;
    }

    if (event.type === "keydown") {
      if (event.key === "q" || (event.ctrl && event.key === "c")) break;
      if (event.key === "1") state.active = 0;
      if (event.key === "2") state.active = 1;
      if (event.key === "3") state.active = 2;
      if (event.key === "a") state.animate = !state.animate;
      if (event.key === "g") writeStdout(info.probe);
      if (event.key === "k") {
        term.update([{
          type: "capability",
          key: "kitty-graphics",
          value: false,
        }]);
      }
      if (event.key === "x") {
        let image = IMAGES[state.active];
        term.removeImage(image.id);
        term.setImage(image.id, image.make());
      }
    }
    if (event.type === "capability") {
      term.update([event]);
    }
    if (event.type === "resize") {
      state.width = event.width;
      state.height = event.height;
      term.update([event]);
    }

    draw();
    yield* each.next();
  }
});

function frame(state: State, caps: RuntimeCapabilities): Op[] {
  let { width, height } = state;
  let image = IMAGES[state.active];
  let w4 = Math.floor(width / 4);
  let panelH = Math.max(3, height - 4);
  let ops: Op[] = [
    open("root", {
      layout: { width: fixed(width), height: fixed(height), direction: "ttb" },
    }),
    open("title", {
      layout: { width: grow(), height: fixed(1) },
      bg: "#14141c",
    }),
    text(
      ` img · ${image.name} · kitty-graphics ${
        caps.kittyGraphics ? "on" : "off"
      } · sync-output ${caps.syncOutput ? "on" : "off"}`.slice(0, width - 1),
      { color: "#e6e6eb" },
    ),
    close(),
    open("labels", {
      layout: { width: grow(), height: fixed(1), direction: "ltr" },
    }),
  ];
  for (let panel of PANELS) {
    ops.push(
      open(`label:${panel}`, {
        layout: { width: fixed(w4), height: fixed(1) },
      }),
      text(` ${label(panel, caps)}`, { color: "#96dca0" }),
      close(),
    );
  }
  ops.push(
    close(),
    open("panels", {
      layout: { width: grow(), height: fixed(panelH), direction: "ltr" },
    }),
  );
  for (let panel of PANELS) {
    ops.push(
      open(`panel:${panel}`, {
        layout: {
          width: fixed(w4),
          height: fixed(panelH),
          alignX: "center",
          alignY: "center",
        },
        border: { color: "#464654", left: 1, right: 1, top: 1, bottom: 1 },
      }),
      img(`img:${panel}`, {
        image: image.id,
        alt: image.alt,
        variant: panel,
        width: fixed(Math.max(4, w4 - 2)),
        height: fixed(Math.max(1, panelH - 2)),
        bg: "#0c0c10",
      }),
      close(),
    );
  }
  ops.push(
    close(),
    open("frame-stats", { layout: { width: grow(), height: fixed(1) } }),
    text(` last frame: ${state.last}`.slice(0, width - 1), {
      color: "#a0a0b4",
    }),
    close(),
    open("status", {
      layout: { width: grow(), height: fixed(1) },
      bg: "#14141c",
    }),
    text(
      " 1/2/3 image · k deny · g probe · a animate · x remove+set · q quit"
        .slice(0, width - 1),
      { color: "#78788c" },
    ),
    close(),
    close(),
  );
  return ops;
}

function label(panel: (typeof PANELS)[number], caps: RuntimeCapabilities) {
  if (panel === "auto") {
    return caps.kittyGraphics ? "auto → kitty" : "auto → ascii";
  }
  if (panel === "kitty") return caps.kittyGraphics ? "kitty" : "kitty → ascii";
  return panel;
}

/** What a frame's bytes contain, counted from its kitty control blocks. */
function describe(output: Uint8Array): string {
  let s = new TextDecoder().decode(output);
  let count = (block: string) => s.split(`\x1b_G${block}`).length - 1;
  let tx = count("a=t,");
  let place = count("a=p,");
  let freed = count("a=d,d=I,");
  let scoped = count("a=d,d=i,");
  return `${output.length} bytes · ${tx} transmitted · ${place} placed · ${freed} freed · ${scoped} placement deletes`;
}

function terminalSize(): { columns: number; rows: number } {
  return process.stdout.isTTY
    ? { columns: process.stdout.columns ?? 80, rows: process.stdout.rows ?? 24 }
    : { columns: 80, rows: 24 };
}

function setRawMode(enabled: boolean): void {
  if (process.stdin.isTTY && typeof process.stdin.setRawMode === "function") {
    process.stdin.setRawMode(enabled);
  }
}

function writeStdout(bytes: Uint8Array): void {
  process.stdout.write(Buffer.from(bytes));
}

function ticker(interval: number): Stream<number, void> {
  return resource(function* (provide) {
    let ch = createChannel<number, void>();
    yield* spawn(function* () {
      while (true) {
        yield* sleep(interval);
        yield* ch.send(performance.now());
      }
    });
    let sub = yield* ch;
    yield* race([provide(sub), drain(ch)]);
  });
}

function* drain<T, TClose>(stream: Stream<T, TClose>): Operation<void> {
  for (let _ of yield* each(stream)) {
    yield* each.next();
  }
}

function merge<A, B, TClose>(
  a: Stream<A, TClose>,
  b: Stream<B, TClose>,
): Stream<A | B, TClose> {
  return resource(function* (provide) {
    let subscription = { a: yield* a, b: yield* b };
    return yield* provide({
      *next() {
        return yield* race([subscription.a.next(), subscription.b.next()]);
      },
    });
  });
}
