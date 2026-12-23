import { build } from "vite";
import type { Plugin } from "vitest/config";

// Vitest transforms modules for its test workers. Bundle the browser entry
// separately, including ghostty-web's WASM, without changing that pipeline.
async function viewerScripts() {
  let result = await build({
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      lib: { entry: "browser/vitest.ts", formats: ["es"] },
      rolldownOptions: { output: { entryFileNames: "report.js" } },
    },
  });
  let bundle = Array.isArray(result) ? result[0] : result;
  if (!("output" in bundle)) throw Error("Expected a browser bundle");
  let files = new Map<string, string>();
  for (let item of bundle.output) {
    if (item.type === "chunk") files.set(item.fileName, item.code);
  }
  return files;
}

// @vitest/ui 5 serves its own index outside Vite's transformIndexHtml.
// Decorate only its authenticated HTML response. Vitest still owns the
// token, test selection, reruns and delivery of all recording data.
export function terminalPanel(): Plugin {
  return {
    name: "ghostwright:terminal-panel",
    configureServer(server) {
      let scripts: ReturnType<typeof viewerScripts> | undefined;
      server.middlewares.use((request, response, next) => {
        let path = request.url?.split("?")[0];
        if (path?.startsWith("/ghostwright-viewer/")) {
          scripts ??= viewerScripts();
          scripts.then((files) => {
            let source = files.get(path.slice("/ghostwright-viewer/".length));
            if (!source) return next();
            response.setHeader("Content-Type", "text/javascript");
            response.end(source);
          }, next);
          return;
        }
        if (path === "/__vitest__/") {
          let write = response.write.bind(response);
          response.write = (chunk: unknown, ...args: []) => {
            if (typeof chunk === "string" && response.statusCode === 200) {
              chunk = chunk.replace(
                "</head>",
                '<script type="module" src="/ghostwright-viewer/report.js"></script></head>',
              );
            }
            return write(chunk, ...args);
          };
        }
        next();
      });
    },
  };
}
