import type { AppIO } from "ghostwright";
import { test } from "ghostwright/vitest";
import { expect } from "vitest";
import {
  close,
  createInput,
  createTerm,
  fixed,
  graphic,
  grow,
  open,
} from "../../mod.ts";
import { trueColorDetect } from "../caps.ts";
import { evidence } from "./evidence.ts";

// Kitty 0.41.1 on Linux, DejaVu Sans Mono at 11.5, 12 and 14 pt.
// A 3×3 card starts half a cell from the origin. Round each edge separately.
const cases = [
  [96, 11.5, 9, 19, { x: 5, y: 10, width: 27, height: 57 }],
  [96, 12, 10, 19, { x: 5, y: 10, width: 30, height: 57 }],
  [96, 14, 11, 23, { x: 6, y: 12, width: 33, height: 69 }],
  [144, 11.5, 14, 28, { x: 7, y: 14, width: 42, height: 84 }],
  [144, 12, 14, 29, { x: 7, y: 15, width: 42, height: 87 }],
  [144, 14, 17, 34, { x: 9, y: 17, width: 51, height: 102 }],
  [192, 11.5, 18, 37, { x: 9, y: 19, width: 54, height: 111 }],
  [192, 12, 19, 38, { x: 10, y: 19, width: 57, height: 114 }],
  [192, 14, 22, 45, { x: 11, y: 23, width: 66, height: 135 }],
] as const;

const hasPty = ["linux", "darwin"].includes(process.platform) &&
  ["x64", "arm64"].includes(process.arch);

for (let [dpi, pt, cellWidth, cellHeight, expected] of cases) {
  let name =
    `rounds card edges at ${dpi} DPI, ${pt} pt (${cellWidth}×${cellHeight} px)`;
  test.skipIf(!hasPty)(name, async ({ createTerminal, task, annotate }) => {
    let report = evidence({ task, annotate });
    let terminal = await createTerminal({
      viewport: { columns: 12, rows: 7, cellWidth, cellHeight },
      ...report.options,
    });
    await report.attach(terminal.capture(async ({ frame }) => {
      let app = terminal.run(drawCard, { manual: true });
      let ready = await app.ready;
      if (!ready) throw new Error("Missing capability checkpoint");
      expect(ready).toMatchObject({
        kittyGraphics: true,
        cellSize: { width: cellWidth, height: cellHeight },
      });

      await frame(0, () => app.next());
      let { x, y, width, height } = expected;
      let { placements } = terminal.screen.current().graphics;
      expect(placements).toHaveLength(2);
      let [card, logo] = placements.toSorted((a, b) => a.z - b.z);
      expect(logo.imageId).toBe(ready.logoId);
      expect(card.imageId).not.toBe(logo.imageId);
      expect(card.z).toBeLessThan(logo.z);
      for (let image of [card, logo]) {
        expect(image.viewport).toEqual({ column: 0, row: 0, visible: true });
        expect(image.offset).toEqual({ xPixels: x, yPixels: y });
        expect(image.renderedPixels).toEqual({ width, height });
      }
    }));
  });
}

async function* drawCard({ input, output }: AppIO) {
  let terminfo = await trueColorDetect();
  let parser = await createInput({ terminfo });
  let term = await createTerm({
    width: output.columns,
    height: output.rows,
    terminfo,
  });

  let wasRaw = input.isRaw;
  input.setRawMode(true);
  try {
    output.write(terminfo.probe);
    for await (let bytes of input.iterator({ destroyOnReturn: false })) {
      let { events } = parser.scan(bytes);
      term.update(events);
      if (events.some((event) => event.type === "probe-complete")) break;
    }
    // Both assets are larger than the card. TTY crops each to the same box.
    let red = new Uint8Array(72 * 144 * 4);
    for (let i = 0; i < red.length; i += 4) red[i] = red[i + 3] = 255;
    let background = term.addAsset({ width: 72, height: 144, pixels: red });
    let logo = term.addAsset({
      width: 72,
      height: 144,
      pixels: new Uint8Array(72 * 144 * 4).fill(128),
    });
    yield { ...term.capabilities, logoId: logo.id };

    let frame = term.render([
      open("root", {
        layout: { width: grow(), height: grow() },
        bg: "#121216",
      }),
      open("card", {
        floating: { x: 0.5, y: 0.5, attachTo: "parent" },
        layout: { width: fixed(3), height: fixed(3) },
        transition: { duration: 0.5, properties: ["position"] },
      }),
      graphic({ asset: background }),
      graphic({ asset: logo }),
      close(),
      close(),
    ]);
    expect(frame.errors).toEqual([]);
    output.write(frame.output);
    yield;
  } finally {
    input.setRawMode(wasRaw);
  }
}
