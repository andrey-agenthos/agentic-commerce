import { callOperation } from '@commerce/api-client';
import {
  LOYALTY_EARN_RULE_TYPE_VALUES,
  loyaltyEarnRuleDelete,
  loyaltyEarnRuleUpdate,
  type LoyaltyEarnRule,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { Fragment, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Switch, useToast } from '../../../shared/ui';
import { loyaltyEarnRulesQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { SELECTOR_KEYS } from '../lib/rule-draft';
import { RuleSheet } from './rule-sheet';

const m = loyaltyMessages;

/** F20 §12.5 earn rules: the list by type with its conditions, the active switch, editor and delete. */
export function RulesTab({
  environmentId,
  program,
  canWrite,
  canSeeOrders,
  channels,
  timeZone,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
  canSeeOrders: boolean;
  channels: readonly { id: string; name: string }[];
  timeZone: string;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const rules = useQuery(loyaltyEarnRulesQuery(api, environmentId));
  const [editing, setEditing] = useState<LoyaltyEarnRule | 'new' | null>(null);
  const [deleting, setDeleting] = useState<LoyaltyEarnRule | null>(null);

  const change = async (run: () => Promise<unknown>) => {
    try {
      await run();
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  const award = (rule: LoyaltyEarnRule) => {
    if (rule.is_system) return t(m.rules.system);
    if (rule.award_mode === 'multiplier')
      return t(m.rules.multiplier, { value: rule.multiplier ?? '' });
    if (rule.award_mode === 'fixed')
      return t(m.rules.fixed, { points: format.number(rule.points_fixed ?? 0) });
    return t(m.rules.perUnit, { rate: rule.points_per_unit_override ?? '' });
  };
  const window = (rule: LoyaltyEarnRule) => {
    if (rule.starts_at && rule.ends_at) {
      return t(m.rules.between, {
        from: format.dateTime(rule.starts_at),
        to: format.dateTime(rule.ends_at),
      });
    }
    if (rule.starts_at) return t(m.rules.from, { date: format.dateTime(rule.starts_at) });
    if (rule.ends_at) return t(m.rules.until, { date: format.dateTime(rule.ends_at) });
    return t(m.rules.always);
  };

  /** The conditions of a rule as short chips (§12.5). */
  const chips = (rule: LoyaltyEarnRule): string[] => {
    const { conditions } = rule;
    const minimum = conditions.min_order_amount?.[program.liability_currency];
    const number = conditions.order_number_in_lifetime;
    const count = (side: 'include' | 'exclude') =>
      SELECTOR_KEYS.reduce(
        (sum, key) => sum + (conditions.products?.[side]?.[key]?.length ?? 0),
        conditions.products?.[side]?.variant_ids?.length ?? 0,
      );
    return [
      conditions.channel_ids?.length
        ? t(m.rules.chip.channels, { count: conditions.channel_ids.length })
        : null,
      conditions.tier_ids?.length
        ? t(m.rules.chip.tiers, { count: conditions.tier_ids.length })
        : null,
      minimum
        ? t(m.rules.chip.minOrder, { amount: format.money(minimum, program.liability_currency) })
        : null,
      number ? t(m.rules.chip.orderNumber[number.op], { value: number.value }) : null,
      count('include') > 0 ? t(m.rules.chip.include, { count: count('include') }) : null,
      count('exclude') > 0 ? t(m.rules.chip.exclude, { count: count('exclude') }) : null,
      rule.cap_period
        ? t(m.rules.chip.cap, { period: t(m.rules.period[rule.cap_period]).toLowerCase() })
        : null,
    ].filter((chip) => chip !== null);
  };

  const items = rules.data ?? [];
  const groups = LOYALTY_EARN_RULE_TYPE_VALUES.map((type) => ({
    type,
    rules: items.filter((rule) => rule.rule_type === type),
  })).filter((group) => group.rules.length > 0);
  return (
    <div className="flex flex-col gap-3" data-testid="loyalty-rules">
      {canWrite && program.status !== 'archived' ? (
        <div>
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            {t(m.rules.add)}
          </Button>
        </div>
      ) : null}
      {items.length <= 1 ? <p className="text-muted-fg text-sm">{t(m.rules.empty)}</p> : null}
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.rules.column.name)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.award)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.window)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.awarded)}</th>
            <th className="py-1 font-normal">{t(m.rules.column.active)}</th>
            <th className="py-1 font-normal" />
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => (
            <Fragment key={group.type}>
              <tr className="border-border border-t">
                <th colSpan={6} scope="colgroup" className="pt-3 pb-1 text-left font-semibold">
                  {t(m.rules.type[group.type])}
                </th>
              </tr>
              {group.rules.map((rule) => (
                <tr key={rule.id} className="border-border border-t">
                  <td className="py-1.5">
                    {rule.is_system ? t(m.rules.systemName) : rule.name}
                    {chips(rule).length === 0 ? null : (
                      <ul className="mt-0.5 flex flex-wrap gap-1">
                        {chips(rule).map((chip) => (
                          <li key={chip} className="bg-subtle rounded-sm px-1.5 text-xs">
                            {chip}
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="py-1.5">{award(rule)}</td>
                  <td className="py-1.5">{window(rule)}</td>
                  <td className="num py-1.5">
                    {rule.budget_points_total === null
                      ? t(m.rules.awarded, {
                          points: format.number(rule.awarded_points_total),
                          count: format.number(rule.awarded_count),
                        })
                      : t(m.rules.budget, {
                          points: format.number(rule.awarded_points_total),
                          budget: format.number(rule.budget_points_total),
                        })}
                  </td>
                  <td className="py-1.5">
                    <Switch
                      aria-label={t(m.rules.column.active)}
                      checked={rule.is_active}
                      disabled={!canWrite || rule.is_system}
                      onCheckedChange={(checked) => {
                        void change(() =>
                          callOperation(client, loyaltyEarnRuleUpdate, {
                            id: rule.id,
                            is_active: checked,
                          }),
                        );
                      }}
                    />
                  </td>
                  <td className="flex justify-end gap-1 py-1.5">
                    {canWrite ? (
                      <Button
                        onClick={() => {
                          setEditing(rule);
                        }}
                      >
                        {t(m.rules.edit)}
                      </Button>
                    ) : null}
                    {canWrite && !rule.is_system ? (
                      <Button
                        onClick={() => {
                          setDeleting(rule);
                        }}
                      >
                        {t(m.rules.delete)}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </Fragment>
          ))}
        </tbody>
      </table>
      {editing === null ? null : (
        <RuleSheet
          environmentId={environmentId}
          program={program}
          canSeeOrders={canSeeOrders}
          channels={channels}
          timeZone={timeZone}
          rule={editing === 'new' ? null : editing}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.rules.deleteTitle)}
        body={t(m.rules.deleteBody)}
        confirmLabel={t(m.rules.delete)}
        destructive
        onConfirm={() => {
          const id = deleting?.id;
          setDeleting(null);
          if (id) void change(() => callOperation(client, loyaltyEarnRuleDelete, { id }));
        }}
      />
    </div>
  );
}
