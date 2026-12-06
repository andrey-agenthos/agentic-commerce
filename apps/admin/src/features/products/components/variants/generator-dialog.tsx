import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import { productGet, type Product } from '@commerce/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  inputClass,
} from '../../../../shared/ui';
import { productVariantsGenerate, type GeneratePlanRow } from '../../api/catalog-contracts';
import { attributeValuesQuery, productTypeQuery } from '../../api/queries';
import { productMessages } from '../../lib/messages';
import { isPrice } from '../../lib/money';
import { variantMessages as v } from '../../lib/variant-messages';

const MAX_PER_RUN = 500;
const MAX_PER_PRODUCT = 2000;
const TOKENS = ['{product_slug}', '{seq}', '{seq:3}'].join(', ');

type Channel = { slug: string; name: string; code: string; currency: string };
type Tab = 'all' | 'new' | 'skipped' | 'errors';
type Prices = Record<string, { price: string; compare_at: string; cost: string }>;

type GeneratorDialogProps = {
  client: ApiClientOptions;
  product: Product;
  /** Channels the product is listed in: their prices can be set for every new variant. */
  channels: readonly Channel[];
  onClose: () => void;
  onGenerated: (product: Product) => void;
};

const rowKey = (row: GeneratePlanRow) =>
  row.sku ?? row.combo.map((part) => `${part.attribute}=${part.value}`).join('|');

