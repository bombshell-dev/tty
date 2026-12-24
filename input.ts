/**
 * Terminal input parser.
 *
 * Thin wrapper around WASM `input_*` functions that decode raw VT/ANSI
 * escape sequences into structured events. All parsing logic, state
 * management, and buffering lives in WASM.
 */

import {
  CAP_BACKGROUND_COLOR,
  CAP_CELL_SIZE,
  CAP_COLOR_SCHEME,
  CAP_COLORDEPTH,
  CAP_CURSOR_COLOR,
  CAP_FOREGROUND_COLOR,
  CAP_KITTY_GRAPHICS,
  CAP_KITTY_KEYBOARD,
  CAP_KITTY_KEYBOARD_FLAGS,
  CAP_PALETTE_COLOR,
  CAP_POINTER_SHAPE,
  CAP_SYNC_OUTPUT,
  CAP_TEXT_AREA_SIZE,
  COLOR_SCHEME_DARK,
  COLORDEPTH_TRUECOLOR,
  createInputNative,
  EVENT_CAPABILITY,
  EVENT_CURSOR,
  EVENT_KEY,
  EVENT_MOUSE,
  EVENT_PROBE_COMPLETE,
  EVENT_RESIZE,
  KEY_ALT_LEFT,
  KEY_ALT_RIGHT,
  KEY_ARROW_DOWN,
  KEY_ARROW_LEFT,
  KEY_ARROW_RIGHT,
  KEY_ARROW_UP,
  KEY_BACKSPACE,
  KEY_BACKTAB,
  KEY_CAPS_LOCK,
  KEY_CONTROL_LEFT,
  KEY_CONTROL_RIGHT,
  KEY_DELETE,
  KEY_END,
  KEY_ENTER,
  KEY_ESC,
  KEY_F1,
  KEY_F10,
  KEY_F11,
  KEY_F12,
  KEY_F2,
  KEY_F3,
  KEY_F4,
  KEY_F5,
  KEY_F6,
  KEY_F7,
  KEY_F8,
  KEY_F9,
  KEY_HOME,
  KEY_HYPER_LEFT,
  KEY_HYPER_RIGHT,
  KEY_INSERT,
  KEY_META_LEFT,
  KEY_META_RIGHT,
  KEY_MOUSE_LEFT,
  KEY_MOUSE_MIDDLE,
  KEY_MOUSE_RELEASE,
  KEY_MOUSE_RIGHT,
  KEY_MOUSE_WHEEL_DOWN,
  KEY_MOUSE_WHEEL_UP,
  KEY_NUM_LOCK,
  KEY_NUMPAD_0,
  KEY_NUMPAD_1,
  KEY_NUMPAD_2,
  KEY_NUMPAD_3,
  KEY_NUMPAD_4,
  KEY_NUMPAD_5,
  KEY_NUMPAD_6,
  KEY_NUMPAD_7,
  KEY_NUMPAD_8,
  KEY_NUMPAD_9,
  KEY_NUMPAD_ADD,
  KEY_NUMPAD_DECIMAL,
  KEY_NUMPAD_DIVIDE,
  KEY_NUMPAD_ENTER,
  KEY_NUMPAD_EQUAL,
  KEY_NUMPAD_MULTIPLY,
  KEY_NUMPAD_SUBTRACT,
  KEY_PGDN,
  KEY_PGUP,
  KEY_SCROLL_LOCK,
  KEY_SHIFT_LEFT,
  KEY_SHIFT_RIGHT,
  KEY_SUPER_LEFT,
  KEY_SUPER_RIGHT,
  KEY_TAB,
  MOD_ALT,
  MOD_CTRL,
  MOD_MOTION,
  MOD_RELEASE,
  MOD_SHIFT,
  type NativeInputEvent,
  readEvent,
  SCAN_BUFFER_SIZE,
} from "./input-native.ts";
import type { Rgb, TerminalInfo } from "./terminfo.ts";
import { rgbOf } from "./terminfo.ts";

/**
 * Modifier keys held during a key or mouse event.
 */
export interface KeyModifiers {
  alt?: true;
  ctrl?: true;
  shift?: true;
}

/**
 * Physical key identity on a US PC-101 layout.
 */
