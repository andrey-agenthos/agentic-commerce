import type { ReactNode } from 'react';
// Barlow (OFL), served by this app; a browser loads it only where the theme uses it (§8.8).
import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow/700.css';
import '@fontsource/barlow-condensed/800.css';
import './styles.css';

export const metadata = { robots: { index: false, follow: false } };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
