import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { placementPreview } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { z } from 'zod';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Button, Select, StatusBadge, Switch } from '../../../shared/ui';
import { messageOf } from '../api/placement-queries';
import { draftIssues, draftToPreview, type PlacementDraft } from '../lib/placement-form';
import { placementMessages } from '../lib/placement-messages';

const m = placementMessages.preview;
const sourceLabel = placementMessages.source as Record<string, MessageDescriptor | undefined>;

type Channel = { id: string; name: string };
type Client = ApiClientOptions & { environmentId: string };

/**
 * §12.6 preview pane: a product (product context) or cart items (cart context), a channel and a
 * language, optionally one experiment variant; runs `placement.preview` with the form as it is
 * and shows the items with reasons, and with Explain the signals, scores, steps and left-out
 * candidates (AC-F11-28).
 */
export function PlacementPreview({
  client,
  getDraft,
  contextType,
  variantKeys,
  channels,
  locales,
  productSearch,
  variantSearch,
}: {
  client: Client;
  /** The form as it is, read when the preview runs. */
  getDraft: () => PlacementDraft;
  contextType: PlacementDraft['context_type'];
  variantKeys: readonly string[];
  channels: readonly Channel[];
  locales: readonly string[];
  productSearch: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
  variantSearch: (query: string, signal: AbortSignal) => Promise<PickerOption[]>;
}) {
  const t = useT();
  const format = useFormat();
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [locale, setLocale] = useState(locales[0] ?? '');
  const [product, setProduct] = useState<PickerOption[]>([]);
  const [lines, setLines] = useState<PickerOption[]>([]);
  const [variant, setVariant] = useState('');
  const [explain, setExplain] = useState(true);
  const [problem, setProblem] = useState<MessageDescriptor | null>(null);
  const preview = useMutation({
    mutationFn: (input: z.input<typeof placementPreview.input>) =>
      callOperation(client, placementPreview, input),
  });
  const result = preview.data;
  const supported = contextType === 'product' || contextType === 'cart';
  const names = new Map([...product, ...lines].map((option) => [option.id, option.label]));
  const nameOf = (id: string) => names.get(id) ?? id;

  if (channels.length === 0) return <p className="text-muted-fg text-sm">{t(m.noChannel)}</p>;
  if (!supported) return <p className="text-muted-fg text-sm">{t(m.contextUnsupported)}</p>;

  const run = () => {
    const draft = getDraft();
    if (draftIssues(draft).length > 0) {
      setProblem(m.invalid);
      return;
    }
    const context =
      contextType === 'product'
        ? product[0] === undefined
          ? null
          : { product_id: product[0].id }
        : lines.length === 0
          ? null
          : { lines: lines.map((line) => ({ variant_id: line.id, quantity: 1 })) };
    if (context === null) {
      setProblem(m.needContext);
      return;
    }
    setProblem(null);
    preview.mutate({
      placement: draft.key,
      channel_id: channelId,
      ...(locale === '' ? {} : { locale }),
      context,
      explain,
      ...draftToPreview(draft, variant === '' ? null : variant),
    });
  };

  return (
    <div className="flex flex-col gap-3" data-testid="placement-preview">
      <p className="text-muted-fg text-xs">{t(m.hint)}</p>
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-xs">
          {t(m.channel)}
          <Select
            value={channelId}
            onValueChange={setChannelId}
            options={channels.map((channel) => ({ value: channel.id, label: channel.name }))}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          {t(m.locale)}
          <Select
            value={locale}
            onValueChange={setLocale}
            options={locales.map((code) => ({ value: code, label: code }))}
          />
        </label>
      </div>
      {contextType === 'product' ? (
        <EntityPicker
          label={t(m.product)}
          value={product}
          queryKey={['merch-placement-preview-product', client.environmentId]}
          search={productSearch}
          onChange={(next) => {
            setProduct(next.slice(-1));
          }}
        />
      ) : (
        <EntityPicker
          label={t(m.cart)}
          multiple
          value={lines}
          queryKey={['merch-placement-preview-variants', client.environmentId]}
          search={variantSearch}
          onChange={(next) => {
            setLines(next.slice(0, 20));
          }}
        />
      )}
      <div className="flex flex-wrap items-end gap-3">
        {variantKeys.length > 0 ? (
          <label className="flex w-40 flex-col gap-1 text-xs">
            {t(m.variant)}
            <Select
              value={variant}
              onValueChange={setVariant}
              options={[
                { value: '', label: t(m.base) },
                ...variantKeys.map((key) => ({ value: key, label: key })),
              ]}
            />
          </label>
        ) : null}
        <label className="flex items-center gap-2 pb-2 text-xs">
          <Switch checked={explain} onCheckedChange={setExplain} />
          {t(m.explain)}
        </label>
        <Button className="ml-auto" disabled={preview.isPending} onClick={run}>
          {t(preview.isPending ? m.running : m.run)}
        </Button>
      </div>
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {t(problem)}
        </p>
      )}
      {preview.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed, { message: messageOf(preview.error) ?? '' })}
        </p>
      ) : null}
      {result === undefined ? null : (
        <div className="flex flex-col gap-3" data-testid="placement-preview-result">
          {result.items.length === 0 ? (
            <p className="text-muted-fg text-sm">
              {t(result.empty_reason === null ? m.empty : m.emptyReason[result.empty_reason])}
            </p>
          ) : (
            <ol className="grid grid-cols-2 gap-2">
              {result.items.map((item) => (
                <li
                  key={item.product.id}
                  className="border-border flex flex-col gap-1 rounded-md border p-2 text-sm"
                >
                  <span className="font-medium">{item.product.name}</span>
                  {item.reason === null ? null : (
                    <StatusBadge tone="info">{item.reason.label}</StatusBadge>
                  )}
                  <span className="text-muted-fg num text-xs">
                    {t(m.score, { score: format.number(item.score) })}
                  </span>
                  {item.explain === null ? null : (
                    <dl className="text-muted-fg text-xs">
                      <dt className="sr-only">{t(m.signals)}</dt>
                      {Object.entries(item.explain.signals).map(([source, signal]) => {
                        const label = sourceLabel[source];
                        return (
                          <dd key={source} className="num">
                            {label === undefined ? source : t(label)} {format.number(signal)}
                          </dd>
                        );
                      })}
                      {item.explain.pinned ? <dd>{t(m.pinned)}</dd> : null}
                    </dl>
                  )}
                </li>
              ))}
            </ol>
          )}
          {explain && result.steps.length > 0 ? (
            <section aria-label={t(m.steps)} className="text-xs">
              <h3 className="text-muted-fg mb-1">{t(m.steps)}</h3>
              <ul className="flex flex-col gap-0.5">
                {result.steps.map((step, index) => {
                  const label = sourceLabel[step.source];
                  const line = t(m.stepLine, {
                    source: label === undefined ? step.source : t(label),
                    weight: format.number(step.weight),
                    candidates: step.candidates,
                  });
                  return (
                    // eslint-disable-next-line react/no-array-index-key -- FE-20: steps are positional
                    <li key={index}>
                      {line}
                      {step.skipped === null
                        ? null
                        : ` ${t(m.skipped, { reason: t(m.skipReason[step.skipped]) })}`}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          {explain && result.filtered_out.length > 0 ? (
            <section aria-label={t(m.filteredOut)} className="text-xs">
              <h3 className="text-muted-fg mb-1">{t(m.filteredOut)}</h3>
              <ul className="flex flex-col gap-0.5">
                {result.filtered_out.map((entry) => (
                  <li key={entry.product_id}>
                    {t(m.reason, {
                      product: nameOf(entry.product_id),
                      reason: t(m.filterReason[entry.reason]),
                    })}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
