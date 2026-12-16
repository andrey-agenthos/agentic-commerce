import { useT } from '../../../shared/i18n';
import { discountsMessages as m } from '../lib/messages';

/** The Type column of the promotions list: the type's name, not its code. */
export function TypeCell({ type }: { type: string }) {
  const t = useT();
  const label = (m.types as Record<string, typeof m.title>)[type];
  return <span>{label ? t(label) : type}</span>;
}