export type KeyCode =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z"
  | "0"
  | "1"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "`"
  | "-"
  | "="
  | "["
  | "]"
  | "\\"
  | ";"
  | "'"
  | ","
  | "."
  | "/"
  | " "
  | "F1"
  | "F2"
  | "F3"
  | "F4"
  | "F5"
  | "F6"
  | "F7"
  | "F8"
  | "F9"
  | "F10"
  | "F11"
  | "F12"
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowLeft"
  | "ArrowRight"
  | "Home"
  | "End"
  | "Insert"
  | "Delete"
  | "PageUp"
  | "PageDown"
  | "Backtab"
  | "Backspace"
  | "Tab"
  | "Enter"
  | "Escape"
  | "Numpad0"
  | "Numpad1"
  | "Numpad2"
  | "Numpad3"
  | "Numpad4"
  | "Numpad5"
  | "Numpad6"
  | "Numpad7"
  | "Numpad8"
  | "Numpad9"
  | "NumpadDecimal"
  | "NumpadDivide"
  | "NumpadMultiply"
  | "NumpadSubtract"
  | "NumpadAdd"
  | "NumpadEnter"
  | "NumpadEqual"
  | "ShiftLeft"
  | "ShiftRight"
  | "ControlLeft"
  | "ControlRight"
  | "AltLeft"
  | "AltRight"
  | "SuperLeft"
  | "SuperRight"
  | "HyperLeft"
  | "HyperRight"
  | "MetaLeft"
  | "MetaRight"
  | "CapsLock"
  | "NumLock"
  | "ScrollLock";

/**
 * Shared key information present on all keyboard events.
 */
export interface KeyInfo extends KeyModifiers {
  key: string;
  code: KeyCode;
}

/**
 * A key was pressed. Emitted at all enhancement levels.
 * On legacy terminals, this is the only keyboard event type.
 */
export interface KeyDown extends KeyInfo {
  type: "keydown";
  shifted?: string;
  text?: string;
}

/**
 * A key is being held down (auto-repeat). Only emitted with
 * Kitty enhancement level 2+ (report event types).
 */
export interface KeyRepeat extends KeyInfo {
  type: "keyrepeat";
  shifted?: string;
  text?: string;
}

/**
 * A key was released. Only emitted with Kitty enhancement
 * level 2+ (report event types). Does not carry text,
 * shifted, or base fields.
 */
export interface KeyUp extends KeyInfo {
  type: "keyup";
}

export type KeyEvent = KeyDown | KeyRepeat | KeyUp;

/**
 * A mouse button was pressed.
 */
export interface MouseDownEvent extends KeyModifiers {
  type: "mousedown";
  /**
   * Which mouse button triggered this event.
   */
  button: "left" | "right" | "middle";

  /**
   * `x` coordinate of this event
   */
  x: number;

  /**
   * `y` coordinate of this event
   */
  y: number;
}

/**
 * A mouse button was released.
 */
export interface MouseUpEvent extends KeyModifiers {
  type: "mouseup";
  /**
   * Which mouse button triggered this event.
   *
   * Note: "release" is not technically a button, but is used by
   * `VT200` and `urxvt` protocols where the terminal reports a button
   * release without indicating which button.
   */
  button: "left" | "right" | "middle" | "release";

  /**
   * `x` coordinate of this event
   */
  x: number;

  /**
   * `y` coordinate of this event
   */
  y: number;
}

/**
 * Mouse movement while a button is held.
 */
export interface MouseMoveEvent extends KeyModifiers {
  type: "mousemove";
  /**
   * Which mouse button is being held during the drag.
   */
  button: "left" | "right" | "middle";
  /**
   * Cursor column (0-based).
   */
  x: number;
  /**
   * Cursor row (0-based).
   */
  y: number;
}

/**
 * A scroll wheel tick.
 */
export interface WheelEvent extends KeyModifiers {
  type: "wheel";
  /**
   * Did the wheel move up or down
   */
  direction: "up" | "down";

  /**
   * Cursor column at the time of the scroll (0-based).
   */
  x: number;

  /**
   * Cursor row at the time of the scroll (0-based).
   */
  y: number;
}

/**
 * Terminal resize notification.
 */
export interface ResizeEvent {
  type: "resize";

