import type { HOSTED_CHECKOUT_COLOR_KEYS } from '@commerce/contracts';

// F30 §8.8 contrast rules (WCAG 2.2) for the badges of the branding card; the API checks the same
// rules on save (CONTRAST_TOO_LOW).

export type ColorKey = (typeof HOSTED_CHECKOUT_COLOR_KEYS)[number];

export const CONTRAST_RULES: readonly (readonly [ColorKey, ColorKey, number])[] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['muted_text', 'background', 4.5],
  ['accent_text', 'accent', 4.5],
  ['accent', 'background', 3],
  ['error', 'background', 4.5],
];

export const isHex = (value: string) => /^#[0-9A-Fa-f]{6}$/.test(value);

function luminance(color: string): number {
  const channels = [1, 3, 5].map((at) => {
    const s = Number.parseInt(color.slice(at, at + 2), 16) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0);
}

/** The WCAG contrast ratio of two `#RRGGBB` colors, rounded to two decimals. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** The colors the page would use: the form's own value, else the resolved (inherited) one. */
export function effectiveColors(
  own: Partial<Record<ColorKey, string>>,
  resolved: Record<string, string>,
): Record<ColorKey, string> {
  const out = {} as Record<ColorKey, string>;
  for (const key of [
    'background',
    'surface',
    'text',
    'muted_text',
    'accent',
    'accent_text',
    'error',
  ] as const) {
    const value = own[key];
    out[key] = value && isHex(value) ? value.toUpperCase() : (resolved[key] ?? '#000000');
  }
  return out;
}

/** The §8.8 pairs a color takes part in, with their ratio and whether it passes. */
export function pairsOf(key: ColorKey, colors: Record<ColorKey, string>) {
  return CONTRAST_RULES.filter(([fg, bg]) => fg === key || bg === key).map(([fg, bg, minimum]) => {
    const ratio = contrastRatio(colors[fg], colors[bg]);
    return { fg, bg, minimum, ratio, passes: ratio >= minimum };
  });
}
