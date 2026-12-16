import { callOperation } from '@commerce/api-client';
import { promotionMatchedVariants, type Promotion } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useFormat, useT } from '../../../shared/i18n';
import type { Client } from '../api/search';
import { builderMessages as m } from '../lib/builder-messages';
import type { ChannelRef } from './predicate-builder';

const MATERIALIZED = new Set(['scheduled', 'active', 'paused']);

/** Live usage meters and the matched-variant count of a saved promotion (F13 §12.2 F, summary). */
export function PromotionUsage({
  promotion,
  client,
  channels,
}: {
  promotion: Promotion;
  client: Client;
  channels: readonly ChannelRef[];
}) {
  const t = useT();
  const format = useFormat();
  const materialized = MATERIALIZED.has(promotion.status);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const matches = useQuery({
    queryKey: ['promotion-matched-count', client.environmentId, promotion.id, promotion.version],
    queryFn: () =>
      callOperation(client, promotionMatchedVariants, {
        id: promotion.id,
        first: 1,
        include_total: true,
      }),
    enabled: materialized,
  });
  const spent = Object.entries(promotion.discount_totals);
  return (
    <section
      aria-label={t(m.sections.limits)}
      className="border-border bg-panel flex flex-col gap-2 rounded-md border p-4 text-sm"
    >
      <h2 className="text-sm font-semibold">{t(m.sections.limits)}</h2>
      {promotion.max_redemptions !== null ? (
        <p className="num">
          {t(m.limits.usage, {
            used: format.number(promotion.redemption_count),
            limit: format.number(promotion.max_redemptions),
          })}
        </p>
      ) : null}
      {spent.map(([channelId, amount]) => {
        const channel = channels.find((item) => item.id === channelId);
        return (
          <p key={channelId} className="num">
            {t(m.limits.spent, {
              amount: channel ? format.money(amount, channel.currency) : amount,
              channel: channel?.name ?? channelId,
            })}
          </p>
        );
      })}
      {materialized ? (
        matches.data?.total_count !== undefined ? (
          <p className="num">{t(m.summary.matches, { count: matches.data.total_count })}</p>
        ) : null
      ) : (
        <p className="text-muted-fg text-xs">{t(m.summary.matchesPending)}</p>
      )}
    </section>
  );
}
