import { useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { StatusBadge, Dialog, Button, inputClass } from '../../../shared/ui';
import { useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs';
import { productTypesQuery } from '../api/queries';
import { productMessages as m } from '../lib/messages';

type ProductTypePickerProps = {
  environmentId: string;
  onPick: (productTypeId: string) => void;
  onCancel: () => void;
};

/** Step 1 of creating a product: a searchable list of product types (F07 §12.2). */
export function ProductTypePicker({ environmentId, onPick, onCancel }: ProductTypePickerProps) {
  const t = useT();
  const { api } = useRouter().options.context;
  const [text, setText] = useState('');
  const search = useDebounced(text.trim(), 250);
  const types = useQuery(productTypesQuery(api, environmentId, search));
  const items = types.data?.items ?? [];
  return (
    <Dialog
      open
      title={t(m.create_.title)}
      description={t(m.create_.description)}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      footer={<Button onClick={onCancel}>{t(m.create_.cancel)}</Button>}
    >
      <div className="flex flex-col gap-3">
        <input
          type="search"
          aria-label={t(m.create_.search)}
          placeholder={t(m.create_.search)}
          className={inputClass}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        {types.isError ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.create_.failed)}
          </p>
        ) : null}
        {types.isSuccess && items.length === 0 ? (
          <p className="text-muted-fg text-sm">
            {t(search === '' ? m.create_.none : m.create_.empty)}
          </p>
        ) : null}
        <ul aria-label={t(m.create_.title)} className="flex flex-col gap-1">
          {items.map((type) => (
            <li key={type.id}>
              <button
                type="button"
                className="hover:bg-subtle flex w-full items-center gap-2 rounded-md border border-transparent px-3 py-2 text-left text-sm focus-visible:border-accent"
                onClick={() => {
                  onPick(type.id);
                }}
              >
                <span className="flex-1 font-medium">{type.name}</span>
                {type.kind === 'standard' ? null : (
                  <StatusBadge tone="info">{t(m.kind[type.kind])}</StatusBadge>
                )}
                {type.has_variants ? (
                  <StatusBadge tone="neutral">{t(m.create_.variants)}</StatusBadge>
                ) : null}
                <span className="text-muted-fg text-xs">
                  {t(m.create_.attributes, {
                    count: type.product_attributes.length + type.variant_attributes.length,
                  })}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}
