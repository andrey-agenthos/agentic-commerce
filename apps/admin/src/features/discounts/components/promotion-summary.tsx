import { useFormat, useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import {
  effectiveValueType,
  readinessIssues,
  type PromotionDraft,
  type ReadinessIssue,
} from '../lib/builder';
import { builderMessages as m } from '../lib/builder-messages';
import { discountsMessages } from '../lib/messages';
import type { ChannelRef } from './predicate-builder';

/** Plain-language lines describing a draft (F13 §12.2 summary panel and activation dialog). */
export function useSummaryLines(channels: readonly ChannelRef[]) {
  const t = useT();
  const format = useFormat();
  return (draft: PromotionDraft): string[] => {
    const lines: string[] = [t(discountsMessages.types[draft.type])];
    const first = draft.rules[0];
    if (first) {
      const valueType = effectiveValueType(draft.type, first);
      if (first.reward_type === 'gift') {
        lines.push(t(m.summary.reward.gift, { count: first.gift_variants.length }));
      } else if (draft.type === 'tiered') lines.push(t(m.summary.reward.tiers));
      else if (draft.type === 'bundle' && first.bundle_reward_mode !== 'per_item') {
        lines.push(t(m.summary.reward.bundle));
      } else if (valueType === 'percentage' && first.same_value && first.reward_value !== '') {
        lines.push(t(m.summary.reward.percent, { value: first.reward_value }));
      } else lines.push(t(m.summary.reward.perChannel));
    }
    if (draft.rules.length > 1) lines.push(t(m.summary.rules, { count: draft.rules.length }));
    const names = channels
      .filter((channel) => draft.channel_ids.includes(channel.id))
      .map((channel) => channel.name);
    lines.push(
      names.length === 0
        ? t(m.summary.noChannels)
        : t(m.summary.channels, { names: format.list(names) }),
    );
    lines.push(
      draft.starts_at === '' && draft.ends_at === ''
        ? t(m.summary.startsOnActivation)
        : t(m.summary.window, {
            start:
              draft.starts_at === ''
                ? t(m.summary.startsOnActivation)
                : format.dateTime(draft.starts_at),
            end: draft.ends_at === '' ? t(m.summary.noEnd) : format.dateTime(draft.ends_at),
          }),
    );
    lines.push(t(draft.eligibility === 'specific' ? m.summary.specific : m.summary.everyone));
    if (draft.is_code_gated) lines.push(t(m.summary.codeGated));
    if (draft.max_redemptions.trim() !== '') {
      lines.push(t(m.summary.limit, { count: Number(draft.max_redemptions) }));
    }
    if (draft.is_exclusive) lines.push(t(m.summary.exclusive));
    else {
      const combos = (
        [
          ['combines_with_catalogue', m.combinations.catalogue],
          ['combines_with_line', m.combinations.line],
          ['combines_with_order', m.combinations.order],
          ['combines_with_voucher', m.combinations.voucher],
          ['combines_with_shipping', m.combinations.shipping],
        ] as const
      )
        .filter(([key]) => draft[key])
        .map(([, label]) => t(label));
      lines.push(
        combos.length === 0
          ? t(m.summary.combinesNothing)
          : t(m.summary.combines, { names: format.list(combos) }),
      );
    }
    return lines;
  };
}

/** The text of one readiness issue. */
export function useIssueText(channels: readonly ChannelRef[]) {
  const t = useT();
  return (issue: ReadinessIssue): string => {
    const message = m.issues[issue.code];
    const channel = channels.find((item) => item.id === issue.channel)?.name ?? issue.channel;
    return t(message, {
      rule: String((issue.rule ?? 0) + 1),
      channel: channel ? t(m.issues.inChannel, { channel }) : '',
    });
  };
}

/** The sticky right panel of the builder: summary and live readiness. */
export function PromotionSummary({
  draft,
  channels,
}: {
  draft: PromotionDraft;
  channels: readonly ChannelRef[];
}) {
  const t = useT();
  const lines = useSummaryLines(channels)(draft);
  const issueText = useIssueText(channels);
  const issues = readinessIssues(draft);
  return (
    <section
      aria-label={t(m.sections.summary)}
      className="border-border bg-panel flex flex-col gap-3 rounded-md border p-4"
    >
      <h2 className="text-sm font-semibold">{t(m.sections.summary)}</h2>
      <ul className="flex flex-col gap-1 text-sm">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {issues.length === 0 ? (
        <StatusBadge tone="ok">{t(m.summary.ready)}</StatusBadge>
      ) : (
        <div className="flex flex-col gap-2">
          <StatusBadge tone="warn">{t(m.summary.issues, { count: issues.length })}</StatusBadge>
          <ul
            aria-label={t(m.summary.issues, { count: issues.length })}
            className="text-muted-fg flex flex-col gap-1 text-xs"
          >
            {issues.map((issue) => {
              const text = issueText(issue);
              return <li key={text}>{text}</li>;
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
