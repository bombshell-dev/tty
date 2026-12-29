/** CSS px in one cell (renderer-spec §8.4.1), whatever the terminal's font. */
const CELL = { x: 8, y: 16 } as const;

export type Axis = keyof typeof CELL;

const UNITS = {
  px: 1,
  ch: 8,
  ex: 8,
  lh: 16,
  cap: 16,
  em: 16,
  ic: 16,
  rch: 8,
  rex: 8,
  rlh: 16,
  rcap: 16,
  rem: 16,
  ric: 16,
  in: 96,
  cm: 96 / 2.54,
  mm: 96 / 25.4,
  Q: 96 / 101.6,
  pt: 96 / 72,
  pc: 16,
} as const;

export type LengthUnit = keyof typeof UNITS;

/** A cell count, or a CSS length such as `"12px"` or `"0.5em"`. */
export type Length = number | `${number}${LengthUnit}`;

/** A CSS size: a length, a percentage of the parent, or its content's size. */
export type Size = `${number}${LengthUnit}` | `${number}%` | "fit-content";

const DIMENSION = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z]+|%)?$/i;

const PX = new Map(
  Object.entries(UNITS).map(([unit, px]) => [unit.toLowerCase(), px]),
);

/** The px a CSS length string names, or undefined when it isn't one. */
function parsePx(value: string): number | undefined {
  let match = DIMENSION.exec(value);
  if (!match) return undefined;
  let [, amount, unit] = match;
  // As in CSS, zero is the only length that needs no unit.
  if (unit === undefined) return Number(amount) === 0 ? 0 : undefined;
  let px = PX.get(unit.toLowerCase());
  return px === undefined ? undefined : Number(amount) * px;
}

export function isLength(value: string): boolean {
  return parsePx(value) !== undefined;
}

/** The fraction a CSS percentage names, or undefined when it isn't one. */
export function parsePercentage(value: string | number): number | undefined {
  if (typeof value === "number") return undefined;
  let match = DIMENSION.exec(value);
  return match?.[2] === "%" ? Number(match[1]) / 100 : undefined;
}

/** A length in cells along an axis. Fractions are kept: paint resolves them. */
export function toCells(value: Length, axis: Axis): number {
  if (typeof value === "number") return value;
  let px = parsePx(value);
  if (px === undefined) throw new TypeError(`invalid length: "${value}"`);
  return px / CELL[axis];
}