  /**
   * New terminal width in columns.
   */
  width: number;

  /**
   * New terminal height in rows.
   */
  height: number;
}

/**
 * Cursor position report (DSR response).
 *
 * Emitted when the terminal responds to a Device Status Report
 * query (`\x1b[6n`) with the current cursor position.
 */
export interface CursorEvent {
  type: "cursor";

  /**
   * Cursor row (1-based). Matches ECMA-48 DSR native format.
   */
  row: number;

  /**
   * Cursor column (1-based). Matches ECMA-48 DSR native format.
   */
  column: number;
}

/** Color depth tier reported by the terminal's XTGETTCAP probe response. */
export type ColorDepth = "truecolor" | "256" | "16";

/**
 * A kitty keyboard progressive-enhancement flag, as reported by a
 * `CSI ? flags u` reply.
 * @see https://sw.kovidgoyal.net/kitty/keyboard-protocol/#progressive-enhancement
 */
export type KittyKeyboardFlag =
  | "disambiguate-escape-codes"
  | "report-event-types"
  | "report-alternate-keys"
  | "report-all-keys-as-escape-codes"
  | "report-associated-text"
  | "report-serials";

/** Flag names in ascending bit order: index i names bit `1 << i`. */
const KITTY_KEYBOARD_FLAGS: readonly KittyKeyboardFlag[] = [
  "disambiguate-escape-codes",
  "report-event-types",
  "report-alternate-keys",
  "report-all-keys-as-escape-codes",
  "report-associated-text",
  "report-serials",
];

function kittyKeyboardFlags(bits: number): readonly KittyKeyboardFlag[] {
  return Object.freeze(
    KITTY_KEYBOARD_FLAGS.filter((_, index) => bits & (1 << index)),
  );
}

/**
 * Emitted by scan() when the DA1 reply that fences a probe batch arrives.
 * Every reply to that batch has been reported before it.
 */
export interface ProbeCompleteEvent {
  readonly type: "probe-complete";
}

/**
 * A probe-response event emitted by scan() when the terminal answers one
 * of the capability queries in TerminalInfo.probe. Route to term.update().
 */
export type CapabilityEvent =
  | {
    readonly type: "capability";
    readonly key: "foreground-color";
    readonly value: Rgb;
  }
  | {
    readonly type: "capability";
    readonly key: "background-color";
    readonly value: Rgb;
  }
  | {
    readonly type: "capability";
    readonly key: "cursor-color";
    readonly value: Rgb;
  }
  | {
    readonly type: "capability";
    readonly key: "palette-color";
    readonly value: PaletteColor;
  }
  | {
    readonly type: "capability";
    readonly key: "colordepth";
    readonly value: ColorDepth;
  }
  | {
    readonly type: "capability";
    readonly key: "color-scheme";
    readonly value: "dark" | "light";
  }
  | {
    readonly type: "capability";
    readonly key: "sync-output";
    readonly value: boolean;
  }
  | {
    readonly type: "capability";
    readonly key: "kitty-keyboard";
    readonly value: boolean;
  }
  | {
    readonly type: "capability";
    readonly key: "kitty-keyboard-flags";
    readonly value: readonly KittyKeyboardFlag[];
  }
  | {
    readonly type: "capability";
    readonly key: "kitty-graphics";
    readonly value: boolean;
  }
  | {
    readonly type: "capability";
    readonly key: "pointer-shape";
    readonly value: boolean;
  }
  | {
    readonly type: "capability";
    readonly key: "text-area-size";
    readonly value: PixelSize;
  }
  | {
    readonly type: "capability";
    readonly key: "cell-size";
    readonly value: PixelSize;
  };

/** A size in pixels, as XTWINOPS reports it. */
export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

/** One entry of the terminal's ANSI palette, as OSC 4 reports it. */
export interface PaletteColor {
  /** 0–15 */
  readonly index: number;
  readonly color: Rgb;
}

export type { Rgb };

import type { PointerEvent } from "./term.ts";

export type InputEvent =
  | KeyEvent
  | MouseDownEvent
  | MouseUpEvent
  | MouseMoveEvent
  | WheelEvent
  | ResizeEvent
  | CursorEvent
  | CapabilityEvent
  | ProbeCompleteEvent
  | PointerEvent;

