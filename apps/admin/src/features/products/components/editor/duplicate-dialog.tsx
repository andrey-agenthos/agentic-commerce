import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, RadioGroup, RadioGroupItem } from '../../../../shared/ui';
import { productDuplicate } from '../../api/catalog-contracts';
import { editorMessages as m } from '../../lib/editor-messages';

type DuplicateDialogProps = {
  client: ApiClientOptions;
  productId: string;
  productName: string;
  /** `inventory:adjust`: copying the stock locations creates stock rows. */
  canAdjustStock: boolean;
  onClose: () => void;
  /** The id of the copy; null when it is made in the background. */
  onDuplicated: (id: string | null) => void;
};

type SkuStrategy = 'clear' | 'suffix' | 'template';

/** What the copy takes over (§8.9), in display order, with the defaults of the operation. */
const OPTIONS = {
  attributes: true,
  variants: true,
  barcodes: false,
  media: true,
  channel_listings: true,
  categories: true,
  collections: true,
  tags: true,
  brand: true,
  seo: true,
  translations: true,
  metadata: true,
  stock: false,
} as const;
type Option = keyof typeof OPTIONS;

const TOKENS = ['{product_slug}', '{product_name}', '{type}', '{seq}', '{seq:3}'].join(', ');
const isStrategy = (value: string): value is SkuStrategy =>
  value === 'clear' || value === 'suffix' || value === 'template';

/** The "Duplicate…" modal (§8.9, F07.15): a name, the SKU strategy and what to copy. */
export function DuplicateDialog({
  client,
  productId,
  productName,
  canAdjustStock,
  onClose,
  onDuplicated,
}: DuplicateDialogProps) {
  const t = useT();
  const [name, setName] = useState(t(m.duplicate.copyOf, { name: productName }));
  const [strategy, setStrategy] = useState<SkuStrategy>('clear');
  const [template, setTemplate] = useState('{product_slug}-{seq:3}');
  const [options, setOptions] = useState<Record<Option, boolean>>({ ...OPTIONS });
  const shown = (Object.keys(OPTIONS) as Option[]).filter(
    (option) => option !== 'stock' || canAdjustStock,
  );
  const duplicate = useMutation({
    mutationFn: () =>
      callOperation(client, productDuplicate, {
        id: productId,
        name: name.trim(),
        sku_strategy: strategy,
        sku_template: strategy === 'template' ? template.trim() : null,
        ...options,
        stock: canAdjustStock && options.stock,
      }),
    onSuccess: (copy) => {
      onDuplicated(copy.product?.id ?? null);
    },
  });
  const background = (duplicate.data?.bulk_operation ?? null) !== null;
  const invalid = name.trim() === '' || (strategy === 'template' && template.trim() === '');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.duplicate.title)}
      description={t(m.duplicate.description)}
      footer={
        <Button
          type="button"
          variant="primary"
          disabled={duplicate.isPending || invalid || background}
          onClick={() => {
            duplicate.mutate();
          }}
        >
          {t(m.duplicate.confirm)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <label className="flex flex-col gap-1 font-medium">
          {t(m.duplicate.name)}
          <Input
            value={name}
            maxLength={250}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">{t(m.duplicate.skus)}</legend>
          <RadioGroup
            value={strategy}
            onValueChange={(next) => {
              if (isStrategy(next)) setStrategy(next);
            }}
          >
            {(
              [
                ['clear', m.duplicate.skuClear],
                ['suffix', m.duplicate.skuSuffix],
                ['template', m.duplicate.skuTemplate],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="flex items-center gap-2">
                <RadioGroupItem value={value} />
                {t(label)}
              </label>
            ))}
          </RadioGroup>
          {strategy === 'template' ? (
            <div className="flex flex-col gap-1">
              <label className="flex flex-col gap-1">
                {t(m.duplicate.skuTemplateLabel)}
                <Input
                  value={template}
                  maxLength={200}
                  onChange={(event) => {
                    setTemplate(event.target.value);
                  }}
                />
              </label>
              <span className="text-muted-fg text-xs">
                {t(m.duplicate.skuTemplateHint, { tokens: TOKENS })}
              </span>
            </div>
          ) : null}
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium">{t(m.duplicate.copy)}</legend>
          <ul className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
            {shown.map((option) => (
              <li key={option}>
                <label className="flex items-center gap-2">
                  <Checkbox
                    checked={options[option]}
                    onCheckedChange={(checked) => {
                      setOptions((previous) => ({ ...previous, [option]: checked }));
                    }}
                  />
                  {t(m.duplicate.options[option])}
                </label>
              </li>
            ))}
          </ul>
          {canAdjustStock && options.stock ? (
            <p className="text-muted-fg text-xs">{t(m.duplicate.stockHint)}</p>
          ) : null}
        </fieldset>
        {background ? (
          <p role="status" className="text-sm">
            {t(m.duplicate.background)}
          </p>
        ) : null}
        {duplicate.isError ? (
          <p role="alert" className="text-bad-fg text-xs">
            {duplicate.error instanceof ApiRequestError
              ? duplicate.error.message
              : t(m.actions.lifecycleFailed)}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
