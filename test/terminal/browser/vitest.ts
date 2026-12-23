/// <reference lib="dom" />
// Keep Vitest's report intact. Only open a terminal for an explicit trace
// request, and release its resources on close, test selection or rerun.
function traceButton(source: string) {
  let tools = document.createElement("div");
  tools.className = "terminal-trace";
  tools.innerHTML = `
    <button type="button" aria-haspopup="dialog"
      class="m-2 flex items-center gap-2 rounded bg-yellow-500/10 px-3 py-2 text-sm text-yellow-500 hover:bg-yellow-500/20">
      <span class="i-carbon:play-outline block"></span> Open terminal trace
    </button>
    <dialog aria-label="Terminal trace">
      <header>
        <strong>Terminal trace</strong>
        <a download="Ghostwright-terminal.json">Download JSON</a>
        <button type="button" aria-label="Close terminal trace" autofocus>×</button>
      </header>
      <div class="trace-content"></div>
    </dialog>`;
  let dialog = tools.querySelector("dialog")!;
  let content = tools.querySelector(".trace-content")!;
  let [open, close] = tools.querySelectorAll("button");
  tools.querySelector("a")!.href = source;
  open.onclick = async () => {
    dialog.showModal();
    content.textContent = "Opening terminal…";
    try {
      let { TerminalReplay } = await import("./viewer.ts");
      if (!dialog.open || !dialog.isConnected) return;
      let player = new TerminalReplay();
      content.replaceChildren(player);
      await player.load(source);
    } catch (error) {
      content.textContent =
        "Trace unavailable. The report includes a standalone HTML replay.";
      console.error(error);
    }
  };
  close.onclick = () => dialog.close();
  dialog.onclose = () => content.replaceChildren();
  return tools;
}

// The recording is a Vitest annotation. The final PNG and portable replay
// remain visible even when this adapter cannot find the annotation.
let current: HTMLAnchorElement | null;
let source: string | undefined;
let tools: HTMLElement | undefined;
function refresh() {
  let link = document.querySelector<HTMLAnchorElement>(
    '[data-testid="report"] [role="note"] a[download="Ghostwright-terminal.json"][href^="data:application/json;"]',
  );
  if (link === current && link?.href === source && tools?.isConnected) return;
  tools?.remove();
  tools = undefined;
  current = link;
  source = link?.href;
  let note = link?.closest('[role="note"]');
  if (!note || !source) return;
  tools = traceButton(source);
  note.before(tools);
}

let style = document.createElement("style");
style.textContent = `
  .terminal-trace + [role="note"]:has(a[download="Ghostwright-terminal.json"]) { display: none; }
  .terminal-trace dialog {
    margin: auto; padding: 0; width: min(1200px, 96vw); max-width: 96vw;
    max-height: 94dvh; overflow: auto; color: #d2d8df; background: #16181d;
    border: 1px solid #3a3e49; border-radius: 12px; box-shadow: 0 20px 65px #0004;
  }
  .terminal-trace dialog::backdrop { background: #0a0d14a8; }
  .terminal-trace header {
    display: flex; align-items: center; gap: 16px; padding: 10px 16px;
    border-bottom: 1px solid #363940; font-size: 14px;
  }
  .terminal-trace header a { margin-left: auto; color: #c5ec91; font-size: 13px; }
  .terminal-trace header button { font: 24px/1 system-ui; width: 28px; cursor: pointer; }
  .terminal-trace .trace-content { padding: 12px; }
`;
document.head.append(style);
new MutationObserver(refresh).observe(document.querySelector("#app")!, {
  childList: true,
  subtree: true,
  attributes: true,
  attributeFilter: ["href", "download"],
});
refresh();
