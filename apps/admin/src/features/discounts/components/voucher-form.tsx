import { callOperation } from '@commerce/api-client';
import { VOUCHER_APPLICABILITY_ENTITIES, VOUCHER_TYPES, promotionList } from '@commerce/contracts';
import { useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import { UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker } from '../../../shared/inputs';
import { Button, Checkbox, Input, Select, Switch } from '../../../shared/ui';
import { entitySearch, type Client } from '../api/search';
import { builderMessages as b } from '../lib/builder-messages';
import {
  emptyListing,
  hasValue,
  randomCode,
  type ApplicabilityEntity,
  type ApplicabilityRow,
  type VoucherDraft,
} from '../lib/voucher-form';
import { voucherMessages as m } from '../lib/voucher-messages';
import { PredicateBuilder, type ChannelRef } from './predicate-builder';
import { Labeled, Section } from './section';

type Props = {
  initial: VoucherDraft;
  mode: 'create' | 'edit';
  readOnly?: boolean;
  /** The type cannot change after the first redemption. */
  typeLocked?: boolean;
  channels: readonly ChannelRef[];
  client: Client;
  timeZone: string;
  onSubmit: (draft: VoucherDraft) => Promise<void>;
  aside?: ReactNode;
};

type BooleanField =
  | 'new_customers_only'
  | 'staff_only'
  | 'requires_login'
  | 'combines_with_catalogue'
  | 'combines_with_line'
  | 'combines_with_order_promotions'
  | 'combines_with_other_vouchers'
  | 'combines_with_shipping'
  | 'exclude_discounted_items'
  | 'personal_enabled'
  | 'personal_reuse'
  | 'show_in_customer_wallet';

function Toggle({
  control,
  name,
  label,
  readOnly,
  kind = 'checkbox',
}: {
  control: Control<VoucherDraft>;
  name: BooleanField;
  label: string;
  readOnly: boolean;
  kind?: 'checkbox' | 'switch';
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          {kind === 'switch' ? (
            <Switch checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          ) : (
            <Checkbox checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          )}
          {label}
        </label>
      )}
    />
  );
}

const decimal = (text: string) => text.replace(',', '.');

