import { convert, parse } from "hueful";

/**
 * A §8.5 system color: an ANSI palette index (0–15), or a default keyword
 * naming the terminal default foreground ("fg-default") or background
 * ("bg-default"). Which default it names is fixed by the keyword; whether it
 * stays terminal-themed or resolves to a probed sRGB color depends on the
 * field it lands in, which the renderer decides while rendering the frame.
 */
export interface TerminalColor {
  ansi: number | "fg-default" | "bg-default";
}

export const systemColors = {
  canvas: "bg-default",
  canvastext: "fg-default",
  "-ansi-black": 0,
  "-ansi-red": 1,
  "-ansi-green": 2,
  "-ansi-yellow": 3,
  "-ansi-blue": 4,
  "-ansi-magenta": 5,
  "-ansi-cyan": 6,
  "-ansi-white": 7,
  "-ansi-bright-black": 8,
  "-ansi-bright-red": 9,
  "-ansi-bright-green": 10,
  "-ansi-bright-yellow": 11,
  "-ansi-bright-blue": 12,
  "-ansi-bright-magenta": 13,
  "-ansi-bright-cyan": 14,
  "-ansi-bright-white": 15,
} as const satisfies Record<string, TerminalColor["ansi"]>;

function byte(unit: number): number {
  return Math.round(Math.min(Math.max(unit, 0), 1) * 255);
}

/**
 * A §8.5 `currentcolor` sentinel. In a `color` field it means "inherit"; in
 * any other field it means "this directive's own resolved color." Both
 * substitutions happen in the renderer while it renders the frame.
 */
export const CURRENT_COLOR: { readonly current: true } = { current: true };
export type CurrentColor = typeof CURRENT_COLOR;

/** Narrows a `resolveColor()` result to the `currentcolor` sentinel. */
export function isCurrentColor(
  value: number | TerminalColor | CurrentColor,
): value is CurrentColor {
  return typeof value === "object" && "current" in value;
}

/**
 * Resolves a §8.5 CSS color string to the packed ARGB number the transfer
 * encoding carries, a terminal-themed color for a system color keyword, the
 * `currentcolor` sentinel, or `undefined` when the string is not a supported
 * color. Channels clamp to the sRGB range, so out-of-gamut colors clip per
 * channel.
 */
export function resolveColor(
  input: string,
): number | TerminalColor | CurrentColor | undefined {
  let lower = input.toLowerCase();
  if (lower === "currentcolor") return CURRENT_COLOR;
  if (Object.hasOwn(systemColors, lower)) {
    return { ansi: systemColors[lower as keyof typeof systemColors] };
  }
  let parsed = parse(input);
  if (parsed === null || parsed.space === "cmyk") return undefined;
  let [r, g, b, alpha = 1] = convert(parsed.space, "rgb", parsed.value);
  return (byte(alpha) << 24) | (byte(r / 255) << 16) | (byte(g / 255) << 8) |
    byte(b / 255);
}
