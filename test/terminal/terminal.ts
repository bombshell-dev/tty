import {
  createEmulator,
  type EmulatorExecution,
  type Frame,
  type Viewport,
} from "ghostwright";
import { expect, type TestContext } from "vitest";
import {
  createTerm,
  type Op,
  type RenderInfo,
  type TerminalInfo,
} from "../../mod.ts";
import { TRUECOLOR_INFO } from "../caps.ts";
import { evidence } from "./evidence.ts";

const VIEWPORT = { columns: 12, rows: 7 };

export const KITTY = {
  type: "capability",
  key: "kitty-graphics",
  value: true,
} as const;

export function cellSize(width: number, height: number) {
  return {
    type: "capability",
    key: "cell-size",
    value: { width, height },
  } as const;
}

interface DrawScope {
  draw(ops: Op[]): Promise<Uint8Array>;
  frame: Frame<EmulatorExecution>;
}

export async function fixture(
  test: TestContext,
  { viewport = VIEWPORT, terminfo = TRUECOLOR_INFO }: {
    viewport?: Viewport & typeof VIEWPORT;
    terminfo?: TerminalInfo;
  } = {},
) {
  let term = await createTerm({
    width: viewport.columns,
    height: viewport.rows,
    terminfo,
  });
  let report = evidence(test);
  let emulator = await createEmulator({
    viewport,
    ...report.options,
  });
  let { screen } = emulator;
  let info: RenderInfo;

  function bounds(id: string) {
    let element = info?.get(id);
    if (!element) {
      throw new Error(`Missing TTY element "${id}"`);
    }
    return element.bounds;
  }

  function render(ops: Op[], deltaTime = 0) {
    let result = term.render(ops, { deltaTime });
    expect(result.errors).toEqual([]);
    emulator.write(result.output);
    info = result.info;
    return result.output;
  }

  return {
    screen,
    bounds,
    render,
    update: term.update,
    term,
    async resize(
      next: Required<
        Pick<Viewport, "columns" | "rows" | "cellWidth" | "cellHeight">
      >,
    ) {
      await emulator.resize(next);
      term.update([
        { type: "resize", width: next.columns, height: next.rows },
        cellSize(next.cellWidth, next.cellHeight),
      ]);
    },
    graphics: emulator.graphics,
    async capture(body: (scope: DrawScope) => Promise<void>) {
      await report.attach(emulator.capture(({ frame }) =>
        body({
          frame,
          draw: (ops) => frame(0, () => render(ops)),
        })
      ));
    },
    element(id: string) {
      let { x, y, width, height } = bounds(id);
      let column = firstCell(x);
      let row = firstCell(y);
      return screen.region({
        column,
        row,
        width: firstCell(x + width) - column,
        height: firstCell(y + height) - row,
      });
    },
    // The cell between two fractional edges can belong to neither box.
    between(first: string, second: string) {
      let a = bounds(first);
      let b = bounds(second);
      let left = Math.max(a.x, b.x);
      let right = Math.min(a.x + a.width, b.x + b.width);
      let top = Math.max(a.y, b.y);
      let bottom = Math.min(a.y + a.height, b.y + b.height);
      return screen.cell(
        Math.floor((left + right) / 2),
        Math.floor((top + bottom) / 2),
      );
    },
    [Symbol.asyncDispose]: () => emulator.close(),
  };
}

// TTY covers a cell when its center lies inside the box (§7.11).
function firstCell(edge: number) {
  return Math.ceil(edge - 0.5);
}
