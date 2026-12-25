import type { HOSTED_CHECKOUT_COLOR_KEYS } from '@commerce/contracts';

// F30 §8.8 branding resolution and the WCAG 2.2 contrast rules.

export type ColorKey = (typeof HOSTED_CHECKOUT_COLOR_KEYS)[number];
export type Colors = Partial<Record<ColorKey, string>>;
export type BrandColors = {
  primary?: string | null | undefined;
  background?: string | null | undefined;
  text?: string | null | undefined;
  button_text?: string | null | undefined;
};

/** The rules of §8.8: [foreground, background, minimum ratio]. */
export const CONTRAST_RULES: readonly [ColorKey, ColorKey, number][] = [
  ['text', 'background', 4.5],
  ['text', 'surface', 4.5],
  ['muted_text', 'background', 4.5],
  ['muted_text', 'surface', 4.5],
  ['accent_text', 'accent', 4.5],
  ['error', 'background', 4.5],
  ['error', 'surface', 4.5],
  ['header_text', 'header', 4.5],
];

/** The platform's neutral pair, used when an inherited pair fails (BR-F30-60). */
const NEUTRAL: Record<ColorKey, string> = {
  background: '#FFFFFF',
  surface: '#F5F5F6',
  text: '#111827',
  muted_text: '#4B5563',
  accent: '#111827',
  accent_text: '#FFFFFF',
  header: '#F5F5F6',
  header_text: '#111827',
  error: '#B91C1C',
};

const rgb = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];
const hex = (c: [number, number, number]) =>
  `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`.toUpperCase();

function luminance(color: string): number {
  const [r, g, b] = rgb(color).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** White or black, whichever reads better on the color. */
const readableOn = (color: string): string =>
  contrastRatio('#FFFFFF', color) >= contrastRatio('#000000', color) ? '#FFFFFF' : '#000000';

/** §8.8: without a header color the header looks like the steps (surface and text). */
function headerPair(own: Colors, surface: string, text: string) {
  const header_text = own.header === undefined ? text : readableOn(own.header);
  return { header: own.header ?? surface, header_text: own.header_text ?? header_text };
}

/** `a` mixed with `share` of `b`. */
function mix(a: string, b: string, share: number): string {
  const [x, y] = [rgb(a), rgb(b)];
  return hex(
    [0, 1, 2].map((i) => (x[i] ?? 0) * (1 - share) + (y[i] ?? 0) * share) as [
      number,
      number,
      number,
    ],
  );
}

/** The failing pairs among explicit colors (checked on save, CONTRAST_TOO_LOW). */
export function contrastProblems(
  colors: Record<ColorKey, string>,
  only?: ReadonlySet<ColorKey>,
): { pair: string; ratio: number; minimum: number }[] {
  const out: { pair: string; ratio: number; minimum: number }[] = [];
  for (const [fg, bg, minimum] of CONTRAST_RULES) {
    if (only && !only.has(fg) && !only.has(bg)) continue;
    const ratio = contrastRatio(colors[fg], colors[bg]);
    if (ratio < minimum) out.push({ pair: `${fg}/${bg}`, ratio, minimum });
  }
  return out;
}

/**
 * The resolved colors of §8.8 over the store branding. Inherited pairs that fail fall back to
 * the neutral pair and come back as warnings.
 */
export function resolveColors(
  own: Colors,
  store: BrandColors,
): { colors: Record<ColorKey, string>; warnings: { code: string; detail: string }[] } {
  const background = own.background ?? store.background ?? '#FFFFFF';
  const text = own.text ?? store.text ?? '#111827';
  const accent = own.accent ?? store.primary ?? '#111827';
  const surface = own.surface ?? mix(background, text, 0.04);
  const colors: Record<ColorKey, string> = {
    background,
    surface,
    text,
    muted_text: own.muted_text ?? mix(text, background, 0.35),
    accent,
    accent_text: own.accent_text ?? store.button_text ?? readableOn(accent),
    ...headerPair(own, surface, text),
    error: own.error ?? '#B91C1C',
  };
  const warnings: { code: string; detail: string }[] = [];
  for (const [fg, bg, minimum] of CONTRAST_RULES) {
    // The rules before may have replaced the surface and text the header inherits.
    if (bg === 'header') Object.assign(colors, headerPair(own, colors.surface, colors.text));
    if (contrastRatio(colors[fg], colors[bg]) >= minimum) continue;
    // Explicit pairs were checked on save; an inherited one is replaced.
    if (own[fg] !== undefined && own[bg] !== undefined) continue;
    colors[fg] = NEUTRAL[fg];
    colors[bg] = NEUTRAL[bg];
    warnings.push({ code: 'CONTRAST_INHERITED', detail: `${fg}/${bg}` });
  }
  return { colors, warnings };
}
