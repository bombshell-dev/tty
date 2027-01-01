import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import { terminalPanel } from "ghostwright/vitest/reporter";

export default defineConfig(({ mode }) => {
  let browser = mode === "record";
  let report = mode === "report";
  return {
    plugins: browser ? [terminalPanel()] : [],
    test: {
      fileParallelism: false,
      // The renderer build is outside the Vitest workspace.
      forceRerunTriggers: [
        ...configDefaults.forceRerunTriggers,
        fileURLToPath(new URL("../../wasm.ts", import.meta.url)),
      ],
      // Allow the native renderer to report its own 30-second timeout.
      testTimeout: browser || report ? 35_000 : undefined,
      env: {
        RECORD_TERMINAL: String(browser || report),
        TERMINAL_BROWSER: String(browser),
      },
      reporters: report
        ? [
          "default",
          ["html", {
            outputDir: "../../build/terminal/report",
            singleFile: true,
          }],
        ]
        : ["default"],
    },
  };
});
