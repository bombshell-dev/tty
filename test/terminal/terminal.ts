import {
  createTerminal,
  type Frame,
  type InProcessExecution,
  regionLocator,
} from "ghostwright";
import { withTerminalMatchers } from "ghostwright/deno";
import {
  createTerm,
  type Op,
  type RenderInfo,
  type TerminalInfo,
} from "../../mod.ts";
import { TRUECOLOR_INFO } from "../caps.ts";
import { expect as base } from "../suite.ts";

export const expect = withTerminalMatchers(base);

const VIEWPORT = { columns: 12, rows: 7 };

interface DrawScope {
  draw(ops: Op[]): Promise<void>;
  frame: Frame<InProcessExecution>;
}

export async function fixture(
  test: Deno.TestContext,
  { viewport = VIEWPORT, terminfo = TRUECOLOR_INFO }: {
    viewport?: typeof VIEWPORT;
    terminfo?: TerminalInfo;
  } = {},
) {
  let term = await createTerm({
    width: viewport.columns,
    height: viewport.rows,
    terminfo,
  });
  let terminal = await createTerminal({
    viewport,
    name: test.name.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    artifacts: Deno.args.includes("--artifacts")
      ? {
        directory: "build/terminal",
        retention: Deno.args.includes("--record") ? "on" : "retain-on-failure",
      }
      : undefined,
  });
  let { screen } = terminal;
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
    terminal.appIO.output.write(result.output);
    info = result.info;
  }

  return {
    screen,
    render,
    async capture(body: (scope: DrawScope) => Promise<void>) {
      try {
        let clip = await terminal.capture(({ frame }) =>
          body({
            frame,
            draw: (ops) => frame(0, () => render(ops)),
          })
        );
        if (clip.artifactPath) console.log("Replay", clip.artifactPath);
      } catch (error) {
        if (error instanceof Error && "artifactPath" in error) {
          console.error("Failed capture", error.artifactPath);
        }
        throw error;
      }
    },
    element(id: string) {
      let { x, y, width, height } = bounds(id);
      let column = firstCell(x);
      let row = firstCell(y);
      return screen.getBy(regionLocator({
        column,
        row,
        width: firstCell(x + width) - column,
        height: firstCell(y + height) - row,
      }));
    },
    // The cell between two fractional edges can belong to neither box.
    between(first: string, second: string) {
      let a = bounds(first);
      let b = bounds(second);
      let left = Math.max(a.x, b.x);
      let right = Math.min(a.x + a.width, b.x + b.width);
      let top = Math.max(a.y, b.y);
      let bottom = Math.min(a.y + a.height, b.y + b.height);
      return screen.getBy(regionLocator({
        column: Math.floor((left + right) / 2),
        row: Math.floor((top + bottom) / 2),
        width: 1,
        height: 1,
      }));
    },
    [Symbol.asyncDispose]: () => terminal.close(),
  };
}

// TTY covers a cell when its center lies inside the box (§7.11).
function firstCell(edge: number) {
  return Math.ceil(edge - 0.5);
}
