import { readPageLayout } from '../lib/layout';
import { Zone } from './zone';

/** The cart drawer's merchandising zone: the `cart_drawer` custom-key template (F27 §8.1). */
export async function CartDrawer() {
  const page = await readPageLayout({ type: 'custom', key: 'cart_drawer' }, ['products']);
  return (
    <aside className="cart-drawer">
      <Zone page={page} template="cart_drawer" zone="upsell" />
    </aside>
  );
}
