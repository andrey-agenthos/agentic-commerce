import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import {
  productGet,
  productReorderVariants,
  productSetDefaultVariant,
  variantDelete,
  type Product,
  type Variant,
} from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { variantBulkUpdate, variantChannelListingBulkUpdate } from '../../api/catalog-contracts';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  StatusBadge,
  cn,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
} from '../../../../shared/ui';
import { isPrice, priceWarnings } from '../../lib/money';
import { editorMessages as m } from '../../lib/editor-messages';
import { variantMessages as v } from '../../lib/variant-messages';
import { productMessages } from '../../lib/messages';
import { GeneratorDialog } from './generator-dialog';

type Channel = { id: string; name: string; code: string; currency: string };

type VariantsCardProps = {
  client: ApiClientOptions;
  product: Product;
  channels: readonly Channel[];
  canReadCost: boolean;
  canWrite: boolean;
  /** The price follows the items of the bundle (F11 BR-F11-20). */
  priceManaged: boolean;
  base: string;
  onChanged: (product: Product) => void;
  onOpen: (href: string) => void;
};

type Cell = 'name' | 'sku' | 'gtin' | 'price' | 'compare_at' | 'cost' | 'available';
type Draft = Partial<Record<Cell, string | boolean>>;

const sorted = (variants: readonly Variant[]) =>
  [...variants].sort((a, b) => a.sort_order - b.sort_order);

/** The current value of a cell: the draft, else the saved variant. */
function valueOf(variant: Variant, channel: string, draft: Draft | undefined, cell: Cell) {
  const listing = variant.channel_listings.find((item) => item.channel === channel);
  const saved: Record<Cell, string | boolean> = {
    name: variant.name ?? '',
    sku: variant.sku ?? '',
    gtin: variant.gtin ?? '',
    price: listing?.price ?? '',
    compare_at: listing?.compare_at ?? '',
    cost: listing?.cost ?? '',
    available: listing?.is_available_for_purchase ?? true,
  };
  return draft?.[cell] ?? saved[cell];
}

