// Window title (renderer-spec §7.12).

// XTWINOPS 22/23 with Ps2 = 2 push and pop the window title.
const PUSH = "\x1b[22;2t";
const POP = "\x1b[23;2t";

// C0, DEL, and C1 controls could end the OSC string early and inject sequences.
// deno-lint-ignore no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f]/g;

const encoder = new TextEncoder();

/** The cleaned title, where the empty string means no title. */
export function resolveTitle(title: string | undefined): string {
  return title?.replace(CONTROLS, "") ?? "";
}

/** Bytes that move the window title from one resolved title to another. */
export function titleTransition(from: string, to: string): Uint8Array {
  if (to === "") {
    return encoder.encode(POP);
  }
  let set = `\x1b]2;${to}\x1b\\`;
  return encoder.encode(from === "" ? PUSH + set : set);
}
