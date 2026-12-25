import { callOperation } from '@commerce/api-client';
import {
  loyaltyEarnRuleCreate,
  loyaltyProgramActivate,
  loyaltyProgramChannelUpsert,
  loyaltyProgramCreate,
  loyaltyProgramUpdate,
  loyaltyRewardCreate,
  loyaltyTierCreate,
  type LoyaltyProgram,
  type LoyaltyTier,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  EmptyPanel,
  Input,
  PageHeader,
  Switch,
  useToast,
} from '../../../shared/ui';
import { loyaltyCostEstimateQuery, loyaltyProgramQuery, loyaltyTiersQuery } from '../api/queries';
import { HistoryDaysField } from '../components/history-days-field';
import {
  AvailabilityFields,
  BasicsFields,
  ChannelEconomicsTable,
  EarningFields,
  Field,
  ProblemList,
  TierSettingsFields,
} from '../components/program-fields';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import {
  availabilityPatch,
  availabilityProblems,
  basicsPatch,
  basicsProblems,
  channelDrafts,
  draftOf,
  earningPatch,
  earningProblems,
  liabilityFromChannels,
  newTierDraft,
  QUICK_RULES,
  returnSpreadWarning,
  suggestedRewards,
  templateDraft,
  templateTiers,
  tierProblems,
  tierSettingsPatch,
  WIZARD_STEPS,
  type ChannelDraft,
  type DraftProblem,
  type ProgramDraft,
  type SetupTemplate,
  type TierDraft,
  type WizardStep,
  historyDaysOf,
} from '../lib/program-draft';

const m = loyaltyMessages;
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/loyalty/setup');
const LOYALTY = '/$orgSlug/$storeSlug/$envSlug/loyalty';

/** F20 §12.1 setup wizard: five steps, each saved as the draft program before the next. */
export function LoyaltySetupPage() {
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: program } = useSuspenseQuery(loyaltyProgramQuery(api, environmentId));

  if (program !== null && program.status !== 'draft') {
    return (
      <>
        <PageHeader title={t(m.wizard.title)} />
        <div className="flex flex-col items-center gap-3 p-6">
          <EmptyPanel title={t(m.wizard.title)} body={t(m.wizard.alreadyLive)} />
          <Button
            onClick={() => {
              void router.navigate({ to: LOYALTY, params, search: {} });
            }}
          >
            {t(m.wizard.toProgram)}
          </Button>
        </div>
      </>
    );
  }
  return <Wizard environmentId={environmentId} program={program} channels={dashboard.channels} />;
}

type Channel = { id: string; name: string; currency: string };