function AxisValues({
  client,
  attribute,
  name,
  chosen,
  onChange,
}: {
  client: ApiClientOptions;
  attribute: string;
  name: string;
  chosen: ReadonlySet<string>;
  onChange: (next: Set<string>) => void;
}) {
  const t = useT();
  const values = useQuery(attributeValuesQuery(client, client.environmentId ?? '', attribute));
  const items = (values.data?.items ?? []).filter((item) => !item.is_archived);
  return (
    <fieldset className="border-border rounded-md border p-3">
      <legend className="px-1 text-sm font-medium">
        {t(v.generator.values, { attribute: name })}
      </legend>
      {values.isPending ? (
        <p className="text-muted-fg text-sm">{t(v.generator.loadingValues)}</p>
      ) : null}
      {values.isSuccess && items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(v.generator.noValues)}</p>
      ) : null}
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {items.map((item) => (
          <li key={item.id}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={chosen.has(item.id)}
                onCheckedChange={(checked) => {
                  const next = new Set(chosen);
                  if (checked) next.add(item.id);
                  else next.delete(item.id);
                  onChange(next);
                }}
              />
              {item.name}
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

const STEP_NAME = {
  1: v.generator.steps.values,
  2: v.generator.steps.defaults,
  3: v.generator.steps.review,
} as const;

/** The three-step "Generate variants" modal (§12.4): values, defaults, then a dry-run review. */
export function GeneratorDialog({
  client,
  product,
  channels,
  onClose,
  onGenerated,
}: GeneratorDialogProps) {
  const t = useT();
  const environmentId = client.environmentId ?? '';
  const type = useQuery(productTypeQuery(client, environmentId, product.product_type.id));
  const axes = (type.data?.variant_attributes ?? []).filter((item) => item.is_variant_selection);
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [chosen, setChosen] = useState<Record<string, Set<string>>>({});
  const [skuTemplate, setSkuTemplate] = useState('{product_slug}-{seq:3}');
  const [skuCase, setSkuCase] = useState<'upper' | 'lower' | 'keep'>('upper');
  const [nameTemplate, setNameTemplate] = useState('');
  const [track, setTrack] = useState(true);
  const [prices, setPrices] = useState<Prices>({});
  const [tab, setTab] = useState<Tab>('all');
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());

  const combinations = axes.reduce(
    (total, item) => total * (chosen[item.attribute.id]?.size ?? 0),
    1,
  );
  const picked =
    axes.length > 0 && axes.every((item) => (chosen[item.attribute.id]?.size ?? 0) > 0);
  const tooMany =
    combinations > MAX_PER_RUN || product.variants_count + combinations > MAX_PER_PRODUCT;
  const badPrice = Object.values(prices).some(
    (row) => !isPrice(row.price) || !isPrice(row.compare_at) || !isPrice(row.cost),
  );

  const request = (dryRun: boolean) => ({
    product: product.id,
    axes: axes.map((item) => ({
      attribute: item.attribute.id,
      values: [...(chosen[item.attribute.id] ?? [])],
    })),
    sku_template: skuTemplate.trim() === '' ? null : skuTemplate.trim(),
    sku_case: skuCase,
    name_template: nameTemplate.trim() === '' ? null : nameTemplate.trim(),
    defaults: {
      track_inventory: track,
      channel_listings: Object.entries(prices)
        .filter(([, row]) => row.price !== '' || row.compare_at !== '' || row.cost !== '')
        .map(([channel, row]) => ({
          channel,
          price: row.price === '' ? null : row.price,
          compare_at: row.compare_at === '' ? null : row.compare_at,
          ...(row.cost === '' ? {} : { cost: row.cost }),
        })),
    },
    ...(dryRun || excluded.size === 0 ? {} : { exclude: [...excluded] }),
    skip_existing: true,
    skip_errors: false,
    dry_run: dryRun,
  });

  const review = useMutation({
    mutationFn: () => callOperation(client, productVariantsGenerate, request(true)),
  });
  const create = useMutation({
    mutationFn: () => callOperation(client, productVariantsGenerate, request(false)),
    onSuccess: async (result) => {
      if (result.bulk_operation === null) {
        onGenerated(await callOperation(client, productGet, { id: product.id }));
      }
    },
  });

  const plan = review.data?.plan ?? [];
  const shown = plan.filter((row) => {
    if (tab === 'new') return row.action === 'create';
    if (tab === 'skipped') return row.action === 'skip_existing';
    if (tab === 'errors') return row.action === 'error';
    return true;
  });
  const included = plan.filter((row) => row.action === 'create' && !excluded.has(rowKey(row)));
  const blockedByErrors = plan.some((row) => row.action === 'error' && !excluded.has(rowKey(row)));
  const result = create.data;
  const label = (row: GeneratePlanRow) =>
    row.combo
      .map((part) =>
        part.is_new ? t(v.generator.valueNew, { name: part.value_name }) : part.value_name,
      )
      .join(' / ');
  const tokens = `${TOKENS}, ${axes.map((item) => `{${item.attribute.slug}}`).join(', ')}`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="large"
      title={t(v.generator.title)}
      {...(result
        ? {}
        : { description: t(v.generator.stepOf, { step, name: t(STEP_NAME[step]) }) })}
      footer={
        result ? (
          <Button type="button" variant="primary" onClick={onClose}>
            {t(v.generator.close)}
          </Button>
        ) : (
          <>
            <Button type="button" onClick={onClose}>
              {t(v.generator.cancel)}
            </Button>
            {step > 1 ? (
              <Button
                type="button"
                onClick={() => {
                  setStep(step === 3 ? 2 : 1);
                }}
              >
                {t(v.generator.back)}
              </Button>
            ) : null}
            {step < 3 ? (
              <Button
                type="button"
                variant="primary"
                disabled={step === 1 ? !picked || tooMany : badPrice}
                onClick={() => {
                  if (step === 1) {
                    setStep(2);
                    return;
                  }
                  setExcluded(new Set());
                  setTab('all');
                  setStep(3);
                  review.mutate();
                }}
              >
                {t(v.generator.next)}
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                disabled={
                  create.isPending || !review.isSuccess || included.length === 0 || blockedByErrors
                }
                onClick={() => {
                  create.mutate();
                }}
              >
                {create.isPending
                  ? t(v.generator.creating)
                  : t(v.generator.create, { count: included.length })}
              </Button>
            )}
          </>
        )
      }
    >
      {result ? (
        <p role="status" className="text-sm">
          {result.bulk_operation === null
            ? t(v.generator.done, { count: result.created.length })
            : t(v.generator.background)}
        </p>
      ) : null}
      {!result && step === 1 ? (
        <div className="flex flex-col gap-3">
          {type.isSuccess && axes.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(v.generator.noAxes)}</p>
          ) : null}
          {axes.map((item) => (
            <AxisValues
              key={item.attribute.id}
              client={client}
              attribute={item.attribute.id}
              name={item.attribute.name}
              chosen={chosen[item.attribute.id] ?? new Set()}
              onChange={(next) => {
                setChosen((previous) => ({ ...previous, [item.attribute.id]: next }));
              }}
            />
          ))}
          <p role="status" className={tooMany ? 'text-bad-fg text-sm' : 'text-sm'}>
            {axes.length > 1 && picked
              ? t(v.generator.counterAxes, {
                  parts: axes
                    .map((item) => String(chosen[item.attribute.id]?.size ?? 0))
                    .join(' × '),
                  combinations,
                })
              : t(v.generator.counter, { combinations: picked ? combinations : 0 })}
          </p>
          {combinations > MAX_PER_RUN ? (
            <p className="text-bad-fg text-xs">{t(v.generator.limitRun)}</p>
          ) : null}
          {combinations <= MAX_PER_RUN && tooMany ? (
            <p className="text-bad-fg text-xs">{t(v.generator.limitTotal)}</p>
          ) : null}
        </div>
      ) : null}
      {!result && step === 2 ? (
        <div className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            {t(v.generator.skuTemplate)}
            <input
              className={inputClass}
              value={skuTemplate}
              onChange={(event) => {
                setSkuTemplate(event.target.value);
              }}
            />
            <span className="text-muted-fg text-xs">{t(v.generator.skuHint, { tokens })}</span>
          </label>
          <label className="flex flex-col gap-1">
            {t(v.generator.skuCase)}
            <select
              className={inputClass}
              value={skuCase}
              onChange={(event) => {
                const next = event.target.value;
                if (next === 'upper' || next === 'lower' || next === 'keep') setSkuCase(next);
              }}
            >
              <option value="upper">{t(v.generator.caseUpper)}</option>
              <option value="lower">{t(v.generator.caseLower)}</option>
              <option value="keep">{t(v.generator.caseKeep)}</option>
            </select>
          </label>
          <label className="flex flex-col gap-1">
            {t(v.generator.nameTemplate)}
            <input
              className={inputClass}
              value={nameTemplate}
              onChange={(event) => {
                setNameTemplate(event.target.value);
              }}
            />
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={track} onCheckedChange={setTrack} />
            {t(v.generator.trackInventory)}
          </label>
          {channels.map((channel) => (
            <fieldset
              key={channel.slug}
              className="border-border grid grid-cols-3 gap-2 rounded-md border p-3"
            >
              <legend className="px-1 font-medium">
                {t(v.generator.pricesFor, {
                  channel: t(productMessages.channelLabel, {
                    name: channel.name,
                    code: channel.code,
                  }),
                })}
              </legend>
              {(['price', 'compare_at', 'cost'] as const).map((field) => (
                <label key={field} className="flex flex-col gap-1">
                  {t(
                    field === 'price'
                      ? v.generator.price
                      : field === 'compare_at'
                        ? v.generator.compareAt
                        : v.generator.cost,
                  )}
                  <input
                    className={`${inputClass} num text-right`}
                    inputMode="decimal"
                    value={prices[channel.slug]?.[field] ?? ''}
                    onChange={(event) => {
                      const row = prices[channel.slug] ?? { price: '', compare_at: '', cost: '' };
                      setPrices({
                        ...prices,
                        [channel.slug]: { ...row, [field]: event.target.value },
                      });
                    }}
                  />
                </label>
              ))}
            </fieldset>
          ))}
        </div>
      ) : null}
      {!result && step === 3 ? (
        <div className="flex flex-col gap-3">
          {review.isPending ? (
            <p role="status" className="text-sm">
              {t(v.generator.reviewing)}
            </p>
          ) : null}
          {review.isError ? (
            <p role="alert" className="text-bad-fg text-sm">
              {review.error instanceof ApiRequestError
                ? review.error.message
                : t(v.generator.reviewFailed)}
            </p>
          ) : null}
          {create.isError ? (
            <p role="alert" className="text-bad-fg text-sm">
              {create.error instanceof ApiRequestError ? create.error.message : t(v.grid.failed)}
            </p>
          ) : null}
          {review.isSuccess ? (
            <>
              <Tabs
                value={tab}
                onValueChange={(value) => {
                  if (
                    value === 'all' ||
                    value === 'new' ||
                    value === 'skipped' ||
                    value === 'errors'
                  )
                    setTab(value);
                }}
              >
                <TabsList>
                  <TabsTrigger value="all">{t(v.generator.tabAll)}</TabsTrigger>
                  <TabsTrigger value="new">
                    {t(v.generator.tabNew, { count: review.data.summary.create })}
                  </TabsTrigger>
                  <TabsTrigger value="skipped">
                    {t(v.generator.tabSkipped, { count: review.data.summary.skip_existing })}
                  </TabsTrigger>
                  <TabsTrigger value="errors">
                    {t(v.generator.tabErrors, { count: review.data.summary.error })}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-muted-fg text-left text-xs">
                    <th scope="col" className="w-10 font-medium">
                      {t(v.generator.colInclude)}
                    </th>
                    <th scope="col" className="font-medium">
                      {t(v.generator.colStatus)}
                    </th>
                    <th scope="col" className="font-medium">
                      {t(v.generator.colValues)}
                    </th>
                    <th scope="col" className="font-medium">
                      {t(v.generator.colSku)}
                    </th>
                    <th scope="col" className="font-medium">
                      {t(v.generator.colName)}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => {
                    const key = rowKey(row);
                    return (
                      <tr key={key}>
                        <td>
                          <Checkbox
                            aria-label={t(v.generator.include, { values: label(row) })}
                            checked={row.action !== 'skip_existing' && !excluded.has(key)}
                            disabled={row.action === 'skip_existing'}
                            onCheckedChange={(checked) => {
                              const next = new Set(excluded);
                              if (checked) next.delete(key);
                              else next.add(key);
                              setExcluded(next);
                            }}
                          />
                        </td>
                        <td>
                          <StatusBadge
                            tone={
                              row.action === 'create'
                                ? 'ok'
                                : row.action === 'error'
                                  ? 'bad'
                                  : 'neutral'
                            }
                          >
                            {t(
                              row.action === 'create'
                                ? v.generator.statusNew
                                : row.action === 'error'
                                  ? v.generator.statusError
                                  : v.generator.statusSkipped,
                            )}
                          </StatusBadge>
                          {row.error?.message ? (
                            <span className="text-bad-fg block text-xs">{row.error.message}</span>
                          ) : null}
                        </td>
                        <td>{label(row)}</td>
                        <td className="num">{row.sku ?? ''}</td>
                        <td>{row.name ?? ''}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {blockedByErrors ? (
                <p className="text-bad-fg text-xs">{t(v.generator.errorsBlock)}</p>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
