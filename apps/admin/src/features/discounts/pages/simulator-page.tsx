import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  DISCOUNT_ERRORS,
  customerGroupList,
  customerList,
  discountSimulate,
  variantList,
  type DiscountSimulation,
} from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker } from '../../../shared/inputs';
import {
  Button,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  useToast,
} from '../../../shared/ui';
import { promotionQuery } from '../api/queries';
import {
  emptyForm,
  formProblems,
  normalizeCode,
  toSimulateInput,
  type SimForm,
} from '../lib/simulator';
import { simulatorMessages as m } from '../lib/simulator-messages';

const REMOVE_GLYPH = '×';
const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/promotions/simulator');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Trace = NonNullable<DiscountSimulation['trace']>[number];

const reasonMessage = (code: string): MessageDescriptor | undefined =>
  (m.reasons as Record<string, MessageDescriptor | undefined>)[code];
const codeMessage = (code: string | null): MessageDescriptor | undefined =>
  code
    ? (DISCOUNT_ERRORS as Record<string, { message: MessageDescriptor } | undefined>)[code]?.message
    : undefined;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-border flex flex-col gap-3 rounded-lg border p-4 text-sm">
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * F13 §12.6 the test-cart simulator (slice F13.18): a hypothetical cart (channel, customer or
 * hypothetical groups, products with optional prices, shipping, codes, evaluation time) run
 * through `discount.simulate`, with the result and a Why not? tab over the trace.
 */
