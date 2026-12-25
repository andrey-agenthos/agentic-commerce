import type { HOSTED_CHECKOUT_COLOR_KEYS } from '@commerce/contracts';
import { contrastRatio, isHex } from '../../../shared/ui';

// F30 §8.8 contrast rules (WCAG 2.2) for the badges of the branding card; the API checks the same
// rules on save (CONTRAST_TOO_LOW).

export type ColorKey = (typeof HOSTED_CHECKOUT_COLOR_KEYS)[number];

export const CONTRAST_RULES: readonly (readonly [ColorKey, ColorKey, number])[] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['muted_text', 'background', 4.5],
  ['muted_text', 'surface', 4.5],
  ['accent_text', 'accent', 4.5],
  ['error', 'background', 4.5],
  ['error', 'surface', 4.5],
  ['header_text', 'header', 4.5],
];

export { contrastRatio, isHex };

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
    'header',
    'header_text',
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
