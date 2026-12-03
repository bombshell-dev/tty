# Clayterm Color Encoding Specification

**Version:** 0.1 (draft) **Status:** Proposed. Normative for the SGR color
encoding of rendered cells.

---

## 1. Purpose

The renderer encodes every non-default cell color as an SGR sequence. This
specification defines which encoding the renderer emits for a given capability
snapshot, and how 24-bit colors map into the 256-color and 16-color palettes
when the terminal lacks truecolor support.

The capability snapshot ([terminfo-spec.md](terminfo-spec.md)) is the only input
that selects the encoding. There is no caller-facing override: callers control
the encoding by supplying capability evidence, either a terminfo entry at
creation or probe responses folded through `update()`.

---

## 2. Scope

### In scope

- How `trueColor` and `colors` in the capability snapshot select the encoding
  tier
- The SGR format for foreground and background colors in each tier
- The mapping from 24-bit RGB to the 256-color and 16-color palettes
- Output when the tier changes between renders

### Out of scope

- **The terminal's palette.** The renderer emits palette _indices_. How a
  terminal renders index N is the terminal's concern.
- **An 8-color tier.** Terminals reporting fewer than 16 colors use the 16-color
  tier (§5).
- **88-color precision.** Terminals reporting `17 ≤ colors ≤ 255` use the
  256-color tier (§5).

---

## 3. Terminology

**Color tier.** One of `"truecolor" | "256" | "16"`, the `ColorDepth` type
defined in [terminfo-spec.md](terminfo-spec.md) §6.2. The tier names the
emission encoding, not the terminal's full capability set.

**Downmapping.** Producing the SGR sequence that represents a 24-bit RGB color
under a narrower tier.

**Nominal palette.** The 16-entry RGB table defined in §7.1. It is the
renderer's model of what each 4-bit index means for mapping purposes. It is not
a claim about any terminal's actual palette.

---

## 4. Invariants

- **CI-1 — Total, deterministic resolution.** Every capability snapshot resolves
  to exactly one tier by the rule in §5. The tier depends only on the capability
  snapshot; resizing the Term does not change it.
- **CI-2 — Truecolor is exact.** Under the `"truecolor"` tier, every RGB color
  is emitted with its exact channel values.
- **CI-3 — Deterministic downmapping.** Every downmapping decision in §7 is a
  pure function of the RGB value and the tier. Ties resolve to the lowest index.
- **CI-4 — Palette round-trip by color.** Under the `"256"` tier, every RGB
  value that is an entry of the 256-color palette maps to an index that
  represents the same RGB value. Where the nominal palette and the cube or
  grayscale ramp define the same color (eight cube corners plus `#808080`), the
  nominal index wins. Under the `"16"` tier, every nominal palette entry maps to
  its own index.
- **CI-5 — Tier change redraws.** When the tier differs from the previous
  render's tier, the next render emits every cell, encoded in the new tier.
- **CI-6 — Terminal-themed colors are tier-independent.** Terminal default and
  palette colors emit as renderer-spec §8.5 specifies, identically in every
  tier. Style attributes (bold, dim, italic, underline, blink, reverse,
  strikeout) also emit identically in every tier.

---

## 5. Tier resolution

The renderer resolves the tier from the capability snapshot:

```
tier =
  trueColor            ? "truecolor"
  : colors <= 16       ? "16"
  :                      "256"
```

The `colors ≤ 16` boundary matches the denial mapping in terminfo-spec §6.3, so
the tier agrees with a `colordepth` denial event for every static `colors`
value. A `colordepth` probe event folds into `trueColor`; no other fold changes
the tier.

- `colors` values below 16, including a missing `max_colors` (0), resolve to the
  `"16"` tier.
- Truecolor requires positive evidence (terminfo-spec §7.1): the `RGB`/`Tc`
  terminfo extension, `COLORTERM`, a direct-color entry (`max_colors ≥ 2²⁴`), or
  a `colordepth` probe response.
- With no evidence (the terminfo-spec §7.1 baseline), the tier is `"256"`.

---

## 6. Emission formats

For a non-default foreground or background under each tier:

