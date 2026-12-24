import { callOperation } from '@commerce/api-client';
import {
  MERCH_RULE_QUERY_MATCH_VALUES,
  MERCH_RULE_TRIGGER_VALUES,
  SEARCH_SORT_VALUES,
  searchMerchandisingRuleCreate,
  searchMerchandisingRuleList,
  searchMerchandisingRuleUpdate,
  type MerchandisingRule,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useId, useState, type ReactNode } from 'react';
import {
  Controller,
  FormProvider,
  useFieldArray,
  useForm,
  useFormContext,
  useWatch,
  type FieldPath,
} from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, useDebounced } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { ruleQuery } from '../api/queries';
import { IdPicker } from '../components/id-picker';
import { CheckboxGroup, Labeled, NumberInput, TermsInput } from '../components/inputs';
import { PreviewPanel, type PreviewMode } from '../components/preview-panel';
import { useSearchApi, useSearchContext, useStoreBase } from '../hooks/use-search-api';
import { errorText } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import {
  EMPTY_SELECTOR,
  parseBannerData,
  ruleValues,
  toDraftRule,
  toRulePayload,
  type RuleValues,
  type SelectorValues,
  type Tristate,
} from '../lib/rule-form';
import { RowButtons } from './fields-tab';
import { changeRuleStatus, statusVerbs } from './rules-tab';

const ruleRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/search/rules/$ruleId');

/** `/settings/search/rules/new`. */
export function NewRulePage() {
  return <RuleEditor rule={null} />;
}

/** `/settings/search/rules/{id}`. */
export function RulePage() {
  const api = useSearchApi();
  const { ruleId } = ruleRoute.useParams();
  const { data } = useSuspenseQuery(ruleQuery(api, ruleId));
  return <RuleEditor key={`${data.id}:${String(data.version)}`} rule={data} />;
}

function previewOf(values: RuleValues): { mode: PreviewMode; text: string } {
  switch (values.trigger_type) {
    case 'query':
      return { mode: 'search', text: values.queries[0] ?? '' };
    case 'all_searches':
      return { mode: 'search', text: '' };
    case 'category':
      return { mode: 'category', text: values.category_id };
    case 'collection':
      return { mode: 'collection', text: values.collection_id };
    case 'brand':
      return { mode: 'brand', text: values.brand_id };
    case 'all_browse':
      return { mode: 'browse', text: '' };
  }
}

