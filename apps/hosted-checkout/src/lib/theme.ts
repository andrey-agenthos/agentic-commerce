import type { CSSProperties } from 'react';

// §8.8 the resolved theme as CSS custom properties, rendered on the server. Fonts are local stacks:
// the page loads no third-party resource (BR-F30-61, CSP), so a named font is used when the
// shopper's system has it and the stack falls back to the system face.

export type Theme = {
  colors: Record<string, string>;
  font: string;
  corner_style: string;
  logo_asset_id: string | null;
  logo_height_px: number;
};

const RADIUS: Record<string, string> = { sharp: '0px', rounded: '8px', pill: '999px' };

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const SERIF = "ui-serif, Georgia, 'Times New Roman', serif";
const FONT_STACKS: Record<string, string> = {
  system_sans: SANS,
  system_serif: SERIF,
  inter: `Inter, ${SANS}`,
  work_sans: `'Work Sans', ${SANS}`,
  lora: `Lora, ${SERIF}`,
  source_serif: `'Source Serif 4', 'Source Serif Pro', ${SERIF}`,
};

export function themeStyle(theme: Theme): CSSProperties {
  return {
    '--hc-background': theme.colors['background'],
    '--hc-surface': theme.colors['surface'],
    '--hc-text': theme.colors['text'],
    '--hc-muted': theme.colors['muted_text'],
    '--hc-accent': theme.colors['accent'],
    '--hc-accent-text': theme.colors['accent_text'],
    '--hc-error': theme.colors['error'],
    '--hc-radius': RADIUS[theme.corner_style] ?? '8px',
    '--hc-font': FONT_STACKS[theme.font] ?? SANS,
    '--hc-logo-height': `${String(theme.logo_height_px)}px`,
  } as CSSProperties;
}
