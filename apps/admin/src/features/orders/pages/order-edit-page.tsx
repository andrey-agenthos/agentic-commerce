import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  type ORDER_EDIT_BALANCE_MODES,
  orderEditCommit,
  orderEditDiscard,
  orderEditStage,
  variantList,
  type Order,
  type OrderEdit,
  type OrderEditOperation,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  StatusBadge,
  Switch,
} from '../../../shared/ui';
import { can, dashboardContextQuery } from '../../dashboard';
import { orderEditQuery, orderQuery } from '../api/queries';
import {
  EditContact,
  EditDelivery,
  EditDiscounts,
  EditLinePrice,
  extraOperations,
  extrasOf,
  type EditExtras,
} from '../components/edit-adjustments';
import { editMessages as m } from '../lib/edit-messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/order-edits/$editId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Mode = (typeof ORDER_EDIT_BALANCE_MODES)[number];
type Added = { variant_id: string; name: string; quantity: number };
type Staged = {
  quantities: Record<string, number>;
  added: Added[];
  reevaluate: boolean;
  recompute: boolean;
  /** Staff prices, discounts, addresses and email (§12.7). */
  extras: EditExtras;
};

const COLLECT_MODES: readonly Mode[] = ['payment_link', 'manual'];
const REFUND_MODES: readonly Mode[] = ['auto_refund', 'grant_only'];

const openQuantity = (line: Order['lines'][number]) => line.quantity - line.quantity_cancelled;

/** What the UI shows as staged: the preview of a resumed edit, else the order as it is. */
function initialState(order: Order, edit: OrderEdit): Staged {
  const quantities = Object.fromEntries(order.lines.map((line) => [line.id, openQuantity(line)]));
  const added: Added[] = [];
  for (const line of edit.preview?.lines ?? []) {
    if (line.change === 'added' && line.variant_id) {
      added.push({
        variant_id: line.variant_id,
        name: [line.product_name, line.variant_name].filter(Boolean).join(' · '),
        quantity: line.quantity_after,
      });
    } else quantities[line.order_line_id] = line.quantity_after;
  }
  return {
    quantities,
    added,
    reevaluate: edit.reevaluate_discounts,
    recompute: edit.recompute_shipping,
    extras: extrasOf(edit.operations),
  };
}

function operationsOf(order: Order, staged: Staged): OrderEditOperation[] {
  const changes: OrderEditOperation[] = order.lines.flatMap((line): OrderEditOperation[] => {
    const next = staged.quantities[line.id] ?? openQuantity(line);
    if (next === openQuantity(line)) return [];
    return next === 0
      ? [{ op: 'remove_line', order_line_id: line.id }]
      : [{ op: 'update_quantity', order_line_id: line.id, quantity: next }];
  });
  return [
    ...changes,
    ...staged.added.map((line): OrderEditOperation => ({
      op: 'add_line',
      variant_id: line.variant_id,
      quantity: line.quantity,
    })),
    ...extraOperations(staged.extras),
  ];
}

/**
 * §12.7 the edit order mode (slice F18.10, dashboard part): quantities and removals (fulfilled
 * units locked), added products, the two options, and the review of the preview (totals before
 * and after, stock problems, the balance with the way to settle it) before Commit. Every change
 * stages the whole list again (`replace`), so the preview always matches the screen.
 */