/** The variants datagrid of a multi-variant product (§12.3.4): edits pile up, one save sends them. */
export function VariantsCard({
  client,
  product,
  channels,
  canReadCost,
  canWrite,
  priceManaged,
  base,
  onChanged,
  onOpen,
}: VariantsCardProps) {
  const t = useT();
  const variants = sorted(product.variants);
  const listed = channels.filter((channel) =>
    product.channel_listings.some((listing) => listing.channel === channel.id),
  );
  const [channel, setChannel] = useState(listed[0]?.id ?? '');
  const selected = listed.find((item) => item.id === channel) ?? listed[0];
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [generating, setGenerating] = useState(false);
  const [deleting, setDeleting] = useState<Variant | null>(null);
  const [announce, setAnnounce] = useState('');
  const [summary, setSummary] = useState('');
  const count = Object.values(drafts).reduce(
    (total, draft) => total + Object.keys(draft).length,
    0,
  );

  const set = (id: string, cell: Cell, value: string | boolean) => {
    setDrafts((previous) => ({ ...previous, [id]: { ...previous[id], [cell]: value } }));
  };

  const invalid = (id: string, cell: Cell, value: string) =>
    (cell === 'price' || cell === 'compare_at' || cell === 'cost') && !isPrice(value)
      ? t(v.grid.invalidPrice)
      : '';
  const blocked = variants.some((variant) =>
    (['price', 'compare_at', 'cost'] as const).some((cell) => {
      const value = drafts[variant.id]?.[cell];
      return typeof value === 'string' && !isPrice(value);
    }),
  );

  const save = useMutation({
    mutationFn: async () => {
      const channelId = selected?.id ?? '';
      const updates = variants.flatMap((variant) => {
        const draft = drafts[variant.id];
        if (!draft) return [];
        const patch: Record<string, string | null> = {};
        for (const cell of ['name', 'sku', 'gtin'] as const) {
          const value = draft[cell];
          if (typeof value === 'string') patch[cell] = value.trim() === '' ? null : value.trim();
        }
        return Object.keys(patch).length === 0
          ? []
          : [{ id: variant.id, expected_version: variant.version, ...patch }];
      });
      const prices = variants.flatMap((variant) => {
        const draft = drafts[variant.id];
        if (
          !draft ||
          !(['price', 'compare_at', 'cost', 'available'] as const).some((c) => c in draft)
        )
          return [];
        const text = (cell: 'price' | 'compare_at' | 'cost') => {
          const value = String(valueOf(variant, channelId, draft, cell)).trim();
          return value === '' ? null : value;
        };
        return [
          {
            variant: variant.id,
            channel: channelId,
            price: text('price'),
            compare_at: text('compare_at'),
            ...(canReadCost ? { cost: text('cost') } : {}),
            is_available_for_purchase: valueOf(variant, channelId, draft, 'available') === true,
          },
        ];
      });
      const failed: Record<string, string> = {};
      const collect = (
        result: {
          results: readonly {
            status: string;
            error: { message?: string | undefined; code: string } | null;
          }[];
        },
        ids: string[],
      ) => {
        result.results.forEach((item, index) => {
          const id = ids[index];
          if (!id) return;
          if (item.status === 'failed') failed[id] = item.error?.message ?? item.error?.code ?? '';
        });
      };
      if (updates.length > 0) {
        const result = await callOperation(client, variantBulkUpdate, {
          items: updates,
          error_policy: 'reject_failed_rows',
        });
        collect(
          result,
          updates.map((item) => item.id),
        );
      }
      if (prices.length > 0) {
        const result = await callOperation(client, variantChannelListingBulkUpdate, {
          items: prices,
          source: 'manual',
          error_policy: 'reject_failed_rows',
        });
        collect(
          result,
          prices.map((item) => item.variant),
        );
      }
      const touched = new Set([
        ...updates.map((item) => item.id),
        ...prices.map((item) => item.variant),
      ]);
      const ok = touched.size - Object.keys(failed).length;
      return { failed, ok, touched };
    },
    onSuccess: async ({ failed, ok, touched }) => {
      setErrors(failed);
      setSummary(t(v.grid.savedSummary, { ok, failed: Object.keys(failed).length }));
      // Rows that saved are no longer drafts; failed rows keep their edits.
      setDrafts((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([id]) => failed[id] !== undefined || !touched.has(id)),
        ),
      );
      onChanged(await callOperation(client, productGet, { id: product.id }));
    },
  });

  const reorder = useMutation({
    mutationFn: (ids: string[]) =>
      callOperation(client, productReorderVariants, { id: product.id, variant_ids: ids }),
    onSuccess: onChanged,
  });
  const setDefault = useMutation({
    mutationFn: (id: string) =>
      callOperation(client, productSetDefaultVariant, { id: product.id, variant: id }),
    onSuccess: onChanged,
  });
  const remove = useMutation({
    mutationFn: (id: string) => callOperation(client, variantDelete, { id }),
    onSuccess: async () => {
      setDeleting(null);
      onChanged(await callOperation(client, productGet, { id: product.id }));
    },
  });

  const move = (index: number, delta: -1 | 1) => {
    const variant = variants[index];
    const target = index + delta;
    if (!variant || target < 0 || target >= variants.length) return;
    const order = variants.map((item) => item.id);
    order.splice(index, 1);
    order.splice(target, 0, variant.id);
    setAnnounce(t(v.grid.moved, { name: variant.display_name, position: target + 1 }));
    reorder.mutate(order);
  };

  const purchasable = selected
    ? variants.filter((variant) =>
        variant.channel_listings.some((item) => item.channel === selected.id && item.purchasable),
      ).length
    : 0;
  const failure = [save, reorder, setDefault, remove].find((mutation) => mutation.isError)?.error;

  const cellInput = (variant: Variant, cell: Cell, label: string, numeric: boolean) => {
    const value = String(valueOf(variant, selected?.id ?? '', drafts[variant.id], cell));
    const problem = invalid(variant.id, cell, value);
    return (
      <Input
        value={value}
        disabled={!canWrite || (priceManaged && (cell === 'price' || cell === 'compare_at'))}
        aria-label={t(v.grid.cellLabel, { column: label, name: variant.display_name })}
        aria-invalid={problem ? true : undefined}
        title={problem || undefined}
        inputMode={numeric ? 'decimal' : undefined}
        className={cn(numeric && 'num w-24 text-right', problem && 'border-bad-dot')}
        onChange={(event) => {
          set(variant.id, cell, event.target.value);
        }}
      />
    );
  };

  return (
    <Card title={t(m.page.variantsCard, { count: product.variants_count })}>
      <div className="flex flex-wrap items-center gap-3">
        {listed.length > 0 ? (
          <label className="flex items-center gap-2 text-sm">
            {t(v.grid.channel)}
            <Select
              value={selected?.id ?? ''}
              onValueChange={setChannel}
              className="w-auto"
              options={listed.map((item) => ({
                value: item.id,
                label: t(productMessages.channelLabel, { name: item.name, code: item.code }),
              }))}
            />
          </label>
        ) : (
          <p className="text-muted-fg text-sm">{t(v.grid.noChannels)}</p>
        )}
        {canWrite ? (
          <Button
            type="button"
            className="ml-auto"
            onClick={() => {
              setGenerating(true);
            }}
          >
            {t(v.grid.generate)}
          </Button>
        ) : null}
      </div>
      {priceManaged ? <p className="text-muted-fg text-xs">{t(m.pricingExtra.managed)}</p> : null}
      <div role="status" aria-live="polite" className="sr-only">
        {announce}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t(v.grid.label)}</caption>
          <thead>
            <tr className="text-muted-fg text-left text-xs">
              <th scope="col" className="py-1 pr-2 font-medium">
                {t(v.grid.default)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.selection)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.name)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.sku)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.price)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.compareAt)}
              </th>
              {canReadCost ? (
                <th scope="col" className="px-1 font-medium">
                  {t(v.grid.cost)}
                </th>
              ) : null}
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.available)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.gtin)}
              </th>
              <th scope="col" className="px-1 font-medium">
                {t(v.grid.stock)}
              </th>
              <th scope="col" className="px-1 font-medium">
                <span className="sr-only">{t(v.grid.open)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {variants.map((variant, index) => {
              const draft = drafts[variant.id];
              const warnings = priceWarnings({
                price: String(valueOf(variant, selected?.id ?? '', draft, 'price')),
                compare_at: String(valueOf(variant, selected?.id ?? '', draft, 'compare_at')),
                cost: String(valueOf(variant, selected?.id ?? '', draft, 'cost')),
              });
              return (
                <tr key={variant.id} className={cn('align-top', errors[variant.id] && 'bg-bad-bg')}>
                  <td className="py-1 pr-2">
                    <RadioGroup
                      value={variant.is_default ? variant.id : ''}
                      onValueChange={() => {
                        setDefault.mutate(variant.id);
                      }}
                    >
                      <RadioGroupItem
                        value={variant.id}
                        disabled={!canWrite || setDefault.isPending}
                        aria-label={t(v.grid.setDefault, { name: variant.display_name })}
                      />
                    </RadioGroup>
                  </td>
                  <td className="px-1 py-1">{variant.selection_signature ?? ''}</td>
                  <td className="px-1 py-1">{cellInput(variant, 'name', t(v.grid.name), false)}</td>
                  <td className="px-1 py-1">{cellInput(variant, 'sku', t(v.grid.sku), false)}</td>
                  <td className="px-1 py-1">
                    {selected ? cellInput(variant, 'price', t(v.grid.price), true) : null}
                    {warnings.belowCost ? (
                      <span role="status" className="text-warn-fg block text-xs">
                        {t(v.grid.belowCost)}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-1 py-1">
                    {selected ? cellInput(variant, 'compare_at', t(v.grid.compareAt), true) : null}
                    {warnings.compareLow ? (
                      <span role="status" className="text-warn-fg block text-xs">
                        {t(v.grid.compareLow)}
                      </span>
                    ) : null}
                  </td>
                  {canReadCost ? (
                    <td className="px-1 py-1">
                      {selected ? cellInput(variant, 'cost', t(v.grid.cost), true) : null}
                    </td>
                  ) : null}
                  <td className="px-1 py-2">
                    {selected ? (
                      <Checkbox
                        aria-label={t(v.grid.cellLabel, {
                          column: t(v.grid.available),
                          name: variant.display_name,
                        })}
                        checked={valueOf(variant, selected.id, draft, 'available') === true}
                        disabled={!canWrite}
                        onCheckedChange={(checked) => {
                          set(variant.id, 'available', checked);
                        }}
                      />
                    ) : null}
                  </td>
                  <td className="px-1 py-1">{cellInput(variant, 'gtin', t(v.grid.gtin), false)}</td>
                  <td className="text-muted-fg px-1 py-2">{t(v.grid.stockPending)}</td>
                  <td className="px-1 py-1">
                    <span className="flex items-center gap-1">
                      {canWrite ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            disabled={index === 0 || reorder.isPending}
                            aria-label={t(v.grid.moveUp, { name: variant.display_name })}
                            onClick={() => {
                              move(index, -1);
                            }}
                          >
                            {t(v.grid.up)}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={index === variants.length - 1 || reorder.isPending}
                            aria-label={t(v.grid.moveDown, { name: variant.display_name })}
                            onClick={() => {
                              move(index, 1);
                            }}
                          >
                            {t(v.grid.down)}
                          </Button>
                        </>
                      ) : null}
                      <a
                        href={`${base}/products/${product.id}/variants/${variant.id}`}
                        aria-label={t(v.page.openVariant, { name: variant.display_name })}
                        className="text-accent text-sm underline"
                        onClick={(event) => {
                          if (event.button !== 0 || event.metaKey || event.ctrlKey) return;
                          event.preventDefault();
                          onOpen(`${base}/products/${product.id}/variants/${variant.id}`);
                        }}
                      >
                        {t(v.grid.open)}
                      </a>
                      {canWrite ? (
                        <Button
                          type="button"
                          size="sm"
                          disabled={variants.length <= 1}
                          title={variants.length <= 1 ? t(v.grid.lastVariant) : undefined}
                          aria-label={t(v.grid.deleteTitle, { name: variant.display_name })}
                          onClick={() => {
                            setDeleting(variant);
                          }}
                        >
                          {t(v.grid.delete)}
                        </Button>
                      ) : null}
                    </span>
                    {errors[variant.id] ? (
                      <span role="alert" className="text-bad-fg block text-xs">
                        {t(v.grid.rowError, { message: errors[variant.id] ?? '' })}
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-muted-fg text-xs">
        {selected
          ? t(v.grid.footer, {
              count: product.variants_count,
              purchasable,
              channel: selected.name,
            })
          : t(v.grid.footerNoChannel, { count: product.variants_count })}
      </p>
      {summary ? (
        <p role="status" className="text-sm">
          {summary}
        </p>
      ) : null}
      {failure ? (
        <p role="alert" className="text-bad-fg text-sm">
          {failure instanceof ApiRequestError ? failure.message : t(v.grid.failed)}
        </p>
      ) : null}
      {count > 0 ? (
        <div className="flex items-center gap-3">
          <StatusBadge tone="warn">{t(v.grid.cellsChanged, { count })}</StatusBadge>
          <Button
            type="button"
            variant="primary"
            disabled={save.isPending || blocked}
            onClick={() => {
              setSummary('');
              save.mutate();
            }}
          >
            {save.isPending ? t(v.grid.saving) : t(v.grid.saveChanges)}
          </Button>
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setDrafts({});
              setErrors({});
            }}
          >
            {t(v.grid.discard)}
          </Button>
        </div>
      ) : null}
      {generating ? (
        <GeneratorDialog
          client={client}
          product={product}
          channels={listed}
          onClose={() => {
            setGenerating(false);
          }}
          onGenerated={onChanged}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(v.grid.deleteTitle, { name: deleting?.display_name ?? '' })}
        body={t(v.grid.deleteBody)}
        confirmLabel={t(v.grid.delete)}
        destructive
        onConfirm={() => {
          if (deleting) remove.mutate(deleting.id);
        }}
      />
    </Card>
  );
}