| Tier          | Foreground                                    | Background                                     |
| ------------- | --------------------------------------------- | ---------------------------------------------- |
| `"truecolor"` | `\x1b[38;2;R;G;Bm`                            | `\x1b[48;2;R;G;Bm`                             |
| `"256"`       | `\x1b[38;5;Nm`, N ∈ 0–255                     | `\x1b[48;5;Nm`, N ∈ 0–255                      |
| `"16"`        | index 0–7: `\x1b[3Nm`; index 8–15: `\x1b[9Nm` | index 0–7: `\x1b[4Nm`; index 8–15: `\x1b[10Nm` |

In the `"16"` tier, `N` is the palette index for indices 0–7 and `index − 8` for
indices 8–15. Standard red (index 1) emits `\x1b[31m` foreground and `\x1b[41m`
background.

---

## 7. Downmapping

### 7.1 Nominal palette

| Index | RGB       | Name    | Index | RGB       | Name           |
| ----- | --------- | ------- | ----- | --------- | -------------- |
| 0     | `#000000` | black   | 8     | `#808080` | bright black   |
| 1     | `#ff0000` | red     | 9     | `#ff5555` | bright red     |
| 2     | `#00ff00` | green   | 10    | `#55ff55` | bright green   |
| 3     | `#ffff00` | yellow  | 11    | `#ffff55` | bright yellow  |
| 4     | `#0000ff` | blue    | 12    | `#5555ff` | bright blue    |
| 5     | `#ff00ff` | magenta | 13    | `#ff55ff` | bright magenta |
| 6     | `#00ffff` | cyan    | 14    | `#55ffff` | bright cyan    |
| 7     | `#c0c0c0` | white   | 15    | `#ffffff` | bright white   |

The primaries (1–6) are the pure hues, so `rgba(255, 0, 0)` and the named color
`red` resolve to index 1. The bright variants are their pastel counterparts.
This mapping applies only to sRGB colors: `red` emits `\x1b[38;2;255;0;0m` in
the `"truecolor"` tier, while `-ansi-red` is palette 1 in every tier (§7.4).

### 7.2 `"16"` tier

Map the RGB value to the nearest nominal palette entry by squared Euclidean
distance over the three channels. On a tie, choose the lowest index.

### 7.3 `"256"` tier

The first matching rule wins:

1. **Exact nominal match.** If the RGB value equals a nominal palette entry,
   emit that index (0–15). Standard red emits `\x1b[38;5;1m`, not the cube
   corner `\x1b[38;5;196m`, so it matches the `"16"` tier.
2. **Exact cube match.** If every channel is one of the six cube values
   `{0, 95, 135, 175, 215, 255}`, emit `16 + 36r + 6g + b` for the channels'
   cube steps. Gray cube values such as `#5f5f5f` resolve here.
3. **Grayscale.** If `r == g == b`, choose the nearest value among the grayscale
   ramp `{8 + 10i : 0 ≤ i ≤ 23}` extended by the endpoints `0` (index 16) and
   `255` (index 231). On a tie, choose the lower index. Emit `232 + i` for ramp
   value `8 + 10i`, `16` for the low endpoint, and `231` for the high endpoint.
4. **Cube nearest.** Otherwise, map each channel to the nearest cube value (ties
   to the smaller value) and emit `16 + 36r + 6g + b`.

### 7.4 Resolved colors

The tier applies to a cell's resolved color, after the render-time field
resolution of renderer-spec §8.5 (foreground inheritance, `currentcolor`, and
system colors). A resolved color is one of:

- **sRGB.** Encoded for the active tier by §6 and §7. This includes a
  cross-field `Canvas` or `CanvasText` resolved to a probed theme color, and a
  `currentcolor` or inherited color that resolves to sRGB.
- **Terminal default or palette entry.** Not downmapped. It emits as
  renderer-spec §8.5 specifies, in every tier (CI-6).

Downmapping reads only a color's RGB channels and never alters style attribute
emission.

---

## 8. Tier changes

An `update()` that changes the tier returns no bytes (renderer-spec §7.7). The
next render emits a complete redraw in the new tier (CI-5).