/**
 * Result of a single scan() call.
 *
 * When `pending` is present, a lone ESC is buffered and the caller should
 * re-call scan() with an empty buffer after `pending.delay` milliseconds.
 */
export interface ScanResult {
  events: InputEvent[];
  pending?: { delay: number };
}

export interface Input {
  /**
   * Feed raw bytes from stdin into the parser and return any events
   * produced. Call with no arguments to flush a pending ESC after the
   * latency period has elapsed.
   *
   * @example
   * ```ts
   * let { events, pending } = input.scan(bytes);
   * for (let event of events) {
   *   dispatch(event);
   * }
   * if (pending) {
   *   // there is a pending ESC event. wait for the delay
   *   await sleep(pending.delay);
   *
   *   // re-scan
   *   let flush = input.scan();
   *
   *   //dispatch the flushed ESC
   *   for (let event of flush.events) {
   *     dispatch(event)
   *   }
   * }
   * ```
   */
  scan(bytes?: Uint8Array): ScanResult;
}

export interface InputOptions {
  /**
   * Milliseconds to wait before resolving a lone ESC byte as the Escape
   * key rather than the start of an escape sequence.
   *
   * @default 25
   */
  escLatency?: number;

  /**
   * Terminal detection from detectTerminal(). Seeds the key trie from
   * terminfo.keys and uses terminfo.capabilities.colors for
   * colordepth denial events. When omitted, the parser uses xterm
   * default key sequences and a 256-color baseline.
   */
  terminfo?: TerminalInfo;
}

export async function createInput(options: InputOptions = {}): Promise<Input> {
  let { escLatency = 25, terminfo } = options;

  let native = await createInputNative(
    escLatency,
    terminfo?.keys,
    terminfo?.capabilities.colors,
  );

  let initialColors = terminfo?.capabilities.colors ?? 256;

  return {
    scan(bytes: Uint8Array = new Uint8Array(0)): ScanResult {
      let now = Date.now();
      let events: InputEvent[] = [];
      let offset = 0;

      while (offset < bytes.length || (offset === 0 && bytes.length === 0)) {
        let chunk = bytes.subarray(offset, offset + SCAN_BUFFER_SIZE);
        if (chunk.length > 0) {
          new Uint8Array(native.memory.buffer).set(chunk, native.buffer);
        }

        let accepted = native.scan(
          native.state,
          native.buffer,
          chunk.length,
          now,
        );

        let count = native.count(native.state);
        let view = new DataView(native.memory.buffer);
        for (let i = 0; i < count; i++) {
          let ptr = native.event(native.state, i);
          let event = ptr !== 0
            ? mapEvent(readEvent(view, ptr), initialColors)
            : undefined;
          if (event) {
            events.push(event);
          }
        }

        offset += accepted;

        if (accepted < chunk.length) {
          break;
        }
        if (bytes.length === 0) {
          break;
        }
      }

      let delay = native.delay(native.state);
      if (delay > 0) {
        return { events, pending: { delay } };
      }
      return { events };
    },
  };
}

