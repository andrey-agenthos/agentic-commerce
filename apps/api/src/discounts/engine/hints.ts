import { createHash } from 'node:crypto';
import {
  DISCOUNT_HINT_MESSAGES,
  encodePublicId,
  fillHint,
  type NearMissHint,
} from '@commerce/contracts';
import { formatMoney, formatNumber, formatPercent } from '@commerce/messages/runtime';
import { money, parseDecimal } from '../money.js';
import type { Gap } from './types.js';

// F13 §8.13 near-miss hints (F13.11): the engine's gaps filtered by the gap setting, ordered by
// kind and closeness, capped, with the reward preview and the message at the evaluation locale.

export type HintOptions = {
  currency: string;
  decimals: number;
  locale: string | null;
  /** `discount_settings.near_miss_max_gap_percent`. */
  maxGapPercent: number;
  /** `discount_settings.near_miss_max_hints`. */
  maxHints: number;
};

const KIND_ORDER: Record<NearMissHint['kind'], number> = {
  bundle_incomplete: 0,
  subtotal_threshold: 1,
  quantity_threshold: 2,
  free_shipping_threshold: 3,
};

const ratio = (part: bigint, whole: bigint) =>
  whole === 0n ? 1 : Number((part * 1_000_000n) / whole) / 1_000_000;

/** NearMissHints of the gaps, at most `maxHints`. */
export function presentHints(gaps: readonly Gap[], options: HintOptions): NearMissHint[] {
  const locale = options.locale ?? 'en';
  const decimal = (value: bigint) => money(value, options.decimals);
  const cash = (value: bigint) => ({ amount: decimal(value), currency: options.currency });
  const shown = (value: bigint) => formatMoney(decimal(value), options.currency, { locale });
  const seen = new Set<string>();
  const hints = gaps
    .filter((gap) => {
      // One hint per source: the closest gap a promotion or code reports.
      const key = `${gap.source.type}:${gap.source.id}:${gap.source.voucher_code ?? ''}`;
      if (seen.has(key)) return false;
      seen.add(key);
      // §8.13: the gap limit applies to the *_threshold kinds; a bundle gap is always shown.
      if (gap.kind === 'bundle_incomplete') return true;
      return ratio(gap.missing, gap.threshold) * 100 <= options.maxGapPercent;
    })
    .map((gap) => {
      const amountKind = gap.kind === 'subtotal_threshold';
      const reward = gap.reward;
      const label =
        reward === null || reward.value_type === 'fixed_price'
          ? DISCOUNT_HINT_MESSAGES.reward_generic.source
          : reward.value_type === 'fixed'
            ? fillHint(DISCOUNT_HINT_MESSAGES.reward_fixed.source, {
                amount: shown(parseDecimal(reward.value)),
              })
            : fillHint(DISCOUNT_HINT_MESSAGES.reward_percentage.source, {
                percent: formatPercent(Number(reward.value) / 100, { locale }),
              });
      const missingGroups = gap.missing_groups ?? [];
      const params = {
        missing_amount: amountKind ? shown(gap.missing) : '',
        missing_quantity: amountKind ? '' : formatNumber(Number(gap.missing), { locale }),
        reward: label,
        missing_groups: missingGroups.map((group) => group.label).join(', '),
      };
      const fallback = DISCOUNT_HINT_MESSAGES[gap.kind];
      const message = fillHint(gap.template ?? fallback.source, params);
      const prefix = gap.source.type === 'promotion' ? 'prm' : 'vch';
      const hint: NearMissHint = {
        id: `hint_${createHash('sha256')
          .update(
            `${gap.kind}:${gap.source.id}:${gap.source.rule_id ?? ''}:${gap.source.voucher_code ?? ''}`,
          )
          .digest('hex')
          .slice(0, 8)}`,
        kind: gap.kind,
        source: {
          type: gap.source.type,
          id: encodePublicId(prefix, gap.source.id),
          rule_id: gap.source.rule_id ? encodePublicId('prr', gap.source.rule_id) : null,
          voucher_code: gap.source.voucher_code,
        },
        threshold: amountKind ? cash(gap.threshold) : null,
        current: amountKind ? cash(gap.current) : null,
        missing_amount: amountKind ? cash(gap.missing) : null,
        missing_quantity: amountKind ? null : Number(gap.missing),
        progress: Math.min(1, Math.max(0, ratio(gap.current, gap.threshold))),
        reward_preview:
          reward === null
            ? null
            : {
                value_type: reward.value_type,
                value: reward.value,
                label,
                estimated_discount: reward.estimated === null ? null : cash(reward.estimated),
              },
        // F11 resolves `selector_ref` (`prr_…/bgr_…`) to product suggestions.
        missing_groups: missingGroups.map((group) => ({
          group_id: encodePublicId('bgr', group.group_id),
          label: group.label,
          quantity: group.quantity,
          selector_ref: `${gap.source.rule_id ? encodePublicId('prr', gap.source.rule_id) : ''}/${encodePublicId('bgr', group.group_id)}`,
        })),
        message,
        message_key: gap.template === null ? fallback.key : null,
        terms_url: null,
      };
      return { hint, closeness: ratio(gap.missing, gap.threshold) };
    });
  hints.sort(
    (a, b) =>
      KIND_ORDER[a.hint.kind] - KIND_ORDER[b.hint.kind] ||
      a.closeness - b.closeness ||
      a.hint.id.localeCompare(b.hint.id),
  );
  return hints.slice(0, options.maxHints).map((entry) => entry.hint);
}
