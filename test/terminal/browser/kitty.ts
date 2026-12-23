import { createCanvas } from "@napi-rs/canvas";
import { createEmulator, type Emulator, type Recording } from "ghostwright";
import { presentationFrames } from "ghostwright/viewer";

// Replay through Ghostwright to read the image bytes before later frames
// replace or delete them. Each presentation mark includes all preceding writes.
export async function kittyLayers(recording: Recording) {
  let { columns, rows, cellWidth, cellHeight } = recording.viewport;
  await using display = await createEmulator({
    viewport: { columns, rows, cellWidth, cellHeight },
  });
  let overlays: (string | null)[] = [];
  let index = 0;
  for (let { eventCount } of presentationFrames(recording)) {
    while (index < eventCount) {
      let event = recording.events[index++];
      if (event.kind === "output") {
        display.write(Buffer.from(event.base64, "base64"));
      }
      if (event.kind === "resize") {
        let { columns, rows, cellWidth, cellHeight } = event.viewport;
        await display.resize({ columns, rows, cellWidth, cellHeight });
      }
    }
    overlays.push(await layerFor(display));
  }
  return overlays;
}

async function layerFor(display: Emulator) {
  let { viewport, graphics } = display.screen.current();
  if (!graphics.placements.length) return null;
  let { widthPixels, heightPixels, columns, rows } = viewport;
  let cw = widthPixels / columns;
  let ch = heightPixels / rows;
  let overlay = createCanvas(widthPixels, heightPixels);
  let layer = overlay.getContext("2d");
  layer.imageSmoothingEnabled = false;
  for (let p of graphics.placements.toSorted((a, b) => a.z - b.z)) {
    let { column, row } = p.viewport;
    if (
      column === undefined || row === undefined || !p.renderedPixels ||
      (p.image?.format !== "rgb" && p.image?.format !== "rgba")
    ) continue;
    let rgb = await display.graphics.copyImageData(p.imageId);
    if (!rgb) continue;
    let bitmap = createCanvas(p.image.width, p.image.height);
    let brush = bitmap.getContext("2d");
    let { width, height } = p.image;
    let pixels = brush.createImageData(width, height);
    let stride = p.image.format === "rgba" ? 4 : 3;
    for (let i = 0, j = 0; i < rgb.length; i += stride, j += 4) {
      pixels.data[j] = rgb[i];
      pixels.data[j + 1] = rgb[i + 1];
      pixels.data[j + 2] = rgb[i + 2];
      pixels.data[j + 3] = stride === 4 ? rgb[i + 3] : 255;
    }
    brush.putImageData(pixels, 0, 0);
    layer.drawImage(
      bitmap,
      p.source.x,
      p.source.y,
      p.source.width,
      p.source.height,
      column * cw + p.offset.xPixels,
      row * ch + p.offset.yPixels,
      p.renderedPixels.width,
      p.renderedPixels.height,
    );
  }
  return overlay.toBuffer("image/png").toString("base64");
}
