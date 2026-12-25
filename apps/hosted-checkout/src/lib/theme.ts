import type { CSSProperties } from 'react';

// §8.8 the resolved theme as CSS custom properties, rendered on the server. The page loads no
// third-party resource (BR-F30-61, CSP): Barlow is served by the app, any other named font is used
// when the shopper's system has it and the stack falls back to the system face.

export type Theme = {
  colors: Record<string, string>;
  font: string;
  corner_style: string;
  header_alignment: string;
  logo_asset_id: string | null;
  logo_height_px: number;
};

/** Inputs and buttons, and the larger corners of the steps and panels. */
const RADIUS: Record<string, readonly [string, string]> = {
  sharp: ['0px', '0px'],
  rounded: ['8px', '10px'],
  pill: ['999px', '20px'],
};

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const SERIF = "ui-serif, Georgia, 'Times New Roman', serif";
const FONT_STACKS: Record<string, string> = {
  system_sans: SANS,
  system_serif: SERIF,
  inter: `Inter, ${SANS}`,
  work_sans: `'Work Sans', ${SANS}`,
  lora: `Lora, ${SERIF}`,
  source_serif: `'Source Serif 4', 'Source Serif Pro', ${SERIF}`,
  barlow: `Barlow, ${SANS}`,
};
/** Barlow Condensed is narrow: headings are larger, bold and in capitals. */
const CONDENSED_HEADINGS = {
  '--hc-heading-font': `'Barlow Condensed', 'Arial Narrow', ${SANS}`,
  '--hc-heading-weight': 800,
  '--hc-heading-case': 'uppercase',
  '--hc-heading-scale': 1.25,
};

const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = channels(hex).map((value) => {
    const s = value / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [low = 0, high = 0] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

/** Secondary text on the header colors: as soft as 4.5:1 allows (§8.8). */
export function softText(text: string, on: string): string {
  const [from, to] = [channels(text), channels(on)];
  for (const share of [0.3, 0.2, 0.1]) {
    const mixed = `#${from
      .map((value, i) => Math.round(value * (1 - share) + (to[i] ?? 0) * share))
      .map((value) => value.toString(16).padStart(2, '0'))
      .join('')}`;
    if (contrast(mixed, on) >= 4.5) return mixed;
  }
  return text;
}

export function themeStyle(theme: Theme): CSSProperties {
  const { header = '#f5f5f6', header_text = '#111827' } = theme.colors;
  const [radius, cardRadius] = RADIUS[theme.corner_style] ?? ['8px', '10px'];
  return {
    '--hc-background': theme.colors['background'],
    '--hc-surface': theme.colors['surface'],
    '--hc-text': theme.colors['text'],
    '--hc-muted': theme.colors['muted_text'],
    '--hc-accent': theme.colors['accent'],
    '--hc-accent-text': theme.colors['accent_text'],
    '--hc-header': header,
    '--hc-header-text': header_text,
    '--hc-header-muted': softText(header_text, header),
    '--hc-error': theme.colors['error'],
    '--hc-radius': radius,
    '--hc-card-radius': cardRadius,
    '--hc-font': FONT_STACKS[theme.font] ?? SANS,
    '--hc-logo-height': `${String(theme.logo_height_px)}px`,
    ...(theme.font === 'barlow' ? CONDENSED_HEADINGS : {}),
  } as CSSProperties;
}
