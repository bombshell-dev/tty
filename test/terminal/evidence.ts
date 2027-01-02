import { terminalReport } from "ghostwright/vitest/reporter";
import type { TestContext } from "vitest";

const native = ["darwin-arm64", "darwin-x64", "linux-x64"].includes(
  `${process.platform}-${process.arch}`,
);

async function renderer() {
  if (!native) return;
  try {
    import.meta.resolve("@ghostwright/ghostty");
  } catch {
    return;
  }
  let { ghostty } = await import("@ghostwright/ghostty");
  // Kitty offsets and bitmap dimensions are already in physical pixels.
  return ghostty({ pixelRatio: 1 });
}

const render = await renderer();

export function evidence(test: Pick<TestContext, "task" | "annotate">) {
  return terminalReport(test, {
    browser: process.env.TERMINAL_BROWSER === "true",
    artifacts: {
      directory: "../../build/terminal",
      retention: test.task.fails || process.env.RECORD_TERMINAL === "true"
        ? "on"
        : "retain-on-failure",
    },
    renderer: render,
  });
}
