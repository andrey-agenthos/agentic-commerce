import { callOperation } from '@commerce/api-client';
import {
  FACET_SOURCE_VALUES,
  FACET_TYPE_VALUES,
  categoryUpdate,
  searchPreview,
  type Category,
  type CategoryNode,
  type FacetConfigValue,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import {
  Controller,
  FormProvider,
  useFieldArray,
  useForm,
  useFormContext,
  useWatch,
} from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  cn,
} from '../../../shared/ui';
import { categoryQuery, categoryTreeQuery } from '../api/queries';
import { IdPicker } from '../components/id-picker';
import { Labeled, NumberInput, TermsInput } from '../components/inputs';
import { SettingsForm, SettingsSection } from '../components/settings-form';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { errorText, firstError } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import type { SettingsValues } from '../lib/settings';
import { RowButtons } from './fields-tab';

/** Settings › Search › Facets (§12.10): the default facets and the facets per category. */
export function FacetsTab({ channel }: { channel: string | null }) {
  const t = useT();
  const { canReadCategories } = useSearchContext();
  return (
    <SettingsForm
      channel={channel}
      sections={['facets']}
      after={canReadCategories ? <CategoryFacets /> : null}
    >
      <SettingsSection section="facets" title={t(m.facets.defaults)}>
        <p className="text-muted-fg text-xs">{t(m.facets.defaultsHint)}</p>
        <DefaultFacets />
      </SettingsSection>
    </SettingsForm>
  );
}

const DISPLAYS = ['list', 'swatch', 'slider', 'toggle'] as const;
const SORTS = ['count', 'alpha', 'value_order'] as const;

