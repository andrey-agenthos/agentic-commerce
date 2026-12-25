import type { Order } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { bundleName } from '../lib/bundles';
import { orderMessages as m } from '../messages';

/** Under a component's name: the bundle it was sold in. */
export function BundleHint({ order, line }: { order: Order; line: Order['lines'][number] }) {
  const t = useT();
  const name = bundleName(order, line);
  return name === null ? null : (
    <p className="text-muted-fg text-xs">{t(m.detail.inBundle, { name })}</p>
  );
}