function Wizard({
  environmentId,
  program,
  channels,
}: {
  environmentId: string;
  program: LoyaltyProgram | null;
  channels: readonly Channel[];
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const navigate = route.useNavigate();
  const params = route.useParams();
  const search = route.useSearch();
  // The later steps need the draft program that step 1 creates.
  const step: WizardStep = program === null ? 1 : (search.step ?? 1);
  const template: SetupTemplate = search.template ?? 'scratch';
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const tiers = useQuery({ ...loyaltyTiersQuery(api, environmentId), enabled: program !== null });
  const existingTiers: LoyaltyTier[] = program === null ? [] : (tiers.data ?? []);

  const [draft, setDraft] = useState<ProgramDraft>(() =>
    program === null
      ? templateDraft(template, channels[0]?.currency ?? '', {
          plural: t(m.templates.pointsPlural),
          singular: t(m.templates.pointsSingular),
        })
      : draftOf(program),
  );
  const [rows, setRows] = useState<ChannelDraft[]>(() =>
    channelDrafts(channels, program?.channels ?? [], draft.liability_point_value_amount),
  );
  const [tierRows, setTierRows] = useState<TierDraft[]>(() =>
    templateTiers(template, {
      base: t(m.templates.tierBase),
      silver: t(m.templates.tierSilver),
      gold: t(m.templates.tierGold),
      vip: t(m.templates.tierVip),
    }),
  );
  const [tiersChoice, setTiersChoice] = useState<boolean | null>(null);
  const useTiers = tiersChoice ?? (tierRows.length > 0 || existingTiers.length > 0);
  // §12.1 step 4: the base tier is fixed at 0.
  const tiersToSave =
    existingTiers.length === 0
      ? tierRows.map((row, index) => (index === 0 ? { ...row, threshold: '0' } : row))
      : tierRows;
  const [rewards, setRewards] = useState<string[]>(['off_10', 'off_20']);
  const [rules, setRules] = useState<string[]>(['signup']);
  const [created, setCreated] = useState<string[]>([]);
  const [backfill, setBackfill] = useState(true);
  const [historyDays, setHistoryDays] = useState('');
  const [problems, setProblems] = useState<DraftProblem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const set = (patch: Partial<ProgramDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
  };
  const goTo = (next: WizardStep) => {
    setProblems([]);
    setFailure(null);
    void navigate({ search: (prev) => ({ ...prev, step: next }) });
  };
  const exit = () => {
    void router.navigate({ to: LOYALTY, params, search: {} });
  };

  /** Runs a step's checks and saves; true when the step may be left. */
  const save = async (): Promise<boolean> => {
    const found =
      step === 1
        ? basicsProblems(draft)
        : step === 2
          ? earningProblems(draft, rows)
          : step === 3
            ? availabilityProblems(draft)
            : step === 4 && useTiers
              ? tierProblems(draft, tiersToSave, existingTiers)
              : [];
    setProblems(found);
    setFailure(null);
    if (found.length > 0) return false;
    setBusy(true);
    try {
      if (program === null) {
        await callOperation(client, loyaltyProgramCreate, {
          ...basicsPatch(draft),
          ...earningPatch(draft),
          ...availabilityPatch(draft),
          name: draft.name.trim(),
          liability_currency: draft.liability_currency,
          liability_point_value_amount: draft.liability_point_value_amount,
        });
      } else if (step === 1) {
        await callOperation(client, loyaltyProgramUpdate, basicsPatch(draft));
      } else if (step === 2) {
        await callOperation(client, loyaltyProgramUpdate, {
          ...earningPatch(draft),
          ...liabilityFromChannels(draft, rows),
        });
        for (const row of rows.filter((entry) => entry.enabled || entry.saved)) {
          await callOperation(client, loyaltyProgramChannelUpsert, {
            channel_id: row.channel_id,
            earn_points_per_unit: row.earn.trim(),
            point_value_amount: row.value.trim(),
            min_redeem_points: Number(row.min_redeem),
            redeem_step_points: Number(row.step),
            max_redeem_percent_of_order: row.max_percent.trim(),
            is_enabled: row.enabled,
            is_redemption_enabled: row.redemption,
          });
        }
        setRows((current) => current.map((row) => (row.enabled ? { ...row, saved: true } : row)));
      } else if (step === 3) {
        await callOperation(client, loyaltyProgramUpdate, availabilityPatch(draft));
      } else if (step === 4 && useTiers) {
        await callOperation(client, loyaltyProgramUpdate, tierSettingsPatch(draft));
        for (const row of tiersToSave) {
          await callOperation(client, loyaltyTierCreate, {
            name: row.name.trim(),
            threshold_value: row.threshold.trim(),
            earn_multiplier: row.multiplier.trim(),
            ...(row.free_shipping ? { benefits: { free_shipping: { enabled: true } } } : {}),
          });
          setTierRows((current) => current.filter((entry) => entry.key !== row.key));
        }
      }
      await queryClient.invalidateQueries();
      show({ message: t(m.wizard.saved) });
      return true;
    } catch (error) {
      await queryClient.invalidateQueries();
      setFailure(problemOf(error).message ?? t(m.failed));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const enabledRows = rows.filter((row) => row.enabled);
  const currencies = [...new Set(enabledRows.map((row) => row.currency))];
  const pointValue =
    enabledRows.find((row) => row.currency === draft.liability_currency)?.value ??
    draft.liability_point_value_amount;
  const suggestions = suggestedRewards(pointValue);

  const activate = async () => {
    setBlocked([]);
    setFailure(null);
    setBusy(true);
    let made = created;
    try {
      for (const suggestion of suggestions) {
        if (!rewards.includes(suggestion.key) || made.includes(suggestion.key)) continue;
        await callOperation(client, loyaltyRewardCreate, {
          reward_type: 'fixed_amount_off',
          name: t(m.wizard.rewardName, {
            amount: format.money(suggestion.amount, draft.liability_currency),
          }),
          points_cost: suggestion.points,
          value_by_currency: Object.fromEntries(
            currencies.map((currency) => [
              currency,
              currency === draft.liability_currency
                ? suggestion.amount
                : (
                    suggestion.points *
                    Number(enabledRows.find((row) => row.currency === currency)?.value ?? 0)
                  ).toFixed(2),
            ]),
          ),
        });
        made = [...made, suggestion.key];
        setCreated(made);
      }
      for (const rule of QUICK_RULES) {
        if (!rules.includes(rule.key) || made.includes(rule.key)) continue;
        await callOperation(client, loyaltyEarnRuleCreate, {
          rule_type: rule.rule_type,
          name: t(m.rules.type[rule.rule_type]),
          award_mode: 'fixed',
          points_fixed: rule.points,
        });
        made = [...made, rule.key];
        setCreated(made);
      }
      const enrollsAll = backfill && draft.enrollment_mode === 'automatic';
      const result = await callOperation(client, loyaltyProgramActivate, {
        backfill_existing_customers: enrollsAll,
        backfill_historical_orders_days: enrollsAll ? historyDaysOf(historyDays) : 0,
      });
      await queryClient.invalidateQueries();
      show({ message: t(m.action.activated, { count: result.enrolled_count }) });
      exit();
    } catch (error) {
      const problem = problemOf(error);
      const listed = problem.details['problems'];
      if (Array.isArray(listed)) setBlocked(listed.map(String));
      else setFailure(problem.message ?? t(m.failed));
      await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  };

  const blockedLabel = (code: string) =>
    code === 'no_enabled_channel' || code === 'liability_value_missing'
      ? t(m.action.problem[code])
      : code;
  const toggle = (list: string[], key: string, on: boolean) =>
    on ? [...list.filter((entry) => entry !== key), key] : list.filter((entry) => entry !== key);

  return (
    <>
      <PageHeader title={t(m.wizard.title)} />
      <div
        className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-6"
        data-testid="loyalty-wizard"
      >
        <nav aria-label={t(m.wizard.progress, { step, total: WIZARD_STEPS.length })}>
          <p className="text-muted-fg mb-2 text-xs">
            {t(m.wizard.progress, { step, total: WIZARD_STEPS.length })}
          </p>
          <div className="bg-subtle h-1 w-full rounded-full">
            <div
              className="bg-inverse-bg h-1 rounded-full"
              style={{ width: `${String((step / WIZARD_STEPS.length) * 100)}%` }}
            />
          </div>
          <ol className="mt-2 grid grid-cols-5 gap-2 text-xs">
            {WIZARD_STEPS.map((entry) => (
              <li
                key={entry}
                aria-current={entry === step ? 'step' : undefined}
                className={entry === step ? 'font-semibold' : 'text-muted-fg'}
              >
                {t(m.wizard.step[entry])}
              </li>
            ))}
          </ol>
        </nav>
        <h2 className="text-base font-semibold">{t(m.wizard.step[step])}</h2>

        {step === 1 ? <BasicsFields draft={draft} set={set} /> : null}
        {step === 2 ? (
          <div className="flex flex-col gap-4">
            <p className="text-muted-fg text-xs">{t(m.wizard.channelsHint)}</p>
            <ChannelEconomicsTable
              rows={rows}
              setRow={(channelId, patch) => {
                setRows((current) =>
                  current.map((row) => (row.channel_id === channelId ? { ...row, ...patch } : row)),
                );
              }}
            />
            {returnSpreadWarning(rows) ? (
              <p role="status" className="text-warn-fg text-sm">
                {t(m.wizard.spreadWarning)}
              </p>
            ) : null}
            <EarningFields draft={draft} set={set} />
          </div>
        ) : null}
        {step === 3 ? <AvailabilityFields draft={draft} set={set} /> : null}
        {step === 4 ? (
          <TiersStep
            draft={draft}
            set={set}
            useTiers={useTiers}
            setUseTiers={setTiersChoice}
            rows={tierRows}
            setRows={setTierRows}
            existing={existingTiers}
          />
        ) : null}
        {step === 5 ? (
          <div className="flex flex-col gap-5">
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{t(m.wizard.rewardsHeading)}</h3>
              {suggestions.map((suggestion) => (
                <label key={suggestion.key} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    disabled={created.includes(suggestion.key)}
                    checked={rewards.includes(suggestion.key)}
                    onCheckedChange={(on) => {
                      setRewards((current) => toggle(current, suggestion.key, on));
                    }}
                  />
                  {t(m.wizard.rewardSuggestion, {
                    points: format.number(suggestion.points),
                    pointsName: draft.points_name,
                    amount: format.money(suggestion.amount, draft.liability_currency),
                  })}
                </label>
              ))}
            </section>
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{t(m.wizard.rulesHeading)}</h3>
              {QUICK_RULES.map((rule) => (
                <label key={rule.key} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    disabled={created.includes(rule.key)}
                    checked={rules.includes(rule.key)}
                    onCheckedChange={(on) => {
                      setRules((current) => toggle(current, rule.key, on));
                    }}
                  />
                  {t(m.wizard.ruleSuggestion, {
                    rule: t(m.rules.type[rule.rule_type]),
                    points: format.number(rule.points),
                    pointsName: draft.points_name,
                  })}
                </label>
              ))}
            </section>
            <section className="flex flex-col gap-2">
              <h3 className="text-sm font-semibold">{t(m.wizard.launchHeading)}</h3>
              <dl
                className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1 text-sm"
                data-testid="loyalty-launch-summary"
              >
                <dt className="text-muted-fg">{t(m.wizard.summary.name)}</dt>
                <dd>{draft.name}</dd>
                <dt className="text-muted-fg">{t(m.wizard.summary.enrollment)}</dt>
                <dd>
                  {t(
                    draft.enrollment_mode === 'automatic'
                      ? m.setup.enrollmentAutomatic
                      : m.setup.enrollmentOptIn,
                  )}
                </dd>
                <dt className="text-muted-fg">{t(m.wizard.summary.channels)}</dt>
                <dd>{format.list(enabledRows.map((row) => row.name))}</dd>
                <dt className="text-muted-fg">{t(m.wizard.summary.expiry)}</dt>
                <dd>
                  {draft.expiry_policy === 'none'
                    ? t(m.wizard.summary.expiryNone)
                    : draft.expiry_policy === 'fixed_lot'
                      ? t(m.wizard.summary.expiryFixed, { months: draft.expiry_months })
                      : t(m.wizard.summary.expiryInactivity, { months: draft.inactivity_months })}
                </dd>
                <dt className="text-muted-fg">{t(m.wizard.summary.tiers)}</dt>
                <dd>
                  {existingTiers.length === 0
                    ? t(m.wizard.summary.noTiers)
                    : format.list(existingTiers.map((tier) => tier.name))}
                </dd>
                <CostEstimate />
              </dl>
              {draft.enrollment_mode === 'automatic' ? (
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox checked={backfill} onCheckedChange={setBackfill} />
                  {t(m.action.backfill)}
                </label>
              ) : null}
              {draft.enrollment_mode === 'automatic' && backfill ? (
                <HistoryDaysField value={historyDays} onChange={setHistoryDays} />
              ) : null}
              <p className="text-muted-fg text-xs">{t(m.wizard.activateDraft)}</p>
              {blocked.length === 0 ? null : (
                <div role="alert" className="text-bad-fg text-sm">
                  <p>{t(m.action.blocked)}</p>
                  <ul className="list-disc pl-5">
                    {blocked.map((code) => (
                      <li key={code}>{blockedLabel(code)}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </div>
        ) : null}

        <ProblemList problems={problems} />
        {failure === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {failure}
          </p>
        )}
        <div className="border-border flex items-center justify-between gap-3 border-t pt-4">
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={exit}>
              {t(m.wizard.exit)}
            </Button>
            <span className="text-muted-fg text-xs">{t(m.wizard.exitHint)}</span>
          </div>
          <div className="flex items-center gap-2">
            {step > 1 ? (
              <Button
                disabled={busy}
                onClick={() => {
                  goTo((step - 1) as WizardStep);
                }}
              >
                {t(m.wizard.back)}
              </Button>
            ) : null}
            {step < 5 ? (
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  void save().then((done) => {
                    if (done) goTo((step + 1) as WizardStep);
                  });
                }}
              >
                {t(m.wizard.next)}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={busy || program === null}
                onClick={() => {
                  void activate();
                }}
              >
                {t(m.action.activate)}
              </Button>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

/** §12.1 the estimated monthly cost of the points, from the orders of the last 90 days. */
function CostEstimate() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { environmentId } = route.useRouteContext();
  const estimate = useQuery(loyaltyCostEstimateQuery(router.options.context.api, environmentId));
  if (estimate.data === undefined) return null;
  const { orders_evaluated: count, est_monthly_cost_current: cost } = estimate.data;
  return (
    <>
      <dt className="text-muted-fg">{t(m.wizard.estimate)}</dt>
      <dd>
        {count === 0
          ? t(m.wizard.estimateNone)
          : t(m.wizard.estimateOrders, {
              amount: format.money(cost.amount, cost.currency),
              count,
            })}
      </dd>
    </>
  );
}

function TiersStep({
  draft,
  set,
  useTiers,
  setUseTiers,
  rows,
  setRows,
  existing,
}: {
  draft: ProgramDraft;
  set: (patch: Partial<ProgramDraft>) => void;
  useTiers: boolean;
  setUseTiers: (on: boolean) => void;
  rows: TierDraft[];
  setRows: (update: (current: TierDraft[]) => TierDraft[]) => void;
  existing: readonly LoyaltyTier[];
}) {
  const t = useT();
  const format = useFormat();
  const setRow = (key: string, patch: Partial<TierDraft>) => {
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };
  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center gap-2 text-sm">
        <Switch checked={useTiers} onCheckedChange={setUseTiers} />
        {t(m.wizard.useTiers)}
      </label>
      {!useTiers ? (
        <p className="text-muted-fg text-sm">{t(m.wizard.tiersOff)}</p>
      ) : (
        <>
          <TierSettingsFields draft={draft} set={set} />
          {existing.length === 0 ? null : (
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t(m.wizard.existingTiers)}</h3>
              <ul className="text-sm">
                {existing.map((tier) => (
                  <li key={tier.id}>
                    {t(m.wizard.existingTier, {
                      name: tier.name,
                      threshold: format.number(tier.threshold_value),
                      multiplier: tier.earn_multiplier,
                    })}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <p className="text-muted-fg text-xs">{t(m.tiers.baseHint)}</p>
          <div className="flex flex-col gap-2" data-testid="loyalty-wizard-tiers">
            {rows.map((row, index) => {
              const isBase = existing.length === 0 && index === 0;
              return (
                <div
                  key={row.key}
                  className="grid grid-cols-[2fr_1fr_1fr_auto_auto] items-end gap-2"
                >
                  <Field label={t(m.fields.tierName)}>
                    <Input
                      value={row.name}
                      onChange={(event) => {
                        setRow(row.key, { name: event.target.value });
                      }}
                    />
                  </Field>
                  <Field label={t(m.fields.threshold)}>
                    <Input
                      inputMode="decimal"
                      disabled={isBase}
                      value={isBase ? '0' : row.threshold}
                      onChange={(event) => {
                        setRow(row.key, { threshold: event.target.value });
                      }}
                    />
                  </Field>
                  <Field label={t(m.fields.multiplier)}>
                    <Input
                      inputMode="decimal"
                      value={row.multiplier}
                      onChange={(event) => {
                        setRow(row.key, { multiplier: event.target.value });
                      }}
                    />
                  </Field>
                  <label className="flex h-8 items-center gap-2 text-sm">
                    <Checkbox
                      checked={row.free_shipping}
                      onCheckedChange={(free_shipping) => {
                        setRow(row.key, { free_shipping });
                      }}
                    />
                    {t(m.fields.freeShipping)}
                  </label>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setRows((current) => current.filter((entry) => entry.key !== row.key));
                    }}
                  >
                    {t(m.wizard.removeTier)}
                  </Button>
                </div>
              );
            })}
            <div>
              <Button
                onClick={() => {
                  setRows((current) => [
                    ...current,
                    newTierDraft('', existing.length === 0 && current.length === 0 ? '0' : ''),
                  ]);
                }}
              >
                {t(m.wizard.addTier)}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