const KEY_NAMES = new Map<number, string>([
  [KEY_F1, "F1"],
  [KEY_F2, "F2"],
  [KEY_F3, "F3"],
  [KEY_F4, "F4"],
  [KEY_F5, "F5"],
  [KEY_F6, "F6"],
  [KEY_F7, "F7"],
  [KEY_F8, "F8"],
  [KEY_F9, "F9"],
  [KEY_F10, "F10"],
  [KEY_F11, "F11"],
  [KEY_F12, "F12"],
  [KEY_ARROW_UP, "ArrowUp"],
  [KEY_ARROW_DOWN, "ArrowDown"],
  [KEY_ARROW_LEFT, "ArrowLeft"],
  [KEY_ARROW_RIGHT, "ArrowRight"],
  [KEY_HOME, "Home"],
  [KEY_END, "End"],
  [KEY_INSERT, "Insert"],
  [KEY_DELETE, "Delete"],
  [KEY_PGUP, "PageUp"],
  [KEY_PGDN, "PageDown"],
  [KEY_BACKTAB, "Backtab"],
  [KEY_BACKSPACE, "Backspace"],
  [KEY_TAB, "Tab"],
  [KEY_ENTER, "Enter"],
  [KEY_ESC, "Escape"],
  [KEY_NUMPAD_0, "Numpad0"],
  [KEY_NUMPAD_1, "Numpad1"],
  [KEY_NUMPAD_2, "Numpad2"],
  [KEY_NUMPAD_3, "Numpad3"],
  [KEY_NUMPAD_4, "Numpad4"],
  [KEY_NUMPAD_5, "Numpad5"],
  [KEY_NUMPAD_6, "Numpad6"],
  [KEY_NUMPAD_7, "Numpad7"],
  [KEY_NUMPAD_8, "Numpad8"],
  [KEY_NUMPAD_9, "Numpad9"],
  [KEY_NUMPAD_DECIMAL, "NumpadDecimal"],
  [KEY_NUMPAD_DIVIDE, "NumpadDivide"],
  [KEY_NUMPAD_MULTIPLY, "NumpadMultiply"],
  [KEY_NUMPAD_SUBTRACT, "NumpadSubtract"],
  [KEY_NUMPAD_ADD, "NumpadAdd"],
  [KEY_NUMPAD_ENTER, "NumpadEnter"],
  [KEY_NUMPAD_EQUAL, "NumpadEqual"],
  [KEY_SHIFT_LEFT, "ShiftLeft"],
  [KEY_SHIFT_RIGHT, "ShiftRight"],
  [KEY_CONTROL_LEFT, "ControlLeft"],
  [KEY_CONTROL_RIGHT, "ControlRight"],
  [KEY_ALT_LEFT, "AltLeft"],
  [KEY_ALT_RIGHT, "AltRight"],
  [KEY_SUPER_LEFT, "SuperLeft"],
  [KEY_SUPER_RIGHT, "SuperRight"],
  [KEY_HYPER_LEFT, "HyperLeft"],
  [KEY_HYPER_RIGHT, "HyperRight"],
  [KEY_META_LEFT, "MetaLeft"],
  [KEY_META_RIGHT, "MetaRight"],
  [KEY_CAPS_LOCK, "CapsLock"],
  [KEY_NUM_LOCK, "NumLock"],
  [KEY_SCROLL_LOCK, "ScrollLock"],
]);

const BUTTON_NAMES = new Map<number, MouseUpEvent["button"]>([
  [KEY_MOUSE_LEFT, "left"],
  [KEY_MOUSE_RIGHT, "right"],
  [KEY_MOUSE_MIDDLE, "middle"],
  [KEY_MOUSE_RELEASE, "release"],
]);

function mods(native: NativeInputEvent): KeyModifiers {
  let m: KeyModifiers = {};
  if (native.mod & MOD_ALT) m.alt = true;
  if (native.mod & MOD_CTRL) m.ctrl = true;
  if (native.mod & MOD_SHIFT) m.shift = true;
  return m;
}

function keyName(native: NativeInputEvent): string {
  let name = KEY_NAMES.get(native.key);
  if (name) {
    return name;
  } else if (native.key === 0 && native.ch > 0) {
    return String.fromCodePoint(native.ch);
  } else if (native.key > 0 && native.key < 0x20) {
    return String.fromCharCode(native.key + 0x60);
  } else {
    return String.fromCodePoint(native.ch || native.key);
  }
}

function textFromNative(native: NativeInputEvent): string | undefined {
  if (native.text.length === 0) {
    return undefined;
  } else {
    return String.fromCodePoint(...native.text);
  }
}

function mapKeyEvent(native: NativeInputEvent): KeyEvent {
  let key = keyName(native);
  let code =
    (native.base > 0 ? String.fromCodePoint(native.base) : key) as KeyCode;
  let m = mods(native);
  let isChar = !KEY_NAMES.has(native.key);
  let text = textFromNative(native);

  if (native.action === 3) {
    return { type: "keyup", key, code, ...m };
  }

  let type: "keydown" | "keyrepeat" = native.action === 2
    ? "keyrepeat"
    : "keydown";

  let ev: KeyDown | KeyRepeat = { type, key, code, ...m };

  if (native.shifted > 0) ev.shifted = String.fromCodePoint(native.shifted);
  if (text) {
    ev.text = text;
  } else if (isChar && type === "keydown" && native.ch > 0) {
    ev.text = String.fromCodePoint(native.ch);
  }

  return ev;
}

