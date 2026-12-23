import { createCanvas, Image } from "@napi-rs/canvas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { kittyLayers } from "./kitty.ts";
import { openDisplay } from "./player.ts";

// Run the actual WASM parser and canvas renderer on a headless canvas.
beforeEach(() => {
  vi.stubGlobal("self", { location: "http://localhost/" });
  vi.stubGlobal("Image", Image);
  vi.stubGlobal("document", {
    createElement: () => Object.assign(createCanvas(1, 1), { style: {} }),
  });
});
afterEach(() => vi.unstubAllGlobals());

it("keeps explicit cursor commands and hides the default caret at every zoom", async () => {
  let canvas = createCanvas(40, 40);
  let display = await openDisplay(canvas as unknown as HTMLCanvasElement, {
    recording: {
      version: 1,
      viewport: { columns: 4, rows: 2, widthPixels: 40, heightPixels: 40 },
      events: [
        {
          kind: "output",
          timestamp: 0,
          base64: btoa("\x1b[48;2;255;0;0m    \r"),
        },
        { kind: "output", timestamp: 10, base64: btoa("\x1b[?25h") },
      ],
    },
    overlays: [null, null],
  });
  try {
    for (let scale of [1, 2, 4]) {
      let pixel = (frame: number) => {
        display.show(frame, true, scale);
        return [
          ...canvas.getContext("2d").getImageData(scale, scale, 1, 1).data,
        ];
      };
      expect(pixel(0)).toEqual([255, 0, 0, 255]);
      expect(canvas.width).toBe(40 * scale);
      expect(canvas.height).toBe(40 * scale);
      expect(pixel(1)).toEqual([255, 255, 255, 255]);
    }
  } finally {
    display.dispose();
  }
});

it("seeks across a resize, including a draw with no new bytes", async () => {
  let canvas = createCanvas(40, 40);
  let blue = Buffer.alloc(5 * 5 * 3, Buffer.from([0, 0, 255])).toString(
    "base64",
  );
  let viewport = {
    columns: 4,
    rows: 2,
    widthPixels: 40,
    heightPixels: 40,
  };
  let recording = {
    version: 1,
    viewport,
    events: [
      {
        kind: "output",
        timestamp: 0,
        base64: btoa("\x1b[48;2;255;0;0m   "),
      },
      {
        kind: "output",
        timestamp: 10,
        base64: btoa(`\r\x1b_Ga=T,f=24,s=5,v=5,i=1;${blue}\x1b\\`),
      },
      {
        kind: "resize",
        timestamp: 50,
        viewport: {
          columns: 6,
          rows: 4,
          cellWidth: 9,
          cellHeight: 19,
          widthPixels: 54,
          heightPixels: 76,
        },
      },
      {
        kind: "output",
        timestamp: 50,
        base64: btoa("\x1b_Ga=d,d=A;\x1b\\\x1b[H\x1b[48;2;0;255;0m   "),
      },
    ],
    frames: [
      { timestamp: 0, eventCount: 1 },
      { timestamp: 10, eventCount: 2 },
      { timestamp: 25, eventCount: 2 },
      { timestamp: 50, eventCount: 4 },
    ],
  } as const;
  let display = await openDisplay(canvas as unknown as HTMLCanvasElement, {
    recording,
    overlays: await kittyLayers(recording),
  });
  try {
    let sample = (i: number, graphics = true) => {
      display.show(i, graphics);
      let pixel = canvas.getContext("2d").getImageData(2, 2, 1, 1);
      return [canvas.width, canvas.height, ...pixel.data];
    };
    expect(sample(3)).toEqual([54, 76, 0, 255, 0, 255]);
    expect(sample(2)).toEqual([40, 40, 0, 0, 255, 255]);
    expect(sample(1)).toEqual([40, 40, 0, 0, 255, 255]);
    display.show(1, true, 2);
    let pixels = canvas.getContext("2d").getImageData(9, 3, 2, 1).data;
    expect([...pixels]).toEqual([0, 0, 255, 255, 255, 0, 0, 255]);
    expect(sample(1, false)).toEqual([40, 40, 255, 0, 0, 255]);
    expect(sample(0)).toEqual([40, 40, 255, 0, 0, 255]);
    expect(sample(3)).toEqual([54, 76, 0, 255, 0, 255]);
  } finally {
    display.dispose();
  }
});

it("limits the backing canvas at high zoom without changing the grid", async () => {
  let canvas = createCanvas(1, 1);
  let viewport = { columns: 128, rows: 1, widthPixels: 1280, heightPixels: 20 };
  let display = await openDisplay(canvas as unknown as HTMLCanvasElement, {
    recording: {
      version: 1,
      viewport,
      events: [{ kind: "output", timestamp: 0, base64: btoa("a") }],
    },
    overlays: [null],
  });
  try {
    expect(display.show(0, true, 8)).toMatchObject(viewport);
    expect([canvas.width, canvas.height]).toEqual([3840, 60]);
  } finally {
    display.dispose();
  }
});

it("composites RGBA images in paint order and preserves transparency", async () => {
  let canvas = createCanvas(10, 20);
  let image = (id: number, z: number, rgba: number[]) =>
    `\x1b_Ga=T,f=32,s=1,v=1,i=${id},z=${z},C=1;${
      Buffer.from(rgba).toString("base64")
    }\x1b\\`;
  let recording = {
    version: 1,
    viewport: { columns: 1, rows: 1, widthPixels: 10, heightPixels: 20 },
    events: [{
      kind: "output",
      timestamp: 0,
      base64: btoa(
        image(1, -1, [0, 0, 255, 128]) + image(2, -2, [255, 0, 0, 255]),
      ),
    }],
  } as const;
  let display = await openDisplay(canvas as unknown as HTMLCanvasElement, {
    recording,
    overlays: await kittyLayers(recording),
  });
  try {
    display.show(0);
    expect([...canvas.getContext("2d").getImageData(0, 0, 1, 1).data])
      .toEqual([127, 0, 128, 255]);
  } finally {
    display.dispose();
  }
});
