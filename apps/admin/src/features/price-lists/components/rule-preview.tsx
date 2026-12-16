import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { channelPriceRulePreview } from '@commerce/contracts';
import { useState } from 'react';
import type { z } from 'zod';
import { useT } from '../../../shared/i18n';
import { Button, StatusBadge, type StatusTone } from '../../../shared/ui';
import { channelPricingMessages as m } from '../lib/channel-pricing-messages';
import type { RulePayload } from './rule-form';

type Preview = z.output<typeof channelPriceRulePreview.output>;
type Flag = Preview['items'][number]['flags'][number];

const FLAG_TONE: Record<Flag, StatusTone> = {
  locked: 'neutral',
  no_source_price: 'warn',
  no_target_listing: 'neutral',
  raised_to_margin: 'info',
  below_margin: 'bad',
  skipped_margin: 'warn',
  unchanged: 'neutral',
  created: 'info',
};

type Props = {
  client: ApiClientOptions;
  /** A stored rule previews by id with the unsaved edits on top. */
  ruleId?: string;
  payload: () => RulePayload;
};

const cell = 'border-border border-b px-2 py-1.5 text-left';

/** The live preview of a rule (F12 §12.10): source price → raw → rounded → final, margin, flags. */
export function RulePreview({ client, ruleId, payload }: Props) {
  const t = useT();
  const [result, setResult] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = async () => {
    setProblem(null);
    const values = payload();
    if (values.source_channel_id === '' || values.target_channel_id === '') {
      setProblem(t(m.preview.empty));
      return;
    }
    try {
      setResult(
        await callOperation(client, channelPriceRulePreview, {
          ...(ruleId ? { id: ruleId } : {}),
          ...values,
          sample_size: 20,
        }),
      );
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.detail.actionFailed));
    }
  };

  return (
    <>
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold">{t(m.preview.title)}</h2>
        {result?.rate ? (
          <span className="text-muted-fg num text-xs">
            {t(m.preview.rate, { rate: result.rate })}
          </span>
        ) : null}
        <Button
          className="ml-auto"
          onClick={() => {
            void load();
          }}
        >
          {t(m.preview.refresh)}
        </Button>
      </div>
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {result && result.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.preview.noItems)}</p>
      ) : null}
      {result && result.items.length > 0 ? (
        <table className="w-full text-sm" aria-label={t(m.preview.title)}>
          <thead className="text-muted-fg text-xs">
            <tr>
              <th className={cell}>{t(m.preview.variant)}</th>
              <th className={cell}>{t(m.preview.source)}</th>
              <th className={cell}>{t(m.preview.raw)}</th>
              <th className={cell}>{t(m.preview.rounded)}</th>
              <th className={cell}>{t(m.preview.result)}</th>
              <th className={cell}>{t(m.preview.current)}</th>
              <th className={cell}>{t(m.preview.margin)}</th>
              <th className={cell}>{t(m.preview.flags)}</th>
            </tr>
          </thead>
          <tbody>
            {result.items.map((item) => (
              <tr key={item.variant_id}>
                <td className={cell}>
                  {item.product_name}
                  <span className="text-muted-fg num ml-2">{item.sku}</span>
                </td>
                <td className={`${cell} num`}>{item.source_price}</td>
                <td className={`${cell} num`}>{item.raw}</td>
                <td className={`${cell} num`}>{item.rounded}</td>
                <td className={`${cell} num font-medium`}>{item.result}</td>
                <td className={`${cell} num`}>{item.current_price}</td>
                <td className={`${cell} num`}>{item.margin_percent}</td>
                <td className={cell}>
                  <span className="flex flex-wrap gap-1">
                    {item.flags.map((flag) => (
                      <StatusBadge key={flag} tone={FLAG_TONE[flag]}>
                        {t(m.flags[flag])}
                      </StatusBadge>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}