export function SimulatorPage() {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const router = useRouter();
  const search = route.useSearch();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canReadCustomers = can(dashboard.permissions, 'customers:read');
  const { data: promotion } = useQuery({
    ...promotionQuery(api, environmentId, search.promotion ?? ''),
    enabled: search.promotion !== undefined,
  });
  const [form, setForm] = useState<SimForm>(() => ({
    ...emptyForm(dashboard.channels[0]?.id ?? ''),
    codes: search.code ? [normalizeCode(search.code)] : [],
    // A promotion's Test button: its draft or scheduled state counts as live.
    includeDrafts: search.promotion !== undefined,
  }));
  const [only, setOnly] = useState(search.promotion !== undefined);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [result, setResult] = useState<DiscountSimulation | null>(null);
  const [tab, setTab] = useState<'result' | 'why'>('result');
  const timeZone = dashboard.store_settings.timezone;
  const focus = only && promotion ? { id: promotion.id, name: promotion.name } : null;
  const problems = formProblems(form);
  const invalid = (field: string) => problems.includes(field);
  const money = (amount: string) => format.money(amount, result?.currency ?? '');
  const lineName = (lineId: string) => form.lines[Number(lineId.slice(1)) - 1]?.name ?? lineId;
  const update = (patch: Partial<SimForm>) => {
    setForm((previous) => ({ ...previous, ...patch }));
  };

  const run = async () => {
    setBusy(true);
    setProblem(null);
    try {
      setResult(
        await callOperation(client, discountSimulate, toSimulateInput({ ...form, only: focus })),
      );
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  const addCode = () => {
    const next = normalizeCode(code);
    if (next === '' || form.codes.includes(next) || form.codes.length >= 5) return;
    update({ codes: [...form.codes, next] });
    setCode('');
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <Button
            disabled={problems.length > 0}
            onClick={() => {
              void navigator.clipboard
                .writeText(JSON.stringify(toSimulateInput({ ...form, only: focus }), null, 2))
                .then(() => {
                  toast.show({ message: t(m.copied) });
                });
            }}
          >
            {t(m.copy)}
          </Button>
        }
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[24rem_1fr]">
        <div className="flex flex-col gap-4">
          {focus ? (
            <div className="bg-subtle flex items-center justify-between gap-2 rounded-md px-3 py-2 text-sm">
              <span>{t(m.only, { name: focus.name })}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setOnly(false);
                }}
              >
                {t(m.onlyClear)}
              </Button>
            </div>
          ) : null}
          <Section title={t(m.cart)}>
            <Select
              aria-label={t(m.channel)}
              value={form.channel}
              onValueChange={(channel) => {
                update({ channel });
              }}
              options={dashboard.channels.map((channel) => ({
                value: channel.id,
                label: `${channel.name} · ${channel.currency}`,
              }))}
            />
            <div className="flex flex-col gap-2">
              <h3 className="font-medium">{t(m.lines)}</h3>
              <EntityPicker
                label={t(m.addProduct)}
                value={[]}
                queryKey={['simulator-variant-picker']}
                search={async (query) => {
                  const page = await callOperation(client, variantList, {
                    first: 20,
                    search: query,
                  });
                  return page.items.map((item) => ({
                    id: item.id,
                    label: item.display_name,
                    secondary: item.sku ?? undefined,
                  }));
                }}
                onChange={(picked) => {
                  const variant = picked[0];
                  if (!variant || form.lines.length >= 500) return;
                  update({
                    lines: [
                      ...form.lines,
                      { variant_id: variant.id, name: variant.label, quantity: '1', price: '' },
                    ],
                  });
                }}
              />
              {form.lines.length === 0 ? (
                <p className="text-muted-fg text-xs">{t(m.noLines)}</p>
              ) : null}
              <ul className="flex flex-col gap-2">
                {form.lines.map((line, index) => {
                  const patchLine = (patch: Partial<typeof line>) => {
                    update({
                      lines: form.lines.map((item, position) =>
                        position === index ? { ...item, ...patch } : item,
                      ),
                    });
                  };
                  return (
                    <li key={`${line.variant_id}-${String(index)}`} className="flex flex-col gap-1">
                      <span className="font-medium">{line.name}</span>
                      <div className="flex items-center gap-2">
                        <Input
                          className="w-20"
                          inputMode="numeric"
                          aria-label={t(m.quantity, { name: line.name })}
                          aria-invalid={invalid(`lines.${String(index)}.quantity`) || undefined}
                          value={line.quantity}
                          onChange={(event) => {
                            patchLine({ quantity: event.target.value });
                          }}
                        />
                        <Input
                          className="w-32"
                          inputMode="decimal"
                          placeholder={t(m.pricePlaceholder)}
                          aria-label={t(m.priceOverride, { name: line.name })}
                          aria-invalid={invalid(`lines.${String(index)}.price`) || undefined}
                          value={line.price}
                          onChange={(event) => {
                            patchLine({ price: event.target.value });
                          }}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={t(m.removeLine, { name: line.name })}
                          onClick={() => {
                            update({
                              lines: form.lines.filter((_, position) => position !== index),
                            });
                          }}
                        >
                          {REMOVE_GLYPH}
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Section>
          <Section title={t(m.customer)}>
            {canReadCustomers ? (
              <EntityPicker
                label={t(m.findCustomer)}
                value={form.customer ? [form.customer] : []}
                queryKey={['simulator-customer-picker']}
                search={async (query) => {
                  const page = await callOperation(client, customerList, {
                    first: 20,
                    search: query,
                  });
                  return page.items.map((item) => ({
                    id: item.id,
                    label:
                      [item.first_name, item.last_name].filter(Boolean).join(' ') || item.email,
                    secondary: item.email,
                  }));
                }}
                onChange={(picked) => {
                  const chosen = picked[0];
                  update({ customer: chosen ? { id: chosen.id, label: chosen.label } : null });
                }}
              />
            ) : null}
            {form.customer === null ? (
              <label className="flex flex-col gap-1">
                <span>{t(m.guestEmail)}</span>
                <Input
                  type="email"
                  aria-invalid={invalid('email') || undefined}
                  value={form.email}
                  onChange={(event) => {
                    update({ email: event.target.value });
                  }}
                />
              </label>
            ) : null}
            <EntityPicker
              multiple
              label={t(m.groups)}
              value={form.groups}
              queryKey={['simulator-group-picker']}
              search={async (query) => {
                const page = await callOperation(client, customerGroupList, {
                  first: 20,
                  search: query,
                });
                return page.items.map((item) => ({ id: item.id, label: item.name }));
              }}
              onChange={(groups) => {
                update({ groups: groups.map((group) => ({ id: group.id, label: group.label })) });
              }}
            />
          </Section>
          <Section title={t(m.shipping)}>
            <label className="flex flex-col gap-1">
              <span>{t(m.country)}</span>
              <Input
                className="w-20"
                maxLength={2}
                aria-invalid={invalid('country') || undefined}
                value={form.country}
                onChange={(event) => {
                  update({ country: event.target.value });
                }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span>{t(m.shippingPrice)}</span>
              <Input
                className="w-32"
                inputMode="decimal"
                aria-invalid={invalid('shipping') || undefined}
                value={form.shippingPrice}
                onChange={(event) => {
                  update({ shippingPrice: event.target.value });
                }}
              />
            </label>
            <p className="text-muted-fg text-xs">{t(m.shippingHint)}</p>
          </Section>
          <Section title={t(m.codes)}>
            <div className="flex gap-2">
              <Input
                aria-label={t(m.code)}
                value={code}
                maxLength={100}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') addCode();
                }}
              />
              <Button disabled={code.trim() === '' || form.codes.length >= 5} onClick={addCode}>
                {t(m.addCode)}
              </Button>
            </div>
            <ul className="flex flex-wrap gap-1">
              {form.codes.map((entry) => (
                <li
                  key={entry}
                  className="bg-subtle border-border flex items-center gap-1 rounded-md border px-2 py-0.5 font-mono text-xs"
                >
                  {entry}
                  <button
                    type="button"
                    aria-label={t(m.removeCode, { code: entry })}
                    className="text-muted-fg hover:text-fg"
                    onClick={() => {
                      update({ codes: form.codes.filter((item) => item !== entry) });
                    }}
                  >
                    {REMOVE_GLYPH}
                  </button>
                </li>
              ))}
            </ul>
          </Section>
          <Section title={t(m.at)}>
            <DateTimeInput
              mode="datetime"
              label={t(m.at)}
              value={form.at}
              timeZone={timeZone}
              onChange={(at) => {
                update({ at });
              }}
            />
            <label className="flex items-center justify-between gap-3">
              <span>{t(m.includeDrafts)}</span>
              <Switch
                checked={form.includeDrafts}
                onCheckedChange={(includeDrafts) => {
                  update({ includeDrafts });
                }}
              />
            </label>
            <label className="flex items-center justify-between gap-3">
              <span>{t(m.ignoreLimits)}</span>
              <Switch
                checked={form.ignoreLimits}
                onCheckedChange={(ignoreLimits) => {
                  update({ ignoreLimits });
                }}
              />
            </label>
          </Section>
          <Button
            variant="primary"
            disabled={busy || problems.length > 0}
            onClick={() => {
              void run();
            }}
          >
            {t(m.run)}
          </Button>
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          {result === null ? (
            <p className="text-muted-fg text-sm">{t(m.empty)}</p>
          ) : (
            <>
              <Tabs
                value={tab}
                onValueChange={(next) => {
                  setTab(next === 'why' ? 'why' : 'result');
                }}
              >
                <TabsList>
                  <TabsTrigger value="result">{t(m.tabs.result)}</TabsTrigger>
                  <TabsTrigger value="why">{t(m.tabs.whyNot)}</TabsTrigger>
                </TabsList>
              </Tabs>
              {tab === 'result' ? (
                <ResultView result={result} money={money} lineName={lineName} />
              ) : (
                <WhyNotView result={result} money={money} />
              )}
            </>
          )}
        </div>
      </div>
    </>
  );
}

function ResultView({
  result,
  money,
  lineName,
}: {
  result: DiscountSimulation;
  money: (amount: string) => string;
  lineName: (lineId: string) => string;
}) {
  const t = useT();
  const totals = [
    ['subtotal', result.totals.subtotal],
    ['discounts', result.totals.discounts],
    ['shipping', result.totals.shipping],
    ['total', result.totals.discounted_total],
  ] as const;
  return (
    <>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {totals.map(([key, amount]) => (
          <div key={key} className="border-border rounded-lg border p-3">
            <dt className="text-muted-fg text-xs">{t(m.totals[key])}</dt>
            <dd className="num text-lg font-semibold">{money(amount)}</dd>
          </div>
        ))}
      </dl>
      <div className="border-border overflow-x-auto rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg border-border border-b text-left text-xs">
              <th className="p-2 font-normal">{t(m.table.product)}</th>
              <th className="p-2 text-right font-normal">{t(m.table.base)}</th>
              <th className="p-2 text-right font-normal">{t(m.table.catalogue)}</th>
              <th className="p-2 text-right font-normal">{t(m.table.lineOffers)}</th>
              <th className="p-2 text-right font-normal">{t(m.table.order)}</th>
              <th className="p-2 text-right font-normal">{t(m.table.total)}</th>
            </tr>
          </thead>
          <tbody className="num">
            {result.lines.map((line) => (
              <tr key={line.line_id} className="border-border border-b last:border-b-0">
                <td className="p-2 font-sans">{lineName(line.line_id)}</td>
                <td className="p-2 text-right">{money(line.base_unit_price)}</td>
                <td className="p-2 text-right">{money(line.catalogue_unit_price)}</td>
                <td className="p-2 text-right">{money(line.line_offer_amount)}</td>
                <td className="p-2 text-right">{money(line.order_discount_amount)}</td>
                <td className="p-2 text-right">{money(line.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Section title={t(m.applied)}>
        {result.applied_discounts.length === 0 && !result.shipping_discount ? (
          <p className="text-muted-fg">{t(m.noneApplied)}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {[
              ...result.applied_discounts,
              ...(result.shipping_discount ? [result.shipping_discount] : []),
            ].map((discount) => (
              <li key={discount.id} className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-2">
                  <StatusBadge tone="info">{t(m.classes[discount.discount_class])}</StatusBadge>
                  <span>{discount.voucher_code ?? discount.name}</span>
                </span>
                <span className="num">{money(`-${discount.amount}`)}</span>
              </li>
            ))}
          </ul>
        )}
        {result.gift_lines.length > 0 ? (
          <>
            <h3 className="font-medium">{t(m.gifts)}</h3>
            <ul>
              {result.gift_lines.map((gift) => (
                <li key={`${gift.discount_id}-${gift.variant_id}`}>
                  {t(m.giftLine, { quantity: gift.quantity, name: gift.variant_id })}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </Section>
      {result.voucher_code_states.length > 0 ? (
        <Section title={t(m.codeStates)}>
          <ul className="flex flex-col gap-2">
            {result.voucher_code_states.map((state) => {
              const message = codeMessage(state.error_code);
              return (
                <li key={state.code} className="flex flex-col gap-0.5">
                  <span className="flex items-center gap-2">
                    <span className="font-mono">{state.code}</span>
                    <StatusBadge
                      tone={
                        state.status === 'applied'
                          ? 'ok'
                          : state.status === 'inactive'
                            ? 'warn'
                            : 'bad'
                      }
                    >
                      {t(m.codeStatus[state.status])}
                    </StatusBadge>
                  </span>
                  {message ? (
                    <span className="text-muted-fg text-xs">{t(message, state.params)}</span>
                  ) : state.error_code ? (
                    <span className="text-muted-fg font-mono text-xs">{state.error_code}</span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      {result.hints.length > 0 ? (
        <Section title={t(m.hints)}>
          <ul className="flex flex-col gap-1">
            {result.hints.map((hint) => (
              <li key={hint.id}>{hint.message}</li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}

function WhyNotView({
  result,
  money,
}: {
  result: DiscountSimulation;
  money: (amount: string) => string;
}) {
  const t = useT();
  const trace: Trace[] = result.trace ?? [];
  const names = new Map(trace.map((entry) => [entry.source.id, entry.source.name]));
  return (
    <>
      {trace.length === 0 ? <p className="text-muted-fg text-sm">{t(m.noCandidates)}</p> : null}
      <ul className="flex flex-col gap-3">
        {trace.map((entry) => (
          <li
            key={`${entry.source.type}-${entry.source.id}`}
            className="border-border flex flex-col gap-2 rounded-lg border p-3 text-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{entry.source.name}</span>
                <StatusBadge tone={entry.status === 'applied' ? 'ok' : 'neutral'}>
                  {t(m.status[entry.status])}
                </StatusBadge>
                {entry.source.simulated_status ? (
                  <StatusBadge tone="warn">
                    {t(m.status[entry.source.simulated_status])}
                  </StatusBadge>
                ) : null}
              </span>
              {entry.amount ? <span className="num">{money(`-${entry.amount}`)}</span> : null}
            </div>
            {entry.reasons.length > 0 ? (
              <ul className="flex flex-col gap-1">
                {entry.reasons.map((reason, index) => {
                  const known = reasonMessage(reason.code);
                  return (
                    <li key={`${reason.code}-${String(index)}`}>
                      <p>{known ? t(known) : t(m.reasonOther, { code: reason.code })}</p>
                      {reason.with ? (
                        <p className="text-muted-fg text-xs">
                          {names.get(reason.with) ?? reason.with}
                        </p>
                      ) : null}
                      {reason.detail ? (
                        <p className="text-muted-fg font-mono text-xs">{reason.detail}</p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
      {result.scenarios ? (
        <Section title={t(m.scenarios)}>
          <ul className="flex flex-col gap-1">
            {result.scenarios.map((scenario) => (
              <li
                key={scenario.promotion_id ?? 'none'}
                className="flex items-center justify-between gap-2"
              >
                <span className="flex items-center gap-2">
                  {scenario.promotion_id
                    ? (names.get(scenario.promotion_id) ?? scenario.promotion_id)
                    : t(m.scenarioNone)}
                  {scenario.chosen ? (
                    <StatusBadge tone="ok">{t(m.scenarioChosen)}</StatusBadge>
                  ) : null}
                </span>
                <span className="num">{t(m.benefit, { amount: money(scenario.benefit) })}</span>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
}
