import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  RETURN_METHOD_VALUES,
  returnCreate,
  returnEligibility,
  type Order,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, Textarea } from '../../../shared/ui';
import { allReturnReasonsQuery } from '../api/queries';
import { wholeBundleQuantities, workLines } from '../lib/bundles';
import { returnMessages as m } from '../lib/return-messages';
import { BundleHint } from './bundle-hint';
import { ExchangeVariantSelect } from './exchange-variant-select';
import { ReturnPhotosField } from './return-photos';

type Method = (typeof RETURN_METHOD_VALUES)[number];
type Resolution = 'refund' | 'store_credit' | 'exchange' | 'none';

type Props = {
  client: ApiClientOptions & { environmentId: string };
  order: Order;
};

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span>{label}</span>
      {children}
    </label>
  );
}

/**
 * §12.5 "Create return (staff)" from the order's Return action (slice F18.11): eligible lines with
 * their returnable quantity (others greyed with the reason), reason, comment and resolution per
 * line, the return method and "approve now". Store credit is offered when the order has a customer
 * (BR-F18-66), an exchange for another variant of the product (BR-F18-51).
 */
export function CreateReturnAction({ client, order }: Props) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [resolutions, setResolutions] = useState<Record<string, Resolution>>({});
  const [variants, setVariants] = useState<Record<string, string>>({});
  const [photos, setPhotos] = useState<Record<string, string[]>>({});
  const [method, setMethod] = useState<Method>('label');
  const [note, setNote] = useState('');
  const [approveNow, setApproveNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const resolutionChoices: readonly Resolution[] =
    order.customer === null
      ? ['refund', 'exchange', 'none']
      : ['refund', 'store_credit', 'exchange', 'none'];
  const eligibility = useQuery({
    ...operationQueryOptions(client, returnEligibility, { order_id: order.id }),
    enabled: open,
  });
  const reasonList = useQuery({
    ...allReturnReasonsQuery(client, client.environmentId),
    enabled: open,
  });
  const reasonOptions = (reasonList.data?.items ?? [])
    .filter((reason) => reason.is_active && reason.applies_to !== 'refund')
    .map((reason) => ({ value: reason.code, label: reason.name }));
  const eligible = new Map(
    (eligibility.data?.lines ?? []).map((line) => [line.order_line_id, line]),
  );

  const quantityOf = (id: string) => {
    const value = Number(quantities[id] ?? '');
    return Number.isInteger(value) && value > 0 ? value : 0;
  };
  const lines = workLines(order);
  const chosen = lines.filter((line) => quantityOf(line.id) > 0);
  const tooMany = chosen.some(
    (line) => quantityOf(line.id) > (eligible.get(line.id)?.returnable_quantity ?? 0),
  );

  const noVariant = chosen.some(
    (line) => resolutions[line.id] === 'exchange' && !variants[line.id],
  );

  const start = () => {
    setQuantities({});
    setReasons({});
    setComments({});
    setResolutions({});
    setVariants({});
    setPhotos({});
    setMethod('label');
    setNote('');
    setApproveNow(false);
    setProblem(null);
    setOpen(true);
  };

  const submit = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const created = await callOperation(client, returnCreate, {
        order_id: order.id,
        lines: chosen.map((line) => {
          const reason = reasons[line.id];
          const comment = (comments[line.id] ?? '').trim();
          return {
            order_line_id: line.id,
            quantity: quantityOf(line.id),
            resolution: resolutions[line.id] ?? 'refund',
            ...(resolutions[line.id] === 'exchange'
              ? { exchange_variant_id: variants[line.id] ?? '' }
              : {}),
            ...(photos[line.id]?.length ? { photo_asset_ids: photos[line.id] } : {}),
            ...(reason ? { reason_code: reason } : {}),
            ...(comment === '' ? {} : { comment }),
          };
        }),
        return_method: method,
        ...(note.trim() === '' ? {} : { staff_note: note.trim() }),
        approve_now: approveNow,
        override_policy: false,
      });
      setOpen(false);
      await queryClient.invalidateQueries();
      const base = router.state.location.pathname.replace(/\/orders\/[^/]+$/, '');
      void router.navigate({ href: `${base}/returns/${created.id}` });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.actions.failed));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button onClick={start}>{t(m.create.action)}</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={t(m.create.title, { number: order.number ?? '' })}
        description={t(m.create.body)}
        variant="large"
        footer={
          <Button
            variant="primary"
            disabled={busy || chosen.length === 0 || tooMany || noVariant}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.create.submit)}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <ul className="flex flex-col gap-3">
            {lines.map((line) => {
              const status = eligible.get(line.id);
              const max = status?.returnable_quantity ?? 0;
              const why = status?.reasons_not_returnable[0];
              return (
                <li key={line.id} className="flex flex-col gap-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className={max === 0 ? 'text-muted-fg' : 'font-medium'}>
                      {line.product_name}
                      {line.variant_name ? ` · ${line.variant_name}` : ''}
                    </p>
                    {max === 0 && why ? (
                      <span className="text-muted-fg">{t(m.create.notReturnable[why])}</span>
                    ) : status?.window_ends_at ? (
                      <span className="text-muted-fg">
                        {t(m.create.windowEnds, { date: format.date(status.window_ends_at) })}
                      </span>
                    ) : null}
                  </div>
                  <BundleHint order={order} line={line} />
                  {status?.whole_bundle_line_id ? (
                    <p className="text-muted-fg text-xs">{t(m.create.wholeBundle)}</p>
                  ) : null}
                  {max > 0 ? (
                    <div className="flex flex-wrap items-end gap-3">
                      <Field label={t(m.create.quantityOf, { max })}>
                        <Input
                          className="w-24"
                          inputMode="numeric"
                          placeholder="0"
                          aria-invalid={quantityOf(line.id) > max ? true : undefined}
                          value={quantities[line.id] ?? ''}
                          onChange={(event) => {
                            const typed = event.target.value;
                            // A bundle that only comes back whole: its components move together.
                            const count = Number(typed);
                            const together =
                              status?.whole_bundle_line_id && Number.isInteger(count) && count >= 0
                                ? Object.fromEntries(
                                    Object.entries(wholeBundleQuantities(order, line, count)).map(
                                      ([id, value]) => [id, value === 0 ? '' : String(value)],
                                    ),
                                  )
                                : {};
                            setQuantities({ ...quantities, ...together, [line.id]: typed });
                          }}
                        />
                      </Field>
                      <Field label={t(m.create.reason)}>
                        <Select
                          aria-label={t(m.create.reason)}
                          value={reasons[line.id] ?? ''}
                          placeholder={t(m.create.reasonChoose)}
                          onValueChange={(value) => {
                            setReasons({ ...reasons, [line.id]: value });
                          }}
                          options={reasonOptions}
                        />
                      </Field>
                      <Field label={t(m.create.resolution)}>
                        <Select
                          aria-label={t(m.create.resolution)}
                          value={resolutions[line.id] ?? 'refund'}
                          onValueChange={(value) => {
                            setResolutions({ ...resolutions, [line.id]: value as Resolution });
                          }}
                          options={resolutionChoices
                            .filter((value) => value !== 'exchange' || line.product_id !== null)
                            .map((value) => ({ value, label: t(m.resolution[value]) }))}
                        />
                      </Field>
                      {resolutions[line.id] === 'exchange' && line.product_id !== null ? (
                        <Field label={t(m.lines.exchangeVariant)}>
                          <ExchangeVariantSelect
                            client={client}
                            productId={line.product_id}
                            value={variants[line.id] ?? ''}
                            onChange={(variantId) => {
                              setVariants({ ...variants, [line.id]: variantId });
                            }}
                          />
                        </Field>
                      ) : null}
                      <Field label={t(m.create.comment)}>
                        <Input
                          value={comments[line.id] ?? ''}
                          onChange={(event) => {
                            setComments({ ...comments, [line.id]: event.target.value });
                          }}
                        />
                      </Field>
                      {quantityOf(line.id) > 0 ? (
                        <ReturnPhotosField
                          client={client}
                          value={photos[line.id] ?? []}
                          onChange={(ids) => {
                            setPhotos({ ...photos, [line.id]: ids });
                          }}
                        />
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <Field label={t(m.detail.method)}>
            <Select
              aria-label={t(m.detail.method)}
              value={method}
              onValueChange={(value) => {
                setMethod(value as Method);
              }}
              options={RETURN_METHOD_VALUES.map((value) => ({
                value,
                label: t(m.method[value]),
              }))}
            />
          </Field>
          <Field label={t(m.detail.staffNote)}>
            <Textarea
              rows={2}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={approveNow} onCheckedChange={setApproveNow} />
            <span>{t(m.create.approveNow)}</span>
          </label>
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}