export function OrderEditPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: loaded } = useSuspenseQuery(orderEditQuery(api, environmentId, params.editId));
  const { data: order } = useSuspenseQuery(orderQuery(api, environmentId, loaded.order_id));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canOverridePrice = can(dashboard.permissions, 'draft_orders:override_price');
  const canDiscount = can(dashboard.permissions, 'discounts:apply_manual');
  const [edit, setEdit] = useState(loaded);
  const [staged, setStaged] = useState(() => initialState(order, loaded));
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [notify, setNotify] = useState(true);
  const [oversell, setOversell] = useState(false);
  const money = (amount: string) => format.money(amount, order.currency);
  const base = `/${params.orgSlug}/${params.storeSlug}/${params.envSlug}`;
  const orderHref = `${base}/orders/${order.id}`;
  const preview = edit.preview;
  const lines = new Map((preview?.lines ?? []).map((line) => [line.order_line_id, line]));

  const call = async <T,>(action: () => Promise<T>): Promise<T | null> => {
    setBusy(true);
    setProblem(null);
    try {
      return await action();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      return null;
    } finally {
      setBusy(false);
    }
  };

  const stage = (next: Staged) => {
    setStaged(next);
    void call(() =>
      callOperation(client, orderEditStage, {
        edit_id: edit.id,
        operations: operationsOf(order, next),
        replace: true,
        reevaluate_discounts: next.reevaluate,
        recompute_shipping: next.recompute,
      }),
    ).then((result) => {
      if (result) setEdit(result);
    });
  };

  const commitQuantity = (lineId: string, locked: number) => {
    const raw = inputs[lineId];
    if (raw === undefined) return;
    setInputs((previous) =>
      Object.fromEntries(Object.entries(previous).filter(([key]) => key !== lineId)),
    );
    const value = Number(raw);
    if (!Number.isInteger(value) || value < locked) return;
    stage({ ...staged, quantities: { ...staged.quantities, [lineId]: value } });
  };

  const leave = async (href: string) => {
    // Leave first: a closed edit has no delivery options to ask for.
    await router.navigate({ href });
    await queryClient.invalidateQueries();
  };

  if (edit.status !== 'open') {
    return (
      <>
        <PageHeader title={t(m.heading, { number: order.number ?? '' })} />
        <div className="flex flex-col gap-3 p-6 text-sm">
          <p>{t(m.closed)}</p>
          <Link to={orderHref} className="underline">
            {t(m.backToOrder)}
          </Link>
        </div>
      </>
    );
  }

  const suggestion = preview?.suggested_balance_action;
  const modes =
    suggestion?.type === 'collect'
      ? COLLECT_MODES
      : suggestion?.type === 'refund'
        ? REFUND_MODES
        : [];
  const chosenMode =
    mode ??
    (suggestion?.mode && modes.includes(suggestion.mode) ? suggestion.mode : (modes[0] ?? null));
  const balance = Number(preview?.balance ?? '0');
  const stockProblems = preview?.stock_problems ?? [];

  return (
    <>
      <PageHeader
        title={t(m.heading, { number: order.number ?? '' })}
        actions={
          <>
            <Button
              disabled={busy}
              onClick={() => {
                void call(() => callOperation(client, orderEditDiscard, { edit_id: edit.id })).then(
                  (result) => {
                    if (result) void leave(orderHref);
                  },
                );
              }}
            >
              {t(m.discard)}
            </Button>
            <Button
              variant="primary"
              disabled={busy || preview === null}
              onClick={() => {
                setMode(null);
                setNotify(true);
                setOversell(false);
                setReviewing(true);
              }}
            >
              {t(m.review)}
            </Button>
          </>
        }
      />
      <div className="grid gap-6 p-6 lg:grid-cols-[1fr_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <p role="status" className="bg-warn-bg text-warn-fg rounded px-3 py-2 text-sm">
            {t(m.banner)}
          </p>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          <section className="border-border rounded-lg border">
            <h2 className="border-border border-b p-3 text-sm font-semibold">{t(m.items)}</h2>
            <div className="border-border border-b p-3">
              <EntityPicker
                label={t(m.add)}
                placeholder={t(m.add)}
                value={[]}
                queryKey={['order-edit-variant-picker']}
                disabled={busy}
                search={async (search) => {
                  const page = await callOperation(client, variantList, { first: 20, search });
                  return page.items.map((item) => ({
                    id: item.id,
                    label: item.display_name,
                    secondary: item.sku ?? undefined,
                  }));
                }}
                onChange={(picked) => {
                  const variant = picked[0];
                  if (!variant) return;
                  stage({
                    ...staged,
                    added: [
                      ...staged.added,
                      { variant_id: variant.id, name: variant.label, quantity: 1 },
                    ],
                  });
                }}
              />
            </div>
            <ul>
              {order.lines.map((line) => {
                const view = lines.get(line.id);
                const locked = view?.quantity_locked ?? line.quantity_fulfilled;
                const quantity = staged.quantities[line.id] ?? openQuantity(line);
                const removed = quantity === 0;
                return (
                  <li
                    key={line.id}
                    className="border-border flex items-center justify-between gap-4 border-b p-3 text-sm"
                  >
                    <div className={removed ? 'text-muted-fg min-w-0 line-through' : 'min-w-0'}>
                      <p className="font-medium">{line.product_name}</p>
                      {line.variant_name ? <p>{line.variant_name}</p> : null}
                      {locked > 0 ? (
                        <p className="text-muted-fg text-xs">{t(m.locked, { count: locked })}</p>
                      ) : null}
                      {!removed ? (
                        <EditLinePrice
                          canOverride={canOverridePrice}
                          line={line}
                          currency={order.currency}
                          extras={staged.extras}
                          busy={busy}
                          onChange={(extras) => {
                            stage({ ...staged, extras });
                          }}
                        />
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {view && view.change !== 'unchanged' ? (
                        <StatusBadge tone={view.change === 'removed' ? 'bad' : 'info'}>
                          {t(m.change[view.change])}
                        </StatusBadge>
                      ) : null}
                      <Input
                        className="w-20"
                        inputMode="numeric"
                        aria-label={t(m.quantity, { name: line.product_name })}
                        disabled={busy}
                        value={inputs[line.id] ?? String(quantity)}
                        onChange={(event) => {
                          setInputs({ ...inputs, [line.id]: event.target.value });
                        }}
                        onBlur={() => {
                          commitQuantity(line.id, locked);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') commitQuantity(line.id, locked);
                        }}
                      />
                      <span className="num w-24 text-right">
                        {view ? money(view.total_after) : null}
                      </span>
                      {locked === 0 ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => {
                            stage({
                              ...staged,
                              quantities: {
                                ...staged.quantities,
                                [line.id]: removed ? openQuantity(line) : 0,
                              },
                            });
                          }}
                        >
                          {t(removed ? m.restore : m.remove)}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
              {staged.added.map((line, index) => (
                <li
                  key={`${line.variant_id}-${String(index)}`}
                  className="border-border flex items-center justify-between gap-4 border-b p-3 text-sm last:border-b-0"
                >
                  <p className="min-w-0 font-medium">{line.name}</p>
                  <div className="flex shrink-0 items-center gap-3">
                    <StatusBadge tone="ok">{t(m.change.added)}</StatusBadge>
                    <span className="num">{line.quantity}</span>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        stage({
                          ...staged,
                          added: staged.added.filter((_, position) => position !== index),
                        });
                      }}
                    >
                      {t(m.remove)}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section className="border-border flex flex-col gap-3 rounded-lg border p-3 text-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p>{t(m.reevaluate)}</p>
                <p className="text-muted-fg text-xs">{t(m.reevaluateHint)}</p>
              </div>
              <Switch
                aria-label={t(m.reevaluate)}
                checked={staged.reevaluate}
                disabled={busy}
                onCheckedChange={(checked) => {
                  stage({ ...staged, reevaluate: checked });
                }}
              />
            </div>
            <label className="flex items-center justify-between gap-3">
              <span>{t(m.recompute)}</span>
              <Switch
                checked={staged.recompute}
                disabled={busy}
                onCheckedChange={(checked) => {
                  stage({ ...staged, recompute: checked });
                }}
              />
            </label>
          </section>
          <EditDiscounts
            order={order}
            extras={staged.extras}
            busy={busy}
            canDiscount={canDiscount}
            onChange={(extras) => {
              stage({ ...staged, extras });
            }}
          />
          {order.requires_shipping && (staged.extras.shipping ?? order.shipping_address) ? (
            <EditDelivery
              order={order}
              client={client}
              editId={edit.id}
              canOverride={canOverridePrice}
              operations={operationsOf(order, staged)}
              extras={staged.extras}
              busy={busy}
              onChange={(extras) => {
                stage({ ...staged, extras });
              }}
            />
          ) : null}
          <EditContact
            order={order}
            client={client}
            extras={staged.extras}
            busy={busy}
            onChange={(extras) => {
              stage({ ...staged, extras });
            }}
          />
        </div>
        <aside className="flex flex-col gap-4">
          {preview ? (
            <section className="border-border rounded-lg border p-3 text-sm">
              <h2 className="mb-2 font-semibold">{t(m.totals.title)}</h2>
              <table className="num w-full">
                <thead>
                  <tr className="text-muted-fg text-xs">
                    <th />
                    <th className="text-right font-normal">{t(m.totals.before)}</th>
                    <th className="text-right font-normal">{t(m.totals.after)}</th>
                  </tr>
                </thead>
                <tbody>
                  {(['subtotal', 'discount', 'shipping', 'tax', 'total'] as const).map((key) => (
                    <tr key={key} className={key === 'total' ? 'font-semibold' : undefined}>
                      <td className="text-muted-fg">{t(m.totals[key])}</td>
                      <td className="text-right">{money(preview.totals_before[key])}</td>
                      <td className="text-right">{money(preview.totals_after[key])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2">
                {balance > 0
                  ? t(m.balance.owes, { amount: money(preview.balance) })
                  : balance < 0
                    ? t(m.balance.refund, { amount: money(String(-balance)) })
                    : t(m.balance.none)}
              </p>
              {stockProblems.length > 0 ? (
                <ul className="text-warn-fg mt-2">
                  {stockProblems.map((item) => (
                    <li key={item.variant_id}>
                      {t(m.stock, {
                        name:
                          preview.lines.find((line) => line.variant_id === item.variant_id)
                            ?.product_name ?? item.variant_id,
                        required: item.required,
                        available: item.available,
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </aside>
      </div>

      <Dialog
        open={reviewing}
        onOpenChange={setReviewing}
        title={t(m.commit.title, { number: order.number ?? '' })}
        footer={
          <Button
            variant="primary"
            disabled={busy || (stockProblems.length > 0 && !oversell)}
            onClick={() => {
              void call(() =>
                callOperation(client, orderEditCommit, {
                  edit_id: edit.id,
                  allow_oversell: oversell,
                  notify_customer: notify,
                  ...(suggestion && suggestion.type !== 'none' && chosenMode
                    ? { balance_action: { type: suggestion.type, mode: chosenMode } }
                    : {}),
                }),
              ).then((result) => {
                if (result) void leave(orderHref);
                else setReviewing(false);
              });
            }}
          >
            {t(m.commit.action)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          {modes.length > 0 ? (
            <div className="flex flex-col gap-1">
              <span>
                {balance > 0
                  ? t(m.balance.owes, { amount: money(preview?.balance ?? '0') })
                  : t(m.balance.refund, { amount: money(String(-balance)) })}
              </span>
              <span className="text-muted-fg">{t(m.commit.settle)}</span>
              <RadioGroup
                value={chosenMode ?? ''}
                onValueChange={(value) => {
                  setMode(value as Mode);
                }}
              >
                {modes.map((value) => (
                  <label key={value} className="flex items-center gap-2">
                    <RadioGroupItem value={value} />
                    <span>{t(m.mode[value])}</span>
                  </label>
                ))}
              </RadioGroup>
            </div>
          ) : null}
          <label className="flex items-center gap-2">
            <Checkbox checked={notify} onCheckedChange={setNotify} />
            <span>{t(m.commit.notify)}</span>
          </label>
          {stockProblems.length > 0 ? (
            <label className="flex items-center gap-2">
              <Checkbox checked={oversell} onCheckedChange={setOversell} />
              <span>{t(m.commit.oversell)}</span>
            </label>
          ) : null}
          {problem ? (
            <p role="alert" className="text-bad-fg">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