function DefaultFacets() {
  const t = useT();
  const api = useSearchApi();
  const readOnly = useReadOnly();
  const { control } = useFormContext<SettingsValues>();
  const { fields, append, remove, move } = useFieldArray({ control, name: 'facets' });
  const rows = useWatch({ control, name: 'facets' }) ?? [];
  const ids = useId();
  return (
    <div className="flex flex-col gap-3">
      {fields.map((row, index) => {
        const title = t(m.facets.facetTitle, { index: index + 1 });
        const at = (name: string) => `${ids}-${String(index)}-${name}`;
        const text = (name: 'key' | 'label', label: string) => (
          <Labeled id={at(name)} label={label}>
            <Controller
              control={control}
              name={`facets.${index}.${name}` as const}
              render={({ field }) => (
                <Input
                  id={at(name)}
                  disabled={readOnly}
                  value={field.value ?? ''}
                  onChange={field.onChange}
                />
              )}
            />
          </Labeled>
        );
        const select = (
          name: 'type' | 'source' | 'display' | 'sort',
          label: string,
          options: { value: string; label: string }[],
        ) => (
          <Labeled id={at(name)} label={label}>
            <Controller
              control={control}
              name={`facets.${index}.${name}` as const}
              render={({ field }) => (
                <Select
                  id={at(name)}
                  disabled={readOnly}
                  value={field.value ?? ''}
                  onValueChange={field.onChange}
                  options={options}
                />
              )}
            />
          </Labeled>
        );
        const check = (name: 'multi_select' | 'expanded' | 'variant_level', label: string) => (
          <label className="flex items-center gap-2 text-sm">
            <Controller
              control={control}
              name={`facets.${index}.${name}` as const}
              render={({ field }) => (
                <Checkbox
                  disabled={readOnly}
                  checked={field.value === true}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            {label}
          </label>
        );
        return (
          <fieldset
            key={row.id}
            aria-label={title}
            className="border-border flex flex-col gap-2 rounded-md border p-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">{title}</span>
              {readOnly ? null : (
                <RowButtons
                  label={title}
                  first={index === 0}
                  last={index === fields.length - 1}
                  onMove={(delta) => {
                    move(index, index + delta);
                  }}
                  onRemove={() => {
                    remove(index);
                  }}
                />
              )}
            </div>
            <div className="grid grid-cols-4 gap-2">
              {text('key', t(m.facets.key))}
              {text('label', t(m.facets.label))}
              {select(
                'type',
                t(m.facets.type),
                FACET_TYPE_VALUES.map((value) => ({ value, label: t(m.facetTypes[value]) })),
              )}
              {select(
                'source',
                t(m.facets.source),
                FACET_SOURCE_VALUES.map((value) => ({ value, label: t(m.facetSources[value]) })),
              )}
              {select('display', t(m.facets.display), [
                { value: '', label: t(m.common.dash) },
                ...DISPLAYS.map((value) => ({ value, label: t(m.facetDisplays[value]) })),
              ])}
              {select('sort', t(m.facets.sort), [
                { value: '', label: t(m.common.dash) },
                ...SORTS.map((value) => ({ value, label: t(m.facetSorts[value]) })),
              ])}
              <Labeled id={at('max')} label={t(m.facets.maxValues)}>
                <Controller
                  control={control}
                  name={`facets.${index}.max_values`}
                  render={({ field }) => (
                    <NumberInput
                      id={at('max')}
                      disabled={readOnly}
                      value={field.value}
                      onChange={(value) => {
                        field.onChange(value ?? undefined);
                      }}
                    />
                  )}
                />
              </Labeled>
              {rows[index]?.source === 'attribute' ? (
                <Controller
                  control={control}
                  name={`facets.${index}.attribute_id`}
                  render={({ field }) => (
                    <IdPicker
                      api={api}
                      entity="filterable_attribute"
                      label={t(m.fields.attribute)}
                      disabled={readOnly}
                      value={field.value ? [field.value] : []}
                      onChange={(next) => {
                        field.onChange(next[0]);
                      }}
                    />
                  )}
                />
              ) : null}
            </div>
            <div className="flex flex-wrap gap-4">
              {check('multi_select', t(m.facets.multiSelect))}
              {check('expanded', t(m.facets.expanded))}
              {check('variant_level', t(m.facets.variantLevel))}
            </div>
          </fieldset>
        );
      })}
      {readOnly ? null : (
        <Button
          type="button"
          size="sm"
          className="self-start"
          onClick={() => {
            append({ key: '', type: 'term', source: 'attribute', label: null });
          }}
        >
          {t(m.facets.add)}
        </Button>
      )}
    </div>
  );
}

/** §12.10 "Facets per category": the tree on the left, the selected category's facet config. */
function CategoryFacets() {
  const t = useT();
  const api = useSearchApi();
  const tree = useQuery(categoryTreeQuery(api));
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <section
      aria-label={t(m.facets.perCategory)}
      className="border-border mx-6 mb-6 flex flex-col gap-3 border-t pt-4"
    >
      <h2 className="text-sm font-semibold">{t(m.facets.perCategory)}</h2>
      <p className="text-muted-fg text-xs">{t(m.facets.perCategoryHint)}</p>
      <div className="flex gap-4">
        <nav aria-label={t(m.facets.tree)} className="w-64 shrink-0">
          {tree.isError ? (
            <p role="alert" className="text-bad-fg text-sm">
              {t(m.common.loadFailed)}
            </p>
          ) : (
            <TreeLevel nodes={tree.data?.items ?? []} selected={selected} onSelect={setSelected} />
          )}
        </nav>
        <div className="min-w-0 flex-1">
          {selected === null ? (
            <p className="text-muted-fg text-sm">{t(m.facets.pickCategory)}</p>
          ) : (
            <CategoryFacetEditor key={selected} id={selected} />
          )}
        </div>
      </div>
    </section>
  );
}

function TreeLevel({
  nodes,
  selected,
  onSelect,
}: {
  nodes: CategoryNode[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  if (nodes.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5">
      {nodes.map((node) => (
        <li key={node.id}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-current={selected === node.id ? 'true' : undefined}
            className={cn(
              'w-full justify-start',
              selected === node.id ? 'bg-subtle glow-selected' : undefined,
            )}
            style={{ paddingLeft: `${String(0.5 + node.depth * 0.75)}rem` }}
            onClick={() => {
              onSelect(node.id);
            }}
          >
            {node.name}
          </Button>
          <TreeLevel nodes={node.children} selected={selected} onSelect={onSelect} />
        </li>
      ))}
    </ul>
  );
}

/** The filters of one category page and what shoppers get; also a tab of the category (F08 §12.2.4). */
export function CategoryFacetEditor({ id }: { id: string }) {
  const t = useT();
  const api = useSearchApi();
  const category = useQuery(categoryQuery(api, id));
  if (category.isPending) return null;
  if (category.isError) {
    return (
      <p role="alert" className="text-bad-fg text-sm">
        {t(m.common.loadFailed)}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <CategoryFacetForm key={category.data.version} category={category.data} />
      <FacetCounts category={category.data} />
    </div>
  );
}

const CATEGORY_TYPES = [
  'attribute',
  'price',
  'brand',
  'category',
  'in_stock',
  'on_sale',
  'rating',
  'tag',
] as const;
const CATEGORY_DISPLAYS = [
  'checkbox',
  'radio',
  'swatch',
  'range_slider',
  'range_buckets',
  'toggle',
  'stars',
] as const;
const VALUE_SORTS = ['count_desc', 'alpha_asc', 'manual'] as const;

type CategoryFacet = {
  type: string;
  attribute?: string;
  display?: string;
  collapsed?: boolean;
  max_visible_values?: number;
  value_sort?: string;
} & Record<string, unknown>;
type ConfigValues = { mode: FacetConfigValue['mode']; facets: CategoryFacet[]; hidden: string[] };

/** The F08 `facet_config` of one category (§5.1.1), saved with `category.update`. */
function CategoryFacetForm({ category }: { category: Category }) {
  const t = useT();
  const api = useSearchApi();
  const { canWriteCategories } = useSearchContext();
  const queryClient = useQueryClient();
  const ids = useId();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const form = useForm<ConfigValues>({
    defaultValues: {
      mode: category.facet_config.mode,
      facets: category.facet_config.facets,
      hidden: category.facet_config.hidden,
    },
  });
  const { control } = form;
  const { fields, append, remove, move } = useFieldArray({ control, name: 'facets' });
  const mode = useWatch({ control, name: 'mode' });
  const rows = useWatch({ control, name: 'facets' });
  const disabled = !canWriteCategories;
  const parent = category.parent?.name;

  const submit = form.handleSubmit(async (values) => {
    setMessage(null);
    const facets =
      values.mode === 'inherit'
        ? []
        : values.facets.map((facet) => {
            const out: Record<string, unknown> = {};
            for (const [key, value] of Object.entries(facet)) {
              if (value === undefined || value === '' || value === null) continue;
              if (key === 'attribute' && facet.type !== 'attribute') continue;
              out[key] = value;
            }
            return out;
          });
    try {
      const saved = await callOperation(api, categoryUpdate, {
        id: category.id,
        expected_version: category.version,
        facet_config: {
          mode: values.mode,
          facets,
          hidden: values.mode === 'extend' ? values.hidden : [],
        },
      });
      queryClient.setQueryData(categoryQuery(api, category.id).queryKey, saved);
      setMessage({ ok: true, text: t(m.facets.savedCategory) });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  });

  return (
    <FormProvider {...form}>
      <form
        aria-label={t(m.facets.modeLabel, { category: category.name })}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <h3 className="text-sm font-semibold">
          {t(m.facets.modeLabel, { category: category.name })}
        </h3>
        <Controller
          control={control}
          name="mode"
          render={({ field }) => (
            <RadioGroup
              aria-label={t(m.facets.modeLabel, { category: category.name })}
              value={field.value}
              onValueChange={field.onChange}
              disabled={disabled}
            >
              {(['inherit', 'extend', 'replace'] as const).map((value) => (
                <label key={value} className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value={value} />
                  {value === 'inherit'
                    ? parent
                      ? t(m.facets.inheritFrom, { parent })
                      : t(m.facets.inheritDefaults)
                    : t(value === 'extend' ? m.facets.extend : m.facets.replace)}
                </label>
              ))}
            </RadioGroup>
          )}
        />
        {mode === 'inherit' ? null : (
          <>
            {fields.map((row, index) => {
              const title = t(m.facets.facetTitle, { index: index + 1 });
              const at = (name: string) => `${ids}-${String(index)}-${name}`;
              const pick = (
                name: 'type' | 'display' | 'value_sort',
                label: string,
                options: { value: string; label: string }[],
              ) => (
                <Labeled id={at(name)} label={label}>
                  <Controller
                    control={control}
                    name={`facets.${index}.${name}`}
                    render={({ field }) => (
                      <Select
                        id={at(name)}
                        disabled={disabled}
                        value={field.value ?? ''}
                        onValueChange={field.onChange}
                        options={options}
                      />
                    )}
                  />
                </Labeled>
              );
              return (
                <fieldset
                  key={row.id}
                  aria-label={title}
                  className="border-border flex flex-col gap-2 rounded-md border p-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold">{title}</span>
                    {disabled ? null : (
                      <RowButtons
                        label={title}
                        first={index === 0}
                        last={index === fields.length - 1}
                        onMove={(delta) => {
                          move(index, index + delta);
                        }}
                        onRemove={() => {
                          remove(index);
                        }}
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {pick(
                      'type',
                      t(m.facets.type),
                      CATEGORY_TYPES.map((value) => ({
                        value,
                        label: t(m.categoryFacetTypes[value]),
                      })),
                    )}
                    {pick('display', t(m.facets.display), [
                      { value: '', label: t(m.common.dash) },
                      ...CATEGORY_DISPLAYS.map((value) => ({
                        value,
                        label: t(m.categoryDisplays[value]),
                      })),
                    ])}
                    {pick('value_sort', t(m.facets.valueSort), [
                      { value: '', label: t(m.common.dash) },
                      ...VALUE_SORTS.map((value) => ({
                        value,
                        label: t(m.categoryValueSorts[value]),
                      })),
                    ])}
                    <Labeled id={at('max')} label={t(m.facets.maxVisible)}>
                      <Controller
                        control={control}
                        name={`facets.${index}.max_visible_values`}
                        render={({ field }) => (
                          <NumberInput
                            id={at('max')}
                            disabled={disabled}
                            value={field.value}
                            onChange={(value) => {
                              field.onChange(value ?? undefined);
                            }}
                          />
                        )}
                      />
                    </Labeled>
                    {rows[index]?.type === 'attribute' ? (
                      <Controller
                        control={control}
                        name={`facets.${index}.attribute`}
                        render={({ field }) => (
                          <IdPicker
                            api={api}
                            entity="filterable_attribute"
                            label={t(m.fields.attribute)}
                            disabled={disabled}
                            value={field.value ? [field.value] : []}
                            onChange={(next) => {
                              field.onChange(next[0]);
                            }}
                          />
                        )}
                      />
                    ) : null}
                  </div>
                  <label className="flex items-center gap-2 text-sm">
                    <Controller
                      control={control}
                      name={`facets.${index}.collapsed`}
                      render={({ field }) => (
                        <Checkbox
                          disabled={disabled}
                          checked={field.value === true}
                          onCheckedChange={field.onChange}
                        />
                      )}
                    />
                    {t(m.facets.collapsed)}
                  </label>
                </fieldset>
              );
            })}
            {disabled ? null : (
              <Button
                type="button"
                size="sm"
                className="self-start"
                onClick={() => {
                  append({ type: 'attribute' });
                }}
              >
                {t(m.facets.add)}
              </Button>
            )}
            {mode === 'extend' ? (
              <Labeled
                id={`${ids}-hidden`}
                label={t(m.facets.hidden)}
                hint={t(m.facets.hiddenHint)}
              >
                <Controller
                  control={control}
                  name="hidden"
                  render={({ field }) => (
                    <TermsInput
                      id={`${ids}-hidden`}
                      label={t(m.facets.hidden)}
                      disabled={disabled}
                      value={field.value}
                      onChange={field.onChange}
                    />
                  )}
                />
              </Labeled>
            ) : null}
          </>
        )}
        {message ? (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
          >
            {message.text}
          </p>
        ) : null}
        {disabled ? null : (
          <div>
            <Button type="submit" variant="primary" disabled={form.formState.isSubmitting}>
              {t(m.facets.saveCategory)}
            </Button>
          </div>
        )}
      </form>
    </FormProvider>
  );
}

/** The facet counts a shopper sees on the category page (a browse preview without hits). */
function FacetCounts({ category }: { category: Category }) {
  const t = useT();
  const api = useSearchApi();
  const { dashboard } = useSearchContext();
  const channel = dashboard.channels[0]?.id;
  const preview = useQuery({
    queryKey: ['search.preview', api, channel, 'facets', category.id, category.version],
    retry: false,
    queryFn: ({ signal }) =>
      callOperation(
        api,
        searchPreview,
        {
          category: category.id,
          per_page: 1,
          explain: false,
          ...(channel ? { as_channel: channel } : {}),
        },
        { signal },
      ),
  });
  const unavailable =
    (preview.isError && firstError(preview.error)?.code === 'SEARCH_UNAVAILABLE') ||
    preview.data?.flags.degraded === true;
  return (
    <section aria-label={t(m.facets.preview)} className="flex flex-col gap-2">
      <h3 className="text-sm font-semibold">{t(m.facets.preview)}</h3>
      {unavailable ? (
        <p className="text-muted-fg text-sm">{t(m.facets.previewUnavailable)}</p>
      ) : preview.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.common.loadFailed)}
        </p>
      ) : preview.data ? (
        preview.data.facets.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.facets.previewEmpty)}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {preview.data.facets.map((facet) => (
              <li key={facet.key} className="flex flex-col gap-1">
                <span className="text-xs font-semibold">{facet.label ?? facet.key}</span>
                <span className="flex flex-wrap gap-1">
                  {(facet.values ?? []).map((value) => (
                    <StatusBadge key={value.value} tone="neutral">
                      {t(m.facets.count, { label: value.label, count: value.count })}
                    </StatusBadge>
                  ))}
                  {(facet.buckets ?? []).map((bucket) => (
                    <StatusBadge key={`${bucket.from ?? ''}-${bucket.to ?? ''}`} tone="neutral">
                      {t(m.facets.count, {
                        label: t(m.common.range, {
                          from: bucket.from ?? '',
                          to: bucket.to ?? '',
                        }),
                        count: bucket.count,
                      })}
                    </StatusBadge>
                  ))}
                  {facet.count_true === undefined ? null : (
                    <StatusBadge tone="neutral">
                      {t(m.facets.count, { label: t(m.common.yes), count: facet.count_true })}
                    </StatusBadge>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}
