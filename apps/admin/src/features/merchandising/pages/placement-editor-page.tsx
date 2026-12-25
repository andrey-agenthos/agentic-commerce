import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  PLACEMENT_SURFACE_VALUES,
  RELATION_TYPE_VALUES,
  SURFACE_CONTEXT_TYPES,
  placementCreate,
  placementUpdate,
  type Placement,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { PredicateBuilder } from '../../discounts';
import { Field, UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyPanel,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
  useToast,
} from '../../../shared/ui';
import { productSearch } from '../api/queries';
import {
  messageOf,
  placementQuery,
  usePlacementActions,
  variantSearch,
} from '../api/placement-queries';
import { EXPERIMENT_TONE, ExperimentPanel } from '../components/experiment-panel';
import { PlacementPreview } from '../components/placement-preview';
import { StrategyEditor } from '../components/strategy-editor';
import { merchandisingMessages } from '../lib/messages';
import {
  draftFromPlacement,
  draftIssues,
  draftToBody,
  draftToChanges,
  duplicateDraft,
  emptyPlacementDraft,
  type DraftIssue,
  type PlacementDraft,
} from '../lib/placement-form';
import { placementMessages } from '../lib/placement-messages';

const m = placementMessages;
const e = placementMessages.editor;
const typeLabel = merchandisingMessages.relations.typeLabel;
const KINDS = ['standard', 'bundle', 'service', 'digital', 'gift_card'] as const;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const newRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/placements/new');
const editRoute = getRouteApi(
  '/$orgSlug/$storeSlug/$envSlug/merchandising/placements/$placementId',
);

/** §12.6 editor of a new placement: empty, from a built-in key, or a copy of another. */
export function PlacementCreatePage() {
  const router = useRouter();
  const search = newRoute.useSearch();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const copy = useQuery({
    ...placementQuery(api, environmentId, search.copy ?? ''),
    enabled: search.copy !== undefined,
  });
  if (search.copy !== undefined && copy.isPending) return null;
  const draft =
    copy.data !== undefined && copy.data !== null
      ? duplicateDraft(copy.data)
      : emptyPlacementDraft(search.builtin);
  return (
    <PlacementEditor
      key={`${search.builtin ?? ''}:${search.copy ?? ''}`}
      placement={null}
      initial={draft}
    />
  );
}

