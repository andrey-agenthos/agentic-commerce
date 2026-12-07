import type { Attribute } from '@commerce/contracts';
import { useFormat, useT } from '../../../shared/i18n';
import { attributesMessages as m } from '../lib/messages';

/** The Usage tab (§12.3.4): where the attribute is assigned and how many owners hold a value. */
export function UsageTab({ attribute }: { attribute: Attribute }) {
  const t = useT();
  const format = useFormat();
  const rows = [
    { label: m.usage.types, value: attribute.assigned_type_count },
    { label: m.usage.products, value: attribute.usage_count },
    { label: m.usage.values, value: attribute.value_count },
  ];
  return (
    <section className="bg-panel border-border flex max-w-xl flex-col gap-3 rounded-lg border p-4">
      {attribute.assigned_type_count === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.usage.none)}</p>
      ) : (
        <p className="text-sm">{t(m.usage.typeCount, { count: attribute.assigned_type_count })}</p>
      )}
      <dl className="grid grid-cols-2 gap-2 text-sm">
        {rows.map((row) => (
          <div key={row.label.key} className="contents">
            <dt className="text-muted-fg">{t(row.label)}</dt>
            <dd className="num text-right">{format.number(row.value)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