/** The voucher editor of F13 §12.4; sections follow the voucher type. */
export function VoucherForm({
  initial,
  mode,
  readOnly = false,
  typeLocked = false,
  channels,
  client,
  timeZone,
  onSubmit,
  aside,
}: Props) {
  const t = useT();
  const form = useForm<VoucherDraft>({ defaultValues: initial });
  const { control, register, formState, handleSubmit, reset, setValue } = form;
  const draft = useWatch({ control }) as VoucherDraft;
  const guard = useUnsavedGuard(formState.isDirty && !formState.isSubmitting && !readOnly);
  const selected = channels.filter((channel) => draft.channel_ids.includes(channel.id));
  const valued = hasValue(draft.type);
  const percentage = valued && draft.reward_value_type === 'percentage';
  const submit = handleSubmit(async (values) => {
    await onSubmit(values);
  });
  const number = (
    name:
      | 'usage_limit'
      | 'max_uses_per_customer'
      | 'default_code_max_uses'
      | 'min_quantity'
      | 'max_discounted_units',
    label: string,
  ) => (
    <Labeled id={`voucher-${name}`} label={label}>
      <Input
        id={`voucher-${name}`}
        className="num"
        inputMode="numeric"
        disabled={readOnly}
        {...register(name, { pattern: /^\d*$/ })}
      />
    </Labeled>
  );

  return (
    <form
      className="flex flex-col gap-4"
      aria-label={t(m.form.name)}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section title={t(m.sections.basics)}>
            <Labeled id="voucher-name" label={t(m.form.name)}>
              <Input
                id="voucher-name"
                disabled={readOnly}
                {...register('name', { required: t(m.form.nameRequired), maxLength: 250 })}
              />
              {formState.errors.name ? (
                <p role="alert" className="text-bad-fg text-xs">
                  {formState.errors.name.message}
                </p>
              ) : null}
            </Labeled>
            <div className="grid grid-cols-2 gap-4">
              <Labeled
                id="voucher-type"
                label={t(m.form.type)}
                hint={typeLocked ? t(m.form.typeLocked) : undefined}
              >
                <Controller
                  control={control}
                  name="type"
                  render={({ field }) => (
                    <Select
                      id="voucher-type"
                      value={field.value}
                      disabled={readOnly || typeLocked}
                      onValueChange={field.onChange}
                      options={VOUCHER_TYPES.map((type) => ({
                        value: type,
                        label: t(m.types[type]),
                      }))}
                    />
                  )}
                />
              </Labeled>
              <Labeled id="voucher-code-mode" label={t(m.form.codeMode)}>
                <Controller
                  control={control}
                  name="code_mode"
                  render={({ field }) => (
                    <Select
                      id="voucher-code-mode"
                      value={field.value}
                      disabled={readOnly || mode === 'edit'}
                      onValueChange={field.onChange}
                      options={(['shared', 'unique'] as const).map((value) => ({
                        value,
                        label: t(m.codeModes[value]),
                      }))}
                    />
                  )}
                />
              </Labeled>
            </div>
          </Section>

          <Section title={t(m.sections.code)}>
            {draft.code_mode === 'shared' && mode === 'create' ? (
              <Labeled id="voucher-code" label={t(m.form.code)} hint={t(m.form.codeHint)}>
                <div className="flex gap-2">
                  <Input
                    id="voucher-code"
                    className="num uppercase"
                    disabled={readOnly}
                    {...register('code', { pattern: /^[A-Za-z0-9_-]{4,64}$|^$/ })}
                  />
                  <Button
                    disabled={readOnly}
                    onClick={() => {
                      setValue('code', randomCode(), { shouldDirty: true });
                    }}
                  >
                    {t(m.form.generate)}
                  </Button>
                </div>
              </Labeled>
            ) : draft.code_mode === 'shared' && draft.code !== '' ? (
              <p className="num text-sm">{draft.code}</p>
            ) : (
              <p className="text-muted-fg text-sm">{t(m.form.manageCodes)}</p>
            )}
          </Section>

          <Section title={t(m.sections.channels)}>
            <Controller
              control={control}
              name="channel_ids"
              render={({ field }) => (
                <div
                  className="flex flex-wrap gap-4"
                  role="group"
                  aria-label={t(b.sections.channels)}
                >
                  {channels.map((channel) => (
                    <label key={channel.id} className="flex items-center gap-2 text-sm">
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
              )}
            />
            {valued ? (
              <div className="grid grid-cols-2 gap-4">
                <Labeled id="voucher-value-type" label={t(m.form.valueType)}>
                  <Controller
                    control={control}
                    name="reward_value_type"
                    render={({ field }) => (
                      <Select
                        id="voucher-value-type"
                        value={field.value}
                        disabled={readOnly}
                        onValueChange={field.onChange}
                        options={(['percentage', 'fixed'] as const).map((kind) => ({
                          value: kind,
                          label: t(b.rule.valueTypes[kind]),
                        }))}
                      />
                    )}
                  />
                </Labeled>
                {percentage ? (
                  <Labeled id="voucher-percent" label={t(m.form.percent)}>
                    <Input
                      id="voucher-percent"
                      className="num"
                      inputMode="decimal"
                      disabled={readOnly}
                      {...register('reward_value', {
                        setValueAs: (value: string) => decimal(value),
                      })}
                    />
                  </Labeled>
                ) : null}
              </div>
            ) : null}
            <Controller
              control={control}
              name="listings"
              render={({ field }) => (
                <div className="flex flex-col gap-3">
                  {selected.map((channel) => {
                    const listing = field.value[channel.id] ?? emptyListing();
                    const params = { channel: channel.name, currency: channel.currency };
                    const set = (patch: Partial<typeof listing>) => {
                      field.onChange({ ...field.value, [channel.id]: { ...listing, ...patch } });
                    };
                    return (
                      <div key={channel.id} className="grid grid-cols-3 gap-3">
                        {valued && !percentage ? (
                          <Labeled
                            id={`listing-value-${channel.id}`}
                            label={t(m.form.value, params)}
                          >
                            <Input
                              id={`listing-value-${channel.id}`}
                              className="num"
                              inputMode="decimal"
                              disabled={readOnly}
                              value={listing.reward_value}
                              onChange={(event) => {
                                set({ reward_value: decimal(event.target.value) });
                              }}
                            />
                          </Labeled>
                        ) : null}
                        {percentage ? (
                          <Labeled
                            id={`listing-cap-${channel.id}`}
                            label={t(m.form.maxDiscount, params)}
                          >
                            <Input
                              id={`listing-cap-${channel.id}`}
                              className="num"
                              inputMode="decimal"
                              disabled={readOnly}
                              value={listing.max_discount_amount}
                              onChange={(event) => {
                                set({ max_discount_amount: decimal(event.target.value) });
                              }}
                            />
                          </Labeled>
                        ) : null}
                        <Labeled
                          id={`listing-min-${channel.id}`}
                          label={t(m.form.minSpent, params)}
                        >
                          <Input
                            id={`listing-min-${channel.id}`}
                            className="num"
                            inputMode="decimal"
                            disabled={readOnly}
                            value={listing.min_spent_amount}
                            onChange={(event) => {
                              set({ min_spent_amount: decimal(event.target.value) });
                            }}
                          />
                        </Labeled>
                      </div>
                    );
                  })}
                </div>
              )}
            />
          </Section>

          {draft.type === 'specific_items' ? (
            <Section title={t(m.sections.appliesTo)}>
              <div className="grid grid-cols-2 gap-4">
                <Labeled id="voucher-item-application" label={t(m.form.itemApplication)}>
                  <Controller
                    control={control}
                    name="item_application"
                    render={({ field }) => (
                      <Select
                        id="voucher-item-application"
                        value={field.value}
                        disabled={readOnly}
                        onValueChange={field.onChange}
                        options={(['each_unit', 'eligible_subtotal', 'cheapest_unit'] as const).map(
                          (value) => ({
                            value,
                            label: t(m.form.itemApplications[value]),
                          }),
                        )}
                      />
                    )}
                  />
                </Labeled>
                {number('max_discounted_units', t(m.form.maxUnits))}
              </div>
              <Controller
                control={control}
                name="applicability"
                render={({ field }) => (
                  <ApplicabilityEditor
                    rows={field.value}
                    onChange={field.onChange}
                    client={client}
                    readOnly={readOnly}
                  />
                )}
              />
              <Controller
                control={control}
                name="applicability_predicate"
                render={({ field }) => (
                  <PredicateBuilder
                    kind="catalogue"
                    label={t(m.form.advanced)}
                    emptyLabel={t(b.predicate.empty)}
                    value={field.value}
                    onChange={field.onChange}
                    client={client}
                    channels={selected}
                    readOnly={readOnly}
                  />
                )}
              />
            </Section>
          ) : null}

          {draft.type === 'free_gift' ? (
            <Section title={t(m.sections.gift)}>
              <Controller
                control={control}
                name="gift_variants"
                render={({ field }) => (
                  <EntityPicker
                    label={t(m.form.gifts)}
                    multiple
                    disabled={readOnly}
                    value={field.value}
                    queryKey={['voucher-gift-variants']}
                    search={entitySearch(client, 'variant')}
                    onChange={(next) => {
                      field.onChange(next.map((item) => ({ id: item.id, label: item.label })));
                    }}
                  />
                )}
              />
              <Labeled id="voucher-gift-qty" label={t(m.form.giftQuantity)}>
                <Input
                  id="voucher-gift-qty"
                  className="num w-24"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('gift_quantity', { valueAsNumber: true, min: 1, max: 10 })}
                />
              </Labeled>
            </Section>
          ) : null}

          {draft.type === 'promotion' ? (
            <Section title={t(m.sections.promotion)}>
              <Controller
                control={control}
                name="promotion"
                render={({ field }) => (
                  <EntityPicker
                    label={t(m.form.promotion)}
                    disabled={readOnly}
                    value={field.value}
                    queryKey={['voucher-gated-promotions', client.environmentId]}
                    search={async (search) => {
                      const page = await callOperation(client, promotionList, {
                        first: 20,
                        search,
                        filter: { is_code_gated: { eq: true } },
                      });
                      return page.items.map((item) => ({ id: item.id, label: item.name }));
                    }}
                    onChange={(next) => {
                      field.onChange(next.map((item) => ({ id: item.id, label: item.label })));
                    }}
                  />
                )}
              />
            </Section>
          ) : null}

          {draft.type === 'shipping' ? (
            <Section title={t(m.sections.shipping)}>
              <Labeled id="voucher-countries" label={t(m.form.countries)}>
                <Input
                  id="voucher-countries"
                  className="num"
                  disabled={readOnly}
                  {...register('shipping_country_codes')}
                />
              </Labeled>
            </Section>
          ) : null}

          <Section title={t(m.sections.eligibility)}>
            {number('min_quantity', t(m.form.minQuantity))}
            <Controller
              control={control}
              name="eligible_groups"
              render={({ field }) => (
                <EntityPicker
                  label={t(m.form.groups)}
                  multiple
                  disabled={readOnly}
                  value={field.value}
                  queryKey={['voucher-customer-groups']}
                  search={entitySearch(client, 'customer_group')}
                  onChange={(next) => {
                    field.onChange(next.map((item) => ({ id: item.id, label: item.label })));
                  }}
                />
              )}
            />
            <Controller
              control={control}
              name="excluded_groups"
              render={({ field }) => (
                <EntityPicker
                  label={t(m.form.excludedGroups)}
                  multiple
                  disabled={readOnly}
                  value={field.value}
                  queryKey={['voucher-customer-groups']}
                  search={entitySearch(client, 'customer_group')}
                  onChange={(next) => {
                    field.onChange(next.map((item) => ({ id: item.id, label: item.label })));
                  }}
                />
              )}
            />
            <Toggle
              control={control}
              name="new_customers_only"
              label={t(m.form.newCustomers)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="requires_login"
              label={t(m.form.login)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="staff_only"
              label={t(m.form.staffOnly)}
              readOnly={readOnly}
            />
          </Section>

          <Section title={t(m.sections.limits)}>
            <div className="grid grid-cols-3 gap-4">
              {number('usage_limit', t(m.form.usageLimit))}
              <div className="flex flex-col gap-2">
                {number('max_uses_per_customer', t(m.form.perCustomer))}
                {readOnly ? null : (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setValue('max_uses_per_customer', '1', { shouldDirty: true });
                    }}
                  >
                    {t(m.form.oncePerCustomer)}
                  </Button>
                )}
              </div>
              {number('default_code_max_uses', t(m.form.perCode))}
            </div>
            <Controller
              control={control}
              name="budget_amounts"
              render={({ field }) => (
                <div className="grid grid-cols-2 gap-4">
                  {selected.map((channel) => (
                    <Labeled
                      key={channel.id}
                      id={`voucher-budget-${channel.id}`}
                      label={t(m.form.budget, {
                        channel: channel.name,
                        currency: channel.currency,
                      })}
                    >
                      <Input
                        id={`voucher-budget-${channel.id}`}
                        className="num"
                        inputMode="decimal"
                        disabled={readOnly}
                        value={field.value[channel.id] ?? ''}
                        onChange={(event) => {
                          field.onChange({
                            ...field.value,
                            [channel.id]: decimal(event.target.value),
                          });
                        }}
                      />
                    </Labeled>
                  ))}
                </div>
              )}
            />
          </Section>

          <Section title={t(m.sections.validity)}>
            <div className="grid grid-cols-2 gap-4">
              {(['starts_at', 'ends_at'] as const).map((name) => (
                <Controller
                  key={name}
                  control={control}
                  name={name}
                  render={({ field }) => (
                    <DateTimeInput
                      mode="datetime"
                      label={t(name === 'starts_at' ? m.form.starts : m.form.ends)}
                      value={field.value}
                      onChange={field.onChange}
                      timeZone={timeZone}
                      disabled={readOnly}
                    />
                  )}
                />
              ))}
            </div>
          </Section>

          <Section title={t(m.sections.combinations)}>
            <p className="text-sm font-medium">{t(m.form.canCombine)}</p>
            <Toggle
              control={control}
              name="combines_with_catalogue"
              label={t(m.form.combinesCatalogue)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="combines_with_line"
              label={t(m.form.combinesLine)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="combines_with_order_promotions"
              label={t(m.form.combinesOrder)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="combines_with_other_vouchers"
              label={t(m.form.combinesVouchers)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="combines_with_shipping"
              label={t(m.form.combinesShipping)}
              readOnly={readOnly}
            />
            <Toggle
              control={control}
              name="exclude_discounted_items"
              label={t(m.form.excludeDiscounted)}
              readOnly={readOnly}
            />
          </Section>

          {draft.code_mode === 'unique' ? (
            <Section title={t(m.sections.personal)}>
              <Toggle
                control={control}
                name="personal_enabled"
                label={t(m.sections.personal)}
                readOnly={readOnly}
                kind="switch"
              />
              {draft.personal_enabled ? (
                <div className="grid grid-cols-2 gap-4">
                  <Labeled id="voucher-personal-prefix" label={t(m.form.personalPrefix)}>
                    <Input
                      id="voucher-personal-prefix"
                      className="num uppercase"
                      maxLength={10}
                      disabled={readOnly}
                      {...register('personal_prefix')}
                    />
                  </Labeled>
                  <Labeled id="voucher-personal-length" label={t(m.form.personalLength)}>
                    <Input
                      id="voucher-personal-length"
                      className="num"
                      inputMode="numeric"
                      disabled={readOnly}
                      {...register('personal_length')}
                    />
                  </Labeled>
                  <Labeled id="voucher-personal-validity" label={t(m.form.personalValidity)}>
                    <Input
                      id="voucher-personal-validity"
                      className="num"
                      inputMode="numeric"
                      disabled={readOnly}
                      {...register('personal_validity_days')}
                    />
                  </Labeled>
                  <Labeled id="voucher-personal-max" label={t(m.form.personalMax)}>
                    <Input
                      id="voucher-personal-max"
                      className="num"
                      inputMode="numeric"
                      disabled={readOnly}
                      {...register('personal_max_codes')}
                    />
                  </Labeled>
                  <Toggle
                    control={control}
                    name="personal_reuse"
                    label={t(m.form.personalReuse)}
                    readOnly={readOnly}
                  />
                </div>
              ) : null}
              <Toggle
                control={control}
                name="show_in_customer_wallet"
                label={t(m.form.wallet)}
                readOnly={readOnly}
              />
            </Section>
          ) : null}
        </div>
        <aside className="flex flex-col gap-4 lg:sticky lg:top-16 lg:self-start">{aside}</aside>
      </div>
      {readOnly ? null : mode === 'create' || formState.isDirty ? (
        <div
          role="region"
          aria-label={t(m.form.actions)}
          className="bg-panel border-border sticky bottom-0 z-20 flex items-center justify-end gap-2 border-t px-4 py-3"
        >
          {mode === 'edit' ? (
            <Button
              disabled={formState.isSubmitting}
              onClick={() => {
                reset(initial);
              }}
            >
              {t(m.form.discard)}
            </Button>
          ) : null}
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {mode === 'create'
              ? t(formState.isSubmitting ? m.form.creating : m.form.create)
              : t(formState.isSubmitting ? m.form.saving : m.form.save)}
          </Button>
        </div>
      ) : null}
      <UnsavedChangesDialog guard={guard} />
    </form>
  );
}

const ENTITY_SEARCH: Record<ApplicabilityEntity, Parameters<typeof entitySearch>[1]> = {
  product: 'product',
  variant: 'variant',
  category: 'category',
  collection: 'collection',
  brand: 'brand',
  product_type: 'product_type',
  tag: 'tag',
};

/** Include and exclude lists by entity (F13 §12.4 "Applies to"). */
function ApplicabilityEditor({
  rows,
  onChange,
  client,
  readOnly,
}: {
  rows: ApplicabilityRow[];
  onChange: (rows: ApplicabilityRow[]) => void;
  client: Client;
  readOnly: boolean;
}) {
  const t = useT();
  const [entity, setEntity] = useState<ApplicabilityEntity>('product');
  const [mode, setMode] = useState<'include' | 'exclude'>('include');
  const kind = t(m.form.entities[entity]);
  return (
    <div className="flex flex-col gap-3">
      {readOnly ? null : (
        <div className="grid grid-cols-[10rem_8rem_minmax(0,1fr)] items-end gap-2">
          <Select
            aria-label={t(m.form.entity)}
            value={entity}
            onValueChange={(next) => {
              setEntity(next as ApplicabilityEntity);
            }}
            options={VOUCHER_APPLICABILITY_ENTITIES.map((value) => ({
              value,
              label: t(m.form.entities[value]),
            }))}
          />
          <Select
            aria-label={t(m.form.include)}
            value={mode}
            onValueChange={(next) => {
              setMode(next === 'exclude' ? 'exclude' : 'include');
            }}
            options={[
              { value: 'include', label: t(m.form.include) },
              { value: 'exclude', label: t(m.form.exclude) },
            ]}
          />
          <EntityPicker
            key={entity}
            label={t(m.form.pick, { kind })}
            value={[]}
            queryKey={['voucher-applicability', entity]}
            search={entitySearch(client, ENTITY_SEARCH[entity])}
            onChange={(next) => {
              const added = next[0];
              if (
                !added ||
                rows.some((row) => row.entity_type === entity && row.entity_id === added.id)
              )
                return;
              onChange([
                ...rows,
                {
                  mode,
                  entity_type: entity,
                  entity_id: added.id,
                  label: added.label,
                  include_descendants: entity === 'category',
                },
              ]);
            }}
          />
        </div>
      )}
      {rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.form.noApplicability)}</p>
      ) : (
        <ul className="flex flex-col gap-1 text-sm">
          {rows.map((row, index) => (
            <li key={`${row.entity_type}:${row.entity_id}`} className="flex items-center gap-2">
              <span className="text-muted-fg w-20 text-xs">
                {t(row.mode === 'include' ? m.form.include : m.form.exclude)}
              </span>
              <span className="text-muted-fg w-28 text-xs">
                {t(m.form.entities[row.entity_type])}
              </span>
              <span className="flex-1 truncate">{row.label}</span>
              {row.entity_type === 'category' ? (
                <label className="flex items-center gap-1.5 text-xs">
                  <Checkbox
                    checked={row.include_descendants}
                    disabled={readOnly}
                    onCheckedChange={(checked) => {
                      onChange(
                        rows.map((item, i) =>
                          i === index ? { ...item, include_descendants: checked } : item,
                        ),
                      );
                    }}
                  />
                  {t(m.form.descendants)}
                </label>
              ) : null}
              {readOnly ? null : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onChange(rows.filter((_, i) => i !== index));
                  }}
                >
                  {t(m.form.removeRow, { name: row.label })}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