/** §12.6 editor of a saved placement. */
export function PlacementEditPage() {
  const t = useT();
  const router = useRouter();
  const { placementId } = editRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: placement } = useSuspenseQuery(placementQuery(api, environmentId, placementId));
  if (placement === null) {
    return (
      <>
        <PageHeader title={t(m.title)} />
        <div className="p-6">
          <EmptyPanel title={t(m.notFound)} body={t(m.list.emptyBody)} />
        </div>
      </>
    );
  }
  // A new version (save, start, stop, promote) starts the form from the stored placement.
  return (
    <PlacementEditor
      key={`${placement.id}:${String(placement.version)}`}
      placement={placement}
      initial={draftFromPlacement(placement)}
    />
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-border flex flex-col gap-3 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function PlacementEditor({
  placement,
  initial,
}: {
  placement: Placement | null;
  initial: PlacementDraft;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const canDelete = can(dashboard.permissions, 'merchandising:delete');
  const readOnly = !canWrite;
  const actions = usePlacementActions(client);
  const form = useForm<PlacementDraft>({ defaultValues: initial });
  const { control, register, formState, handleSubmit, getValues, setValue } = form;
  const guard = useUnsavedGuard(formState.isDirty && !formState.isSubmitting && !readOnly);
  const surface = useWatch({ control, name: 'surface' });
  const contextType = useWatch({ control, name: 'context_type' });
  const relationTypes = useWatch({ control, name: 'relation_types' });
  const key = useWatch({ control, name: 'key' });
  const experiment = useWatch({ control, name: 'experiment' });
  const [issues, setIssues] = useState<DraftIssue[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const contexts = SURFACE_CONTEXT_TYPES[surface];
  const channels = dashboard.channels.map((channel) => ({
    id: channel.id,
    name: channel.name,
    currency: channel.currency,
  }));
  const locales = [
    dashboard.default_locale,
    ...dashboard.content_locales.filter((locale) => locale !== dashboard.default_locale),
  ];

  const submit = handleSubmit(async (values) => {
    const found = draftIssues(values);
    setIssues(found);
    setProblem(null);
    if (found.length > 0) return;
    try {
      if (placement === null) {
        const created = await callOperation(client, placementCreate, draftToBody(values));
        show({ message: t(e.created) });
        await queryClient.invalidateQueries();
        await router.navigate({
          to: '/$orgSlug/$storeSlug/$envSlug/merchandising/placements/$placementId',
          params: { ...params, placementId: created.id },
        });
        return;
      }
      await callOperation(client, placementUpdate, {
        id: placement.id,
        expected_version: placement.version,
        ...draftToChanges(values),
      });
      show({ message: t(e.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(
        first?.field ? `${first.field}: ${first.message}` : (messageOf(error) ?? t(m.failed)),
      );
    }
  });

  const title = placement === null ? t(m.newTitle) : t(m.editTitle, { name: placement.name });
  const snippet = `recommendations.get({ placement: "${key}", context: { product_id } })`;

  return (
    <>
      <PageHeader
        title={title}
        actions={
          <>
            <Button asChild>
              <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/placements" params={params}>
                {t(m.back)}
              </Link>
            </Button>
            {placement !== null && canDelete ? (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setDeleting(true);
                }}
              >
                {t(m.action.delete)}
              </Button>
            ) : null}
            {canWrite ? (
              <Button
                variant="primary"
                type="submit"
                form="placement-form"
                disabled={formState.isSubmitting}
              >
                {t(placement === null ? e.save : e.saveChanges)}
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid grid-cols-1 gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_28rem]">
        <form
          id="placement-form"
          aria-label={title}
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            void submit(event);
          }}
        >
          {placement === null ? null : (
            <div className="flex items-center gap-2 text-sm">
              <StatusBadge tone={placement.status === 'active' ? 'ok' : 'warn'}>
                {t(m.status[placement.status])}
              </StatusBadge>
              {placement.experiment === null ? null : (
                <StatusBadge tone={EXPERIMENT_TONE[placement.experiment.status]}>
                  {t(m.experiment.status[placement.experiment.status])}
                </StatusBadge>
              )}
              {placement.built_in ? (
                <StatusBadge tone="neutral">{t(m.list.builtIn)}</StatusBadge>
              ) : null}
            </div>
          )}
          {issues.length > 0 ? (
            <div role="alert" className="bg-bad-bg text-bad-fg rounded-md px-3 py-2 text-sm">
              <p className="font-medium">{t(e.issuesTitle)}</p>
              <ul className="list-disc pl-5">
                {issues.map((issue) => {
                  const text = t(issue.message, {
                    ...issue.params,
                    ...(issue.field === undefined ? {} : { field: t(issue.field) }),
                  });
                  return <li key={text}>{text}</li>;
                })}
              </ul>
            </div>
          ) : null}
          {problem === null ? null : (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          )}

          <Section title={t(e.sections.general)}>
            <div className="grid grid-cols-2 gap-4">
              <Field id="placement-key" label={t(e.key)} hint={t(e.keyHint)}>
                <Input
                  id="placement-key"
                  className="num"
                  maxLength={64}
                  disabled={readOnly || placement !== null}
                  {...register('key')}
                />
              </Field>
              <Field id="placement-name" label={t(e.name)}>
                <Input
                  id="placement-name"
                  maxLength={120}
                  disabled={readOnly}
                  {...register('name')}
                />
              </Field>
            </div>
            {placement === null ? null : (
              <div className="flex flex-col gap-1 text-xs">
                <span className="text-muted-fg">{t(e.snippet)}</span>
                <code className="num bg-subtle rounded px-2 py-1">{snippet}</code>
              </div>
            )}
            <div className="grid grid-cols-2 gap-4">
              <Field id="placement-title" label={t(e.titleField)}>
                <Input
                  id="placement-title"
                  maxLength={80}
                  disabled={readOnly}
                  {...register('title')}
                />
              </Field>
              <Field id="placement-subtitle" label={t(e.subtitle)}>
                <Input
                  id="placement-subtitle"
                  maxLength={160}
                  disabled={readOnly}
                  {...register('subtitle')}
                />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <Field id="placement-surface" label={t(e.surface)}>
                <Controller
                  control={control}
                  name="surface"
                  render={({ field }) => (
                    <Select
                      id="placement-surface"
                      value={field.value}
                      disabled={readOnly}
                      onValueChange={(next) => {
                        const value = next as PlacementDraft['surface'];
                        field.onChange(value);
                        const allowed = SURFACE_CONTEXT_TYPES[value];
                        if (!allowed.includes(getValues('context_type'))) {
                          setValue('context_type', allowed[0] ?? 'none', { shouldDirty: true });
                        }
                      }}
                      options={PLACEMENT_SURFACE_VALUES.map((value) => ({
                        value,
                        label: t(m.surface[value]),
                      }))}
                    />
                  )}
                />
              </Field>
              <Field id="placement-context" label={t(e.contextType)}>
                <Controller
                  control={control}
                  name="context_type"
                  render={({ field }) => (
                    <Select
                      id="placement-context"
                      value={field.value}
                      disabled={readOnly || contexts.length === 1}
                      onValueChange={field.onChange}
                      options={contexts.map((value) => ({
                        value,
                        label: t(m.contextType[value]),
                      }))}
                    />
                  )}
                />
              </Field>
            </div>
            <div className="grid grid-cols-3 gap-4">
              <Field id="placement-min" label={t(e.minItems)} hint={t(e.minItemsHint)}>
                <Input
                  id="placement-min"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('min_items')}
                />
              </Field>
              <Field id="placement-max" label={t(e.maxItems)}>
                <Input
                  id="placement-max"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('max_items')}
                />
              </Field>
              <Field id="placement-ttl" label={t(e.cacheTtl)}>
                <Input
                  id="placement-ttl"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('cache_ttl_seconds')}
                />
              </Field>
            </div>
            <Controller
              control={control}
              name="active"
              render={({ field }) => (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={field.value}
                    disabled={readOnly}
                    onCheckedChange={field.onChange}
                  />
                  {t(e.status)}
                </label>
              )}
            />
            <Controller
              control={control}
              name="channel_ids"
              render={({ field }) => (
                <fieldset className="flex flex-col gap-1 text-sm">
                  <legend className="font-medium">{t(e.channels)}</legend>
                  <p className="text-muted-fg text-xs">{t(e.channelsHint)}</p>
                  <div className="flex flex-wrap gap-3">
                    {channels.map((channel) => (
                      <label key={channel.id} className="flex items-center gap-1.5">
                        <Checkbox
                          checked={field.value.includes(channel.id)}
                          disabled={readOnly}
                          onCheckedChange={(checked) => {
                            field.onChange(
                              checked
                                ? [...field.value, channel.id]
                                : field.value.filter((id) => id !== channel.id),
                            );
                          }}
                        />
                        {channel.name}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            />
            <Controller
              control={control}
              name="relation_types"
              render={({ field }) => (
                <fieldset className="flex flex-col gap-1 text-sm">
                  <legend className="font-medium">{t(e.relationTypes)}</legend>
                  <div className="flex flex-wrap gap-3">
                    {RELATION_TYPE_VALUES.map((type) => (
                      <label key={type} className="flex items-center gap-1.5">
                        <Checkbox
                          checked={field.value.includes(type)}
                          disabled={readOnly}
                          onCheckedChange={(checked) => {
                            field.onChange(
                              checked
                                ? [...field.value, type]
                                : field.value.filter((entry) => entry !== type),
                            );
                          }}
                        />
                        {t(typeLabel[type])}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            />
          </Section>

          <Section title={t(e.sections.translations)}>
            <Controller
              control={control}
              name="translations"
              render={({ field }) => {
                const used = new Set(field.value.map((entry) => entry.locale));
                const free = locales.filter(
                  (locale) => locale !== dashboard.default_locale && !used.has(locale),
                );
                const stored = new Map(
                  (placement?.translations ?? []).map((entry) => [entry.locale, entry]),
                );
                return (
                  <div className="flex flex-col gap-2">
                    {field.value.length === 0 ? (
                      <p className="text-muted-fg text-sm">{t(e.translations.none)}</p>
                    ) : null}
                    {field.value.map((entry, index) => (
                      <div key={entry.locale} className="flex items-end gap-3">
                        <span className="num w-12 pb-2 text-sm">{entry.locale}</span>
                        <label className="flex flex-1 flex-col gap-1 text-xs">
                          {t(e.titleField)}
                          <Input
                            maxLength={80}
                            disabled={readOnly}
                            value={entry.title}
                            onChange={(event) => {
                              field.onChange(
                                field.value.map((item, at) =>
                                  at === index ? { ...item, title: event.target.value } : item,
                                ),
                              );
                            }}
                          />
                        </label>
                        <label className="flex flex-1 flex-col gap-1 text-xs">
                          {t(e.subtitle)}
                          <Input
                            maxLength={160}
                            disabled={readOnly}
                            value={entry.subtitle}
                            onChange={(event) => {
                              field.onChange(
                                field.value.map((item, at) =>
                                  at === index ? { ...item, subtitle: event.target.value } : item,
                                ),
                              );
                            }}
                          />
                        </label>
                        {stored.get(entry.locale)?.is_outdated === true ? (
                          <StatusBadge tone="warn" className="mb-2">
                            {t(e.translations.outdated)}
                          </StatusBadge>
                        ) : null}
                        {readOnly ? null : (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={t(e.translations.remove, { locale: entry.locale })}
                            onClick={() => {
                              field.onChange(field.value.filter((_, at) => at !== index));
                            }}
                          >
                            <X className="size-4" />
                          </Button>
                        )}
                      </div>
                    ))}
                    {readOnly || free.length === 0 ? null : (
                      <label className="flex w-48 flex-col gap-1 text-xs">
                        {t(e.translations.add)}
                        <Select
                          value=""
                          placeholder={t(e.translations.locale)}
                          onValueChange={(locale) => {
                            if (locale === '') return;
                            field.onChange([...field.value, { locale, title: '', subtitle: '' }]);
                          }}
                          options={free.map((locale) => ({ value: locale, label: locale }))}
                        />
                      </label>
                    )}
                  </div>
                );
              }}
            />
          </Section>

          <Section title={t(e.sections.strategy)}>
            <Controller
              control={control}
              name="strategy"
              render={({ field }) => (
                <StrategyEditor
                  value={field.value}
                  onChange={field.onChange}
                  relationTypes={relationTypes}
                  readOnly={readOnly}
                  idPrefix="placement-strategy"
                />
              )}
            />
          </Section>

          <Section title={t(e.sections.filters)}>
            <div className="grid grid-cols-2 gap-4">
              <Field id="placement-stock" label={t(e.filters.inStock)}>
                <Controller
                  control={control}
                  name="filters.in_stock"
                  render={({ field }) => (
                    <Select
                      id="placement-stock"
                      value={field.value}
                      disabled={readOnly}
                      onValueChange={field.onChange}
                      options={[
                        { value: 'any_variant', label: t(e.filters.inStockAny) },
                        { value: 'anchor_matching_variant', label: t(e.filters.inStockMatching) },
                        { value: 'ignore', label: t(e.filters.inStockIgnore) },
                      ]}
                    />
                  )}
                />
              </Field>
              <Field id="placement-rating" label={t(e.filters.minRating)}>
                <Input
                  id="placement-rating"
                  className="num"
                  inputMode="decimal"
                  disabled={readOnly}
                  {...register('filters.min_rating')}
                />
              </Field>
              <Field
                id="placement-exclude-purchased"
                label={t(e.filters.excludePurchased)}
                hint={t(e.filters.excludePurchasedHint)}
              >
                <Input
                  id="placement-exclude-purchased"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('filters.exclude_purchased_days')}
                />
              </Field>
              <Field
                id="placement-margin-floor"
                label={t(e.filters.marginFloor)}
                hint={t(e.filters.marginFloorHint)}
              >
                <Input
                  id="placement-margin-floor"
                  className="num"
                  inputMode="decimal"
                  disabled={readOnly}
                  {...register('filters.margin_floor')}
                />
              </Field>
            </div>
            <div className="flex flex-wrap gap-6">
              {(
                [
                  ['filters.exclude_in_cart', e.filters.excludeInCart],
                  ['filters.exclude_anchor_product', e.filters.excludeAnchor],
                  ['filters.exclude_gift_cards', e.filters.excludeGiftCards],
                  ['filters.require_cost', e.filters.requireCost],
                ] as const
              ).map(([name, label]) => (
                <Controller
                  key={name}
                  control={control}
                  name={name}
                  render={({ field }) => (
                    <label className="flex items-center gap-2 text-sm">
                      <Switch
                        checked={field.value}
                        disabled={readOnly}
                        onCheckedChange={field.onChange}
                      />
                      {t(label)}
                    </label>
                  )}
                />
              ))}
            </div>
            <fieldset className="flex flex-col gap-1 text-sm">
              <legend className="font-medium">{t(e.filters.priceBand)}</legend>
              <div className="flex gap-4">
                <label className="flex w-28 flex-col gap-1 text-xs">
                  {t(e.filters.minRatio)}
                  <Input
                    className="num"
                    inputMode="decimal"
                    disabled={readOnly}
                    {...register('filters.min_ratio')}
                  />
                </label>
                <label className="flex w-28 flex-col gap-1 text-xs">
                  {t(e.filters.maxRatio)}
                  <Input
                    className="num"
                    inputMode="decimal"
                    disabled={readOnly}
                    {...register('filters.max_ratio')}
                  />
                </label>
              </div>
            </fieldset>
            <Controller
              control={control}
              name="filters.product_kinds"
              render={({ field }) => (
                <fieldset className="flex flex-col gap-1 text-sm">
                  <legend className="font-medium">{t(e.filters.kinds)}</legend>
                  <p className="text-muted-fg text-xs">{t(e.filters.allKinds)}</p>
                  <div className="flex flex-wrap gap-3">
                    {KINDS.map((kind) => (
                      <label key={kind} className="flex items-center gap-1.5">
                        <Checkbox
                          checked={field.value.includes(kind)}
                          disabled={readOnly}
                          onCheckedChange={(checked) => {
                            field.onChange(
                              checked
                                ? [...field.value, kind]
                                : field.value.filter((entry) => entry !== kind),
                            );
                          }}
                        />
                        {t(e.filters.kind[kind])}
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            />
            {(
              [
                ['filters.exclude_selector', e.filters.exclude, e.filters.excludeEmpty],
                ['filters.include_selector', e.filters.include, e.filters.includeEmpty],
              ] as const
            ).map(([name, label, empty]) => (
              <Controller
                key={name}
                control={control}
                name={name}
                render={({ field }) => (
                  <PredicateBuilder
                    kind="catalogue"
                    value={field.value ?? null}
                    onChange={field.onChange}
                    label={t(label)}
                    emptyLabel={t(empty)}
                    client={client}
                    channels={channels}
                    readOnly={readOnly}
                  />
                )}
              />
            ))}
          </Section>

          <Section title={t(e.sections.diversity)}>
            <p className="text-muted-fg text-xs">{t(e.diversity.hint)}</p>
            <div className="grid grid-cols-2 gap-4">
              <Field id="placement-per-category" label={t(e.diversity.perCategory)}>
                <Input
                  id="placement-per-category"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('max_per_category')}
                />
              </Field>
              <Field id="placement-per-brand" label={t(e.diversity.perBrand)}>
                <Input
                  id="placement-per-brand"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('max_per_brand')}
                />
              </Field>
            </div>
          </Section>

          <Section title={t(e.sections.display)}>
            {(
              [
                ['include_reason_labels', e.display.reasons],
                ['include_bundle_offers', e.display.bundleOffers],
              ] as const
            ).map(([name, label]) => (
              <Controller
                key={name}
                control={control}
                name={name}
                render={({ field }) => (
                  <label className="flex items-center gap-2 text-sm">
                    <Switch
                      checked={field.value}
                      disabled={readOnly}
                      onCheckedChange={field.onChange}
                    />
                    {t(label)}
                  </label>
                )}
              />
            ))}
          </Section>

          <Section title={t(e.sections.experiment)}>
            <Controller
              control={control}
              name="experiment"
              render={({ field }) => (
                <ExperimentPanel
                  value={field.value}
                  onChange={field.onChange}
                  stored={placement?.experiment ?? null}
                  baseStrategy={getValues('strategy')}
                  relationTypes={relationTypes}
                  readOnly={readOnly}
                  dirty={formState.isDirty}
                  actions={
                    placement === null
                      ? null
                      : {
                          start: () => {
                            void actions.start(placement);
                          },
                          stop: (winner) => {
                            void actions.stop(placement, winner);
                          },
                          promote: (winner) => {
                            void actions.promote(placement, winner);
                          },
                        }
                  }
                />
              )}
            />
          </Section>
        </form>
        <aside className="flex flex-col gap-3">
          <Section title={t(e.sections.preview)}>
            <PlacementPreview
              client={client}
              getDraft={getValues}
              contextType={contextType}
              variantKeys={(experiment?.variants ?? []).map((variant) => variant.key)}
              channels={channels}
              locales={locales}
              productSearch={productSearch(api, environmentId)}
              variantSearch={variantSearch(api, environmentId)}
            />
          </Section>
        </aside>
      </div>
      <UnsavedChangesDialog guard={guard} />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        destructive
        title={t(m.action.deleteTitle, { name: placement?.name ?? '' })}
        body={t(m.action.deleteBody, { key: placement?.key ?? '' })}
        confirmLabel={t(m.action.delete)}
        onConfirm={() => {
          setDeleting(false);
          if (placement === null) return;
          void actions.remove(placement).then((deleted) => {
            if (deleted) {
              void router.navigate({
                to: '/$orgSlug/$storeSlug/$envSlug/merchandising/placements',
                params,
              });
            }
          });
        }}
      />
    </>
  );
}
