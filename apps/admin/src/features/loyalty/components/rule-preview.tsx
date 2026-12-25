import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { loyaltyEarnRulePreview, orderList, type LoyaltyEarnRule } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker, useDebounced, type PickerOption } from '../../../shared/inputs';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { isPreviewable, ruleBody, type RuleDraft } from '../lib/rule-draft';

const m = loyaltyMessages;
type PreviewBody = ReturnType<typeof ruleBody> & { rule_type: RuleDraft['type'] };

/** §12.5 live preview: what a chosen order earns with the rule as it stands in the form. */
export function RulePreview({
  client,
  draft,
  rule,
  currency,
}: {
  client: ApiClientOptions & { environmentId: string };
  draft: RuleDraft;
  rule: LoyaltyEarnRule | null;
  currency: string;
}) {
  const t = useT();
  const format = useFormat();
  const [order, setOrder] = useState<PickerOption | null>(null);
  const ready = isPreviewable(draft);
  const body = JSON.stringify({
    ...ruleBody(draft, rule, currency),
    name: draft.name.trim() || t(m.rules.preview.thisRule),
    rule_type: draft.type,
  });
  const settled = useDebounced(body, 400);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const preview = useQuery({
    queryKey: [loyaltyEarnRulePreview.name, client.environmentId, rule?.id, order?.id, settled],
    queryFn: ({ signal }) =>
      callOperation(
        client,
        loyaltyEarnRulePreview,
        {
          ...(JSON.parse(settled) as PreviewBody),
          ...(rule ? { id: rule.id } : {}),
          order_id: order?.id ?? '',
        },
        { signal },
      ),
    enabled: order !== null && ready && settled === body,
    placeholderData: (previous) => previous,
    retry: false,
  });
  return (
    <section
      className="border-border flex flex-col gap-2 rounded-md border p-3"
      data-testid="loyalty-rule-preview"
    >
      <h3 className="text-sm font-semibold">{t(m.rules.preview.title)}</h3>
      <EntityPicker
        label={t(m.rules.preview.order)}
        value={order ? [order] : []}
        queryKey={['loyalty-rule-orders', client.environmentId]}
        search={async (search) => {
          const page = await callOperation(client, orderList, { first: 20, search });
          return page.items.map((item) => ({
            id: item.id,
            label: item.number ?? item.id,
            secondary: [item.customer.name, format.money(item.total.amount, item.total.currency)]
              .filter(Boolean)
              .join(' · '),
          }));
        }}
        onChange={(options) => {
          setOrder(options[0] ?? null);
        }}
      />
      {order === null ? (
        <p className="text-muted-fg text-xs">{t(m.rules.preview.hint)}</p>
      ) : !ready ? (
        <p className="text-muted-fg text-xs">{t(m.rules.preview.incomplete)}</p>
      ) : preview.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problemOf(preview.error).message ?? t(m.failed)}
        </p>
      ) : preview.data ? (
        <div aria-live="polite" className="flex flex-col gap-1 text-sm">
          <p className="font-medium">
            {t(m.rules.preview.result, {
              points: format.number(preview.data.points),
              before: format.number(preview.data.points_without_rule),
            })}
          </p>
          {preview.data.applies ? null : (
            <p className="text-muted-fg text-xs">{t(m.rules.preview.notApplied)}</p>
          )}
          <ul className="text-muted-fg text-xs">
            {preview.data.entries.map((entry, index) => (
              <li key={entry.rule_id ?? `new-${String(index)}`}>
                {t(m.rules.preview.entry, {
                  name:
                    entry.name === 'purchase' || entry.name === ''
                      ? t(m.rules.type.purchase)
                      : entry.name,
                  points: format.number(entry.points),
                })}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
