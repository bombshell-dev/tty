import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Capture,
  type EmulatorOptions,
  failedRecording,
  type Recording,
} from "ghostwright";
import type { TestContext } from "vitest";
import { kittyLayers } from "./browser/kitty.ts";

const native = ["darwin-arm64", "darwin-x64", "linux-x64"].includes(
  `${process.platform}-${process.arch}`,
);

export function evidence(
  { task, annotate }: Pick<TestContext, "task" | "annotate">,
) {
  let last: Uint8Array | undefined;
  let options: EmulatorOptions = {
    name: task.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, ""),
    artifacts: {
      directory: "../../build/terminal",
      retention: task.fails || process.env.RECORD_TERMINAL === "true"
        ? "on"
        : "retain-on-failure",
    },
  };

  if (native) {
    options.renderer = async (recording) => {
      let { ghostty } = await import("@ghostwright/ghostty");
      // Kitty offsets and bitmap dimensions are already in physical pixels.
      let result = await ghostty({ pixelRatio: 1 })(recording);
      last = result.images.at(-1);
      return result;
    };
  }

  async function attachFiles(directory: string, recording?: Recording) {
    if (recording && process.env.TERMINAL_BROWSER === "true") {
      let overlays = await kittyLayers(recording);
      await annotate("Ghostwright terminal", {
        body: Buffer.from(
          JSON.stringify({ title: task.name, recording, overlays }),
        ),
        contentType: "application/json",
      });
    }
    if (last) {
      await annotate("Native Ghostty frame", {
        body: last,
        contentType: "image/png",
      });
    }
    await annotate("Ghostwright replay", {
      body: await readFile(join(directory, "replay.html")),
      contentType: "text/html",
    });
  }

  return {
    options,
    async attach(capture: Promise<Capture>) {
      let clip;
      try {
        clip = await capture;
      } catch (error) {
        if (
          error instanceof Error && "artifactPath" in error &&
          typeof error.artifactPath === "string"
        ) {
          console.error("Failed capture", error.artifactPath);
          // A missing attachment must never hide the original assertion.
          await attachFiles(error.artifactPath, failedRecording(error)).catch(
            console.error,
          );
        }
        throw error;
      }
      if (clip.artifactPath) {
        await attachFiles(clip.artifactPath, clip.recording);
      }
    },
  };
}
