import type { ReactNode } from 'react';
import { CartDrawer } from '../components/cart-drawer';

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang={process.env['COMMERCE_LOCALE'] ?? 'en'}>
      <body>
        <main>{children}</main>
        <CartDrawer />
      </body>
    </html>
  );
}