function mapCapEvent(
  native: NativeInputEvent,
  initialColors: number,
): CapabilityEvent | undefined {
  switch (native.key) {
    case CAP_FOREGROUND_COLOR:
      return {
        type: "capability",
        key: "foreground-color",
        value: rgbOf(native.ch),
      };
    case CAP_BACKGROUND_COLOR:
      return {
        type: "capability",
        key: "background-color",
        value: rgbOf(native.ch),
      };
    case CAP_CURSOR_COLOR:
      return {
        type: "capability",
        key: "cursor-color",
        value: rgbOf(native.ch),
      };
    case CAP_PALETTE_COLOR:
      return {
        type: "capability",
        key: "palette-color",
        value: { index: native.ch >>> 24, color: rgbOf(native.ch) },
      };
    case CAP_COLORDEPTH: {
      let value: ColorDepth = native.ch === COLORDEPTH_TRUECOLOR
        ? "truecolor"
        : initialColors <= 16
        ? "16"
        : "256";
      return { type: "capability", key: "colordepth", value };
    }
    case CAP_COLOR_SCHEME:
      return {
        type: "capability",
        key: "color-scheme",
        value: native.ch === COLOR_SCHEME_DARK ? "dark" : "light",
      };
    case CAP_SYNC_OUTPUT:
      return { type: "capability", key: "sync-output", value: native.ch !== 0 };
    case CAP_KITTY_KEYBOARD:
      return {
        type: "capability",
        key: "kitty-keyboard",
        value: native.ch !== 0,
      };
    case CAP_KITTY_KEYBOARD_FLAGS:
      return {
        type: "capability",
        key: "kitty-keyboard-flags",
        value: kittyKeyboardFlags(native.ch),
      };
    case CAP_KITTY_GRAPHICS:
      return {
        type: "capability",
        key: "kitty-graphics",
        value: native.ch !== 0,
      };
    case CAP_POINTER_SHAPE:
      return {
        type: "capability",
        key: "pointer-shape",
        value: native.ch !== 0,
      };
    case CAP_TEXT_AREA_SIZE:
      return {
        type: "capability",
        key: "text-area-size",
        value: { width: native.w, height: native.h },
      };
    case CAP_CELL_SIZE:
      return {
        type: "capability",
        key: "cell-size",
        value: { width: native.w, height: native.h },
      };
    default:
      return undefined;
  }
}

function mapEvent(
  native: NativeInputEvent,
  initialColors: number,
): InputEvent | undefined {
  switch (native.type) {
    case EVENT_CAPABILITY: {
      return mapCapEvent(native, initialColors);
    }
    case EVENT_KEY: {
      return mapKeyEvent(native);
    }
    case EVENT_MOUSE: {
      if (
        native.key === KEY_MOUSE_WHEEL_UP || native.key === KEY_MOUSE_WHEEL_DOWN
      ) {
        return {
          type: "wheel",
          direction: native.key === KEY_MOUSE_WHEEL_UP ? "up" : "down",
          x: native.x,
          y: native.y,
          ...mods(native),
        };
      }
      if (native.mod & MOD_MOTION) {
        let button = BUTTON_NAMES.get(native.key) ?? "left";
        return {
          type: "mousemove" as const,
          button: button === "release" ? "left" as const : button,
          x: native.x,
          y: native.y,
          ...mods(native),
        };
      }
      let button = BUTTON_NAMES.get(native.key) ?? "left";
      if (native.mod & MOD_RELEASE) {
        return {
          type: "mouseup" as const,
          button,
          x: native.x,
          y: native.y,
          ...mods(native),
        };
      } else {
        return {
          type: "mousedown" as const,
          button: button as MouseDownEvent["button"],
          x: native.x,
          y: native.y,
          ...mods(native),
        };
      }
    }
    case EVENT_RESIZE: {
      return { type: "resize", width: native.w, height: native.h };
    }
    case EVENT_CURSOR: {
      return { type: "cursor", row: native.y, column: native.x };
    }
    case EVENT_PROBE_COMPLETE: {
      return { type: "probe-complete" };
    }
    default: {
      return mapKeyEvent(native);
    }
  }
}