/** The full-page rule editor of §12.13: the rule on the left, the live preview on the right. */
function RuleEditor({ rule }: { rule: MerchandisingRule | null }) {
  const t = useT();
  const api = useSearchApi();
  const base = useStoreBase();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { canWrite } = useSearchContext();
  const formId = useId();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const form = useForm<RuleValues>({ defaultValues: ruleValues(rule) });
  const values = useWatch({ control: form.control });
  const draft = JSON.parse(useDebounced(JSON.stringify(values), 300)) as RuleValues;
  const draftRule = toDraftRule(draft, rule?.id ?? null);
  const preview = previewOf(draft);
  const readOnly = !canWrite || rule?.status === 'archived';

  const submit = form.handleSubmit(async (current) => {
    setMessage(null);
    if (current.banner_on && parseBannerData(current.banner_data) === null) {
      setMessage({ ok: false, text: t(m.editor.bannerDataInvalid) });
      return;
    }
    const payload = toRulePayload(current);
    try {
      if (rule) {
        const saved = await callOperation(api, searchMerchandisingRuleUpdate, {
          id: rule.id,
          expected_version: rule.version,
          ...payload,
        });
        await queryClient.invalidateQueries({ queryKey: [searchMerchandisingRuleList.name] });
        await queryClient.invalidateQueries({ queryKey: ruleQuery(api, saved.id).queryKey });
        setMessage({ ok: true, text: t(m.editor.saved) });
      } else {
        const created = await callOperation(api, searchMerchandisingRuleCreate, payload);
        await queryClient.invalidateQueries({ queryKey: [searchMerchandisingRuleList.name] });
        await router.navigate({ href: `${base}/settings/search/rules/${created.id}` });
      }
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  });

  const changeStatus = async (verb: ReturnType<typeof statusVerbs>[number]) => {
    if (!rule) return;
    setMessage(null);
    try {
      await changeRuleStatus(api, verb, rule.id);
      await queryClient.invalidateQueries({ queryKey: [searchMerchandisingRuleList.name] });
      await queryClient.invalidateQueries({ queryKey: ruleQuery(api, rule.id).queryKey });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };

  return (
    <>
      <PageHeader
        title={rule ? rule.name : t(m.editor.newTitle)}
        actions={
          <>
            <Button
              onClick={() => {
                void router.navigate({ href: `${base}/settings/search?tab=rules` });
              }}
            >
              {t(m.editor.back)}
            </Button>
            {rule && canWrite
              ? statusVerbs(rule.status).map((verb) => (
                  <Button
                    key={verb}
                    onClick={() => {
                      void changeStatus(verb);
                    }}
                  >
                    {t(m.rules[verb])}
                  </Button>
                ))
              : null}
            {readOnly ? null : (
              <Button
                type="submit"
                form={formId}
                variant="primary"
                disabled={form.formState.isSubmitting}
              >
                {t(m.editor.saveRule)}
              </Button>
            )}
          </>
        }
      >
        {rule ? (
          <span className="flex gap-1">
            <StatusBadge tone={rule.status === 'active' ? 'ok' : 'neutral'}>
              {t(m.ruleStatus[rule.status])}
            </StatusBadge>
            {rule.status === 'active' ? (
              <StatusBadge tone={rule.live_state === 'live' ? 'ok' : 'info'}>
                {t(m.liveStates[rule.live_state])}
              </StatusBadge>
            ) : null}
          </span>
        ) : null}
      </PageHeader>
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <FormProvider {...form}>
          <form
            id={formId}
            aria-label={t(m.editor.details)}
            className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-6"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            {message ? (
              <p
                role={message.ok ? 'status' : 'alert'}
                className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
              >
                {message.text}
              </p>
            ) : null}
            {rule && rule.warnings.length > 0 ? (
              <div className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm">
                <p className="font-medium">{t(m.editor.warnings)}</p>
                <ul>
                  {rule.warnings.map((warning) => (
                    <li key={`${warning.field}-${warning.code}`}>
                      {t(m.editor.warning, { field: warning.field, code: warning.code })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <fieldset disabled={readOnly} className="flex min-w-0 flex-col gap-6">
              <RuleFields />
            </fieldset>
          </form>
        </FormProvider>
        <aside className="border-border w-[28rem] shrink-0 overflow-y-auto border-l p-4">
          <PreviewPanel
            key={`${preview.mode}:${preview.text}`}
            mode={preview.mode}
            initialText={preview.text}
            draftRule={draftRule}
            ruleId={rule?.id ?? null}
            segmentIds={draft.segment_ids}
            ruleTools
          />
        </aside>
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-border flex flex-col gap-3 border-t pt-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function RuleFields() {
  const t = useT();
  const api = useSearchApi();
  const ids = useId();
  const { dashboard } = useSearchContext();
  const { control, register } = useFormContext<RuleValues>();
  const trigger = useWatch({ control, name: 'trigger_type' });
  const timeZone = dashboard.store_settings.timezone;
  const idField = (
    name: 'category_id' | 'collection_id' | 'brand_id',
    entity: 'category' | 'collection' | 'brand',
    label: string,
  ) => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <IdPicker
          api={api}
          entity={entity}
          label={label}
          creatable
          value={field.value ? [field.value] : []}
          onChange={(next) => {
            field.onChange(next[0] ?? '');
          }}
        />
      )}
    />
  );
  return (
    <>
      <Section title={t(m.editor.details)}>
        <Labeled id={`${ids}-name`} label={t(m.rules.name)}>
          <Input id={`${ids}-name`} {...register('name')} />
        </Labeled>
        <Labeled id={`${ids}-description`} label={t(m.editor.description)}>
          <Textarea id={`${ids}-description`} rows={2} {...register('description')} />
        </Labeled>
      </Section>
      <Section title={t(m.editor.trigger)}>
        <Labeled id={`${ids}-trigger`} label={t(m.editor.triggerType)}>
          <Controller
            control={control}
            name="trigger_type"
            render={({ field }) => (
              <Select
                id={`${ids}-trigger`}
                value={field.value}
                onValueChange={field.onChange}
                options={MERCH_RULE_TRIGGER_VALUES.map((value) => ({
                  value,
                  label: t(m.triggers[value]),
                }))}
              />
            )}
          />
        </Labeled>
        {trigger === 'query' ? (
          <div className="grid grid-cols-[1fr_12rem] gap-3">
            <Labeled id={`${ids}-queries`} label={t(m.editor.queries)} hint={t(m.common.termsHint)}>
              <Controller
                control={control}
                name="queries"
                render={({ field }) => (
                  <TermsInput
                    id={`${ids}-queries`}
                    label={t(m.editor.queries)}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </Labeled>
            <Labeled id={`${ids}-match`} label={t(m.editor.queryMatch)}>
              <Controller
                control={control}
                name="query_match"
                render={({ field }) => (
                  <Select
                    id={`${ids}-match`}
                    value={field.value}
                    onValueChange={field.onChange}
                    options={MERCH_RULE_QUERY_MATCH_VALUES.map((value) => ({
                      value,
                      label: t(m.matchTypes[value]),
                    }))}
                  />
                )}
              />
            </Labeled>
          </div>
        ) : null}
        {trigger === 'category' ? (
          <>
            {idField('category_id', 'category', t(m.editor.category))}
            <label className="flex items-center gap-2 text-sm">
              <Controller
                control={control}
                name="include_subcategories"
                render={({ field }) => (
                  <Checkbox checked={field.value} onCheckedChange={field.onChange} />
                )}
              />
              {t(m.editor.includeSubcategories)}
            </label>
          </>
        ) : null}
        {trigger === 'collection'
          ? idField('collection_id', 'collection', t(m.editor.collection))
          : null}
        {trigger === 'brand' ? idField('brand_id', 'brand', t(m.editor.brand)) : null}
      </Section>
      <Section title={t(m.editor.scope)}>
        <p className="text-muted-fg text-xs">{t(m.editor.scopeHint)}</p>
        <Controller
          control={control}
          name="channel_ids"
          render={({ field }) => (
            <CheckboxGroup
              label={t(m.editor.channels)}
              options={dashboard.channels.map((item) => ({ value: item.id, label: item.name }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name="locales"
          render={({ field }) => (
            <CheckboxGroup
              label={t(m.editor.locales)}
              options={dashboard.content_locales.map((code) => ({ value: code, label: code }))}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name="segment_ids"
          render={({ field }) => (
            <IdPicker
              api={api}
              entity="segment"
              multiple
              label={t(m.editor.segments)}
              value={field.value}
              onChange={field.onChange}
            />
          )}
        />
      </Section>
      <Section title={t(m.editor.schedule)}>
        <div className="grid grid-cols-2 gap-3">
          {(['starts_at', 'ends_at'] as const).map((name) => (
            <Controller
              key={name}
              control={control}
              name={name}
              render={({ field }) => (
                <DateTimeInput
                  mode="datetime"
                  presets
                  label={t(name === 'starts_at' ? m.editor.startsAt : m.editor.endsAt)}
                  timeZone={timeZone}
                  value={field.value}
                  onChange={field.onChange}
                />
              )}
            />
          ))}
        </div>
      </Section>
      <Section title={t(m.editor.actions)}>
        <Pins />
        <SelectorList
          name="boosts"
          title={t(m.editor.boosts)}
          add={t(m.editor.addBoost)}
          factor="boost"
        />
        <SelectorList
          name="buries"
          title={t(m.editor.buries)}
          add={t(m.editor.addBury)}
          factor="bury"
        />
        <SelectorList name="hides" title={t(m.editor.hides)} add={t(m.editor.addHide)} />
        <Filters />
        <Labeled id={`${ids}-sort`} label={t(m.editor.sort)}>
          <Controller
            control={control}
            name="sort"
            render={({ field }) => (
              <Select
                id={`${ids}-sort`}
                value={field.value}
                onValueChange={field.onChange}
                options={[
                  { value: '', label: t(m.editor.noSort) },
                  ...SEARCH_SORT_VALUES.map((value) => ({ value, label: t(m.sorts[value]) })),
                ]}
              />
            )}
          />
        </Labeled>
        <Banner />
      </Section>
      <Section title={t(m.editor.statusLine)}>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="stop_processing"
            render={({ field }) => (
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.editor.stopProcessing)}
        </label>
        <Labeled id={`${ids}-priority`} label={t(m.editor.priority)}>
          <Controller
            control={control}
            name="priority"
            render={({ field }) => (
              <NumberInput id={`${ids}-priority`} value={field.value} onChange={field.onChange} />
            )}
          />
        </Labeled>
      </Section>
    </>
  );
}

function Pins() {
  const t = useT();
  const api = useSearchApi();
  const { control } = useFormContext<RuleValues>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'pins' });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold">{t(m.editor.pins)}</h3>
      {fields.map((row, index) => (
        <div key={row.id} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Controller
              control={control}
              name={`pins.${index}.product_id`}
              render={({ field }) => (
                <IdPicker
                  api={api}
                  entity="product"
                  label={t(m.common.rowControl, {
                    control: t(m.editor.products),
                    index: index + 1,
                  })}
                  value={field.value ? [field.value] : []}
                  onChange={(next) => {
                    field.onChange(next[0] ?? '');
                  }}
                />
              )}
            />
          </div>
          <Controller
            control={control}
            name={`pins.${index}.position`}
            render={({ field }) => (
              <NumberInput
                className="num w-20"
                label={t(m.common.rowControl, { control: t(m.editor.position), index: index + 1 })}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
          <RowButtons
            label={t(m.common.rowLabel, { index: index + 1 })}
            first={index === 0}
            last={index === fields.length - 1}
            onMove={(delta) => {
              move(index, index + delta);
            }}
            onRemove={() => {
              remove(index);
            }}
          />
        </div>
      ))}
      <IdPicker
        api={api}
        entity="product"
        label={t(m.editor.pinProduct)}
        value={[]}
        onChange={(next) => {
          const id = next[0];
          if (id) append({ product_id: id, position: fields.length + 1 });
        }}
      />
    </div>
  );
}

function SelectorList({
  name,
  title,
  add,
  factor,
}: {
  name: 'boosts' | 'buries' | 'hides';
  title: string;
  add: string;
  factor?: 'boost' | 'bury';
}) {
  const t = useT();
  const { control } = useFormContext<RuleValues>();
  const { fields, append, remove, move } = useFieldArray({
    control,
    name: name as 'boosts',
  });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold">{title}</h3>
      {fields.map((row, index) => {
        const label = t(m.common.rowControl, { control: title, index: index + 1 });
        return (
          <fieldset
            key={row.id}
            aria-label={label}
            className="border-border flex flex-col gap-2 rounded-md border p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">{t(m.editor.selector)}</span>
              <RowButtons
                label={label}
                first={index === 0}
                last={index === fields.length - 1}
                onMove={(delta) => {
                  move(index, index + delta);
                }}
                onRemove={() => {
                  remove(index);
                }}
              />
            </div>
            <Controller
              control={control}
              name={`${name}.${index}.selector` as `boosts.${number}.selector`}
              render={({ field }) => (
                <SelectorEditor value={field.value} onChange={field.onChange} />
              )}
            />
            {factor ? (
              <Controller
                control={control}
                name={`${name}.${index}.factor` as FieldPath<RuleValues>}
                render={({ field }) => (
                  <Labeled
                    id={`${row.id}-factor`}
                    label={t(factor === 'boost' ? m.editor.boostFactor : m.editor.buryFactor)}
                  >
                    <NumberInput
                      id={`${row.id}-factor`}
                      className="num w-28"
                      value={field.value as number | null}
                      onChange={field.onChange}
                    />
                  </Labeled>
                )}
              />
            ) : null}
          </fieldset>
        );
      })}
      <Button
        type="button"
        size="sm"
        className="self-start"
        onClick={() => {
          append(
            factor
              ? { selector: { ...EMPTY_SELECTOR }, factor: factor === 'boost' ? 2 : 0.5 }
              : ({ selector: { ...EMPTY_SELECTOR } } as RuleValues['boosts'][number]),
          );
        }}
      >
        {add}
      </Button>
    </div>
  );
}

/** The S-11 selector builder: products by id, brand, category, collection, tag, attribute values, price, flags. */
function SelectorEditor({
  value,
  onChange,
}: {
  value: SelectorValues;
  onChange: (value: SelectorValues) => void;
}) {
  const t = useT();
  const api = useSearchApi();
  const ids = useId();
  const set = (patch: Partial<SelectorValues>) => {
    onChange({ ...value, ...patch });
  };
  const picker = (
    key: 'product_ids' | 'brand_ids' | 'category_ids' | 'collection_ids' | 'tag_ids',
    entity: 'product' | 'brand' | 'category' | 'collection' | 'tag',
    label: string,
  ) => (
    <IdPicker
      api={api}
      entity={entity}
      multiple
      creatable
      label={label}
      value={value[key]}
      onChange={(next) => {
        set({ [key]: next });
      }}
    />
  );
  const tristate = (key: 'on_sale' | 'in_stock', label: string) => (
    <Labeled id={`${ids}-${key}`} label={label}>
      <Select
        id={`${ids}-${key}`}
        value={value[key]}
        onValueChange={(next) => {
          set({ [key]: next as Tristate });
        }}
        options={[
          { value: '', label: t(m.common.any) },
          { value: 'yes', label: t(m.common.yes) },
          { value: 'no', label: t(m.common.no) },
        ]}
      />
    </Labeled>
  );
  return (
    <div className="grid grid-cols-2 gap-2">
      {picker('brand_ids', 'brand', t(m.editor.brands))}
      {picker('category_ids', 'category', t(m.editor.categories))}
      {picker('collection_ids', 'collection', t(m.editor.collections))}
      {picker('tag_ids', 'tag', t(m.editor.tags))}
      {picker('product_ids', 'product', t(m.editor.products))}
      <IdPicker
        api={api}
        entity="attribute"
        label={t(m.editor.attribute)}
        value={value.attribute_id === '' ? [] : [value.attribute_id]}
        onChange={(next) => {
          set({ attribute_id: next[0] ?? '' });
        }}
      />
      {value.attribute_id === '' ? null : (
        <TermsInput
          showLabel
          label={t(m.editor.attributeValues)}
          value={value.value_ids}
          onChange={(next) => {
            set({ value_ids: next });
          }}
        />
      )}
      <Labeled id={`${ids}-min`} label={t(m.editor.priceMin)}>
        <Input
          id={`${ids}-min`}
          inputMode="decimal"
          className="num"
          value={value.price_min}
          onChange={(event) => {
            set({ price_min: event.target.value });
          }}
        />
      </Labeled>
      <Labeled id={`${ids}-max`} label={t(m.editor.priceMax)}>
        <Input
          id={`${ids}-max`}
          inputMode="decimal"
          className="num"
          value={value.price_max}
          onChange={(event) => {
            set({ price_max: event.target.value });
          }}
        />
      </Labeled>
      {tristate('on_sale', t(m.editor.onSale))}
      {tristate('in_stock', t(m.editor.inStock))}
      <Labeled id={`${ids}-days`} label={t(m.editor.publishedWithin)}>
        <NumberInput
          id={`${ids}-days`}
          value={value.published_within_days}
          onChange={(next) => {
            set({ published_within_days: next });
          }}
        />
      </Labeled>
    </div>
  );
}

function Filters() {
  const t = useT();
  const { control } = useFormContext<RuleValues>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'filters' });
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold">{t(m.editor.filters)}</h3>
      {fields.map((row, index) => (
        <div key={row.id} className="grid grid-cols-[10rem_1fr_auto] items-start gap-2">
          <Controller
            control={control}
            name={`filters.${index}.facet_key`}
            render={({ field }) => (
              <Input
                aria-label={t(m.common.rowControl, {
                  control: t(m.editor.facetKey),
                  index: index + 1,
                })}
                placeholder={t(m.editor.facetKey)}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
          <Controller
            control={control}
            name={`filters.${index}.values`}
            render={({ field }) => (
              <TermsInput
                label={t(m.common.rowControl, {
                  control: t(m.editor.facetValues),
                  index: index + 1,
                })}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
          <RowButtons
            label={t(m.common.rowLabel, { index: index + 1 })}
            first={index === 0}
            last={index === fields.length - 1}
            onMove={(delta) => {
              move(index, index + delta);
            }}
            onRemove={() => {
              remove(index);
            }}
          />
        </div>
      ))}
      <Button
        type="button"
        size="sm"
        className="self-start"
        onClick={() => {
          append({ facet_key: '', values: [] });
        }}
      >
        {t(m.editor.addFilter)}
      </Button>
    </div>
  );
}

function Banner() {
  const t = useT();
  const ids = useId();
  const { control, register } = useFormContext<RuleValues>();
  const on = useWatch({ control, name: 'banner_on' });
  return (
    <div className="flex flex-col gap-2">
      <label className="flex items-center gap-2 text-sm">
        <Controller
          control={control}
          name="banner_on"
          render={({ field }) => <Switch checked={field.value} onCheckedChange={field.onChange} />}
        />
        {t(m.editor.bannerOn)}
      </label>
      {on ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            <Labeled id={`${ids}-key`} label={t(m.editor.bannerKey)}>
              <Input id={`${ids}-key`} {...register('banner_key')} />
            </Labeled>
            <Labeled id={`${ids}-position`} label={t(m.editor.bannerPosition)}>
              <Controller
                control={control}
                name="banner_position"
                render={({ field }) => (
                  <Select
                    id={`${ids}-position`}
                    value={field.value}
                    onValueChange={field.onChange}
                    options={(['top', 'inline', 'bottom'] as const).map((value) => ({
                      value,
                      label: t(m.bannerPositions[value]),
                    }))}
                  />
                )}
              />
            </Labeled>
          </div>
          <Labeled id={`${ids}-data`} label={t(m.editor.bannerData)}>
            <Textarea
              id={`${ids}-data`}
              rows={4}
              className="font-mono"
              {...register('banner_data')}
            />
          </Labeled>
        </>
      ) : null}
    </div>
  );
}
