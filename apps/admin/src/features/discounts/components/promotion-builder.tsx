import type { ReactNode } from 'react';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import { UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker, RichTextEditor } from '../../../shared/inputs';
import { Button, Checkbox, Input, RadioGroup, RadioGroupItem, Switch } from '../../../shared/ui';
import { entitySearch, type Client } from '../api/search';
import { newRule, type PromotionDraft } from '../lib/builder';
import { builderMessages as m } from '../lib/builder-messages';
import { MAX_RULES } from '../lib/limits';
import { discountsMessages } from '../lib/messages';
import { PredicateBuilder, type ChannelRef } from './predicate-builder';
import { PromotionSummary } from './promotion-summary';
import { RuleEditor } from './rule-editor';

type Props = {
  initial: PromotionDraft;
  mode: 'create' | 'edit';
  readOnly?: boolean;
  /** Every channel of the environment; the promotion selects some. */
  channels: readonly ChannelRef[];
  client: Client;
  timeZone: string;
  onSubmit: (draft: PromotionDraft) => Promise<void>;
  /** Usage, matches and other read-only facts of a saved promotion, under the summary. */
  aside?: ReactNode;
  /** Shown above the form (live banner, conflict). */
  banner?: ReactNode;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="border-border bg-bg flex flex-col gap-4 rounded-md border p-4"
    >
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Labeled({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

const CHECKS = [
  ['combines_with_catalogue', 'catalogue'],
  ['combines_with_line', 'line'],
  ['combines_with_order', 'order'],
  ['combines_with_voucher', 'voucher'],
  ['combines_with_shipping', 'shipping'],
] as const;

/**
 * The promotion builder of F13 §12.2: Basics, Channels, rules (conditions and per-channel reward),
 * Eligibility, Schedule, Limits and budget, Combinations, Storefront display, and the sticky
 * Summary panel with the readiness issues activation would report.
 */
export function PromotionBuilder({
  initial,
  mode,
  readOnly = false,
  channels,
  client,
  timeZone,
  onSubmit,
  aside,
  banner,
}: Props) {
  const t = useT();
  const form = useForm<PromotionDraft>({ defaultValues: initial });
  const { control, register, formState, handleSubmit, reset } = form;
  const draft = useWatch({ control }) as PromotionDraft;
  const guard = useUnsavedGuard(formState.isDirty && !formState.isSubmitting && !readOnly);
  const selected = channels.filter((channel) => draft.channel_ids.includes(channel.id));
  const c = control;

  const submit = handleSubmit(async (values) => {
    await onSubmit(values);
  });

  return (
    <form
      className="flex flex-col gap-4"
      aria-label={t(discountsMessages.form.name)}
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {banner}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Section title={t(m.sections.basics)}>
            <Labeled id="promotion-name" label={t(m.basics.name)}>
              <Input
                id="promotion-name"
                disabled={readOnly}
                aria-invalid={formState.errors.name ? true : undefined}
                {...register('name', { required: t(m.basics.nameRequired), maxLength: 250 })}
              />
              {formState.errors.name ? (
                <p role="alert" className="text-bad-fg text-xs">
                  {formState.errors.name.message}
                </p>
              ) : null}
            </Labeled>
            <div className="grid grid-cols-2 gap-4">
              <Labeled id="promotion-label" label={t(m.basics.label)} hint={t(m.basics.labelHint)}>
                <Input
                  id="promotion-label"
                  disabled={readOnly}
                  maxLength={60}
                  {...register('storefront_label')}
                />
              </Labeled>
              <Labeled id="promotion-type" label={t(m.basics.type)}>
                <p id="promotion-type" className="flex h-8 items-center text-sm">
                  {t(discountsMessages.types[draft.type])}
                </p>
              </Labeled>
              <Labeled id="promotion-priority" label={t(m.basics.priority)}>
                <Input
                  id="promotion-priority"
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  {...register('priority', { valueAsNumber: true, min: 0, max: 1000 })}
                />
              </Labeled>
              <Labeled id="promotion-ref" label={t(m.basics.externalReference)}>
                <Input
                  id="promotion-ref"
                  className="num"
                  disabled={readOnly}
                  {...register('external_reference')}
                />
              </Labeled>
            </div>
            <Controller
              control={c}
              name="description"
              render={({ field }) => (
                <RichTextEditor
                  label={t(m.basics.description)}
                  value={field.value ?? null}
                  readOnly={readOnly}
                  maxBytes={20 * 1024}
                  onChange={field.onChange}
                />
              )}
            />
          </Section>

          <Section title={t(m.sections.channels)}>
            <p className="text-muted-fg text-xs">{t(m.channels.hint)}</p>
            {channels.length === 0 ? <p className="text-sm">{t(m.channels.none)}</p> : null}
            <Controller
              control={c}
              name="channel_ids"
              render={({ field }) => (
                <div
                  className="flex flex-wrap gap-4"
                  role="group"
                  aria-label={t(m.sections.channels)}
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
                      <span className="text-muted-fg num text-xs">{channel.currency}</span>
                    </label>
                  ))}
                </div>
              )}
            />
          </Section>

          <Section title={t(m.sections.rules)}>
            <Controller
              control={c}
              name="rules"
              render={({ field }) => (
                <div className="flex flex-col gap-4">
                  {field.value.map((rule, index) => (
                    <RuleEditor
                      key={rule.id ?? `new-${String(index)}`}
                      type={draft.type}
                      rule={rule}
                      index={index}
                      channels={selected}
                      client={client}
                      readOnly={readOnly}
                      onChange={(next) => {
                        field.onChange(field.value.map((item, i) => (i === index ? next : item)));
                      }}
                      onRemove={
                        field.value.length > 1
                          ? () => {
                              field.onChange(field.value.filter((_, i) => i !== index));
                            }
                          : undefined
                      }
                    />
                  ))}
                  {draft.type === 'catalogue' && !readOnly && field.value.length < MAX_RULES ? (
                    <div>
                      <Button
                        onClick={() => {
                          field.onChange([...field.value, newRule('catalogue')]);
                        }}
                      >
                        {t(m.rule.add)}
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            />
          </Section>

          <EligibilitySection control={c} draft={draft} client={client} readOnly={readOnly} />

          <Section title={t(m.sections.schedule)}>
            <div className="grid grid-cols-2 gap-4">
              <Controller
                control={c}
                name="starts_at"
                render={({ field }) => (
                  <div className="flex flex-col gap-1">
                    <DateTimeInput
                      mode="datetime"
                      label={t(m.schedule.starts)}
                      value={field.value}
                      onChange={field.onChange}
                      timeZone={timeZone}
                      disabled={readOnly}
                    />
                    <p className="text-muted-fg text-xs">{t(m.schedule.startsHint)}</p>
                  </div>
                )}
              />
              <Controller
                control={c}
                name="ends_at"
                render={({ field }) => (
                  <div className="flex flex-col gap-1">
                    <DateTimeInput
                      mode="datetime"
                      label={t(m.schedule.ends)}
                      value={field.value}
                      onChange={field.onChange}
                      timeZone={timeZone}
                      disabled={readOnly}
                    />
                    <p className="text-muted-fg text-xs">{t(m.schedule.endsHint)}</p>
                  </div>
                )}
              />
            </div>
          </Section>

          <Section title={t(m.sections.limits)}>
            <div className="grid grid-cols-3 gap-4">
              {(
                [
                  ['max_redemptions', m.limits.total],
                  ['max_redemptions_per_customer', m.limits.perCustomer],
                  ['max_applications_per_order', m.limits.perOrder],
                ] as const
              ).map(([name, label]) => (
                <Labeled key={name} id={`promotion-${name}`} label={t(label)}>
                  <Input
                    id={`promotion-${name}`}
                    className="num"
                    inputMode="numeric"
                    disabled={readOnly}
                    {...register(name, { pattern: /^\d*$/ })}
                  />
                </Labeled>
              ))}
            </div>
            <Controller
              control={c}
              name="budget_amounts"
              render={({ field }) => (
                <div className="grid grid-cols-2 gap-4">
                  {selected.map((channel) => (
                    <Labeled
                      key={channel.id}
                      id={`budget-${channel.id}`}
                      label={t(m.limits.budget, {
                        channel: channel.name,
                        currency: channel.currency,
                      })}
                    >
                      <Input
                        id={`budget-${channel.id}`}
                        className="num"
                        inputMode="decimal"
                        disabled={readOnly}
                        value={field.value[channel.id] ?? ''}
                        onChange={(event) => {
                          field.onChange({
                            ...field.value,
                            [channel.id]: event.target.value.replace(',', '.'),
                          });
                        }}
                      />
                    </Labeled>
                  ))}
                </div>
              )}
            />
            <Controller
              control={c}
              name="budget_overflow"
              render={({ field }) => (
                <div className="flex flex-col gap-2">
                  <p className="text-sm font-medium">{t(m.limits.overflow)}</p>
                  <RadioGroup
                    value={field.value}
                    disabled={readOnly}
                    aria-label={t(m.limits.overflow)}
                    onValueChange={field.onChange}
                  >
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="cap" />
                      {t(m.limits.cap)}
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="skip" />
                      {t(m.limits.skip)}
                    </label>
                  </RadioGroup>
                </div>
              )}
            />
          </Section>

          <Section title={t(m.sections.combinations)}>
            <SwitchRow
              control={c}
              name="is_exclusive"
              label={t(m.combinations.exclusive)}
              readOnly={readOnly}
            />
            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium">{t(m.combinations.canCombine)}</p>
              {CHECKS.map(([name, key]) => (
                <CheckRow
                  key={name}
                  control={c}
                  name={name}
                  label={t(m.combinations[key])}
                  readOnly={readOnly || draft.is_exclusive}
                />
              ))}
            </div>
            <CheckRow
              control={c}
              name="exclude_discounted_items"
              label={t(m.combinations.excludeDiscounted)}
              readOnly={readOnly}
            />
            <CheckRow
              control={c}
              name="exclude_price_list_items"
              label={t(m.combinations.excludePriceLists)}
              readOnly={readOnly}
            />
            <Controller
              control={c}
              name="exclude_predicate"
              render={({ field }) => (
                <PredicateBuilder
                  kind="catalogue"
                  label={t(m.combinations.excludeProducts)}
                  emptyLabel={t(m.predicate.empty)}
                  value={field.value}
                  onChange={field.onChange}
                  client={client}
                  channels={selected}
                  readOnly={readOnly}
                />
              )}
            />
          </Section>

          <Section title={t(m.sections.display)}>
            <SwitchRow
              control={c}
              name="show_on_storefront"
              label={t(m.display.show)}
              readOnly={readOnly}
            />
            <SwitchRow
              control={c}
              name="near_miss_enabled"
              label={t(m.display.hints)}
              readOnly={readOnly}
            />
            <Labeled
              id="promotion-hint"
              label={t(m.display.hintTemplate)}
              hint={t(m.display.hintTemplateHint)}
            >
              <Input
                id="promotion-hint"
                maxLength={200}
                disabled={readOnly}
                {...register('near_miss_template')}
              />
            </Labeled>
          </Section>
        </div>
        <aside className="flex flex-col gap-4 lg:sticky lg:top-4 lg:self-start">
          <PromotionSummary draft={draft} channels={channels} />
          {aside}
        </aside>
      </div>
      {readOnly ? null : mode === 'create' || formState.isDirty ? (
        <div
          role="region"
          aria-label={t(m.actions.bar)}
          className="bg-panel border-border sticky bottom-0 z-20 flex items-center justify-end gap-2 border-t px-4 py-3"
        >
          {mode === 'edit' ? (
            <Button
              disabled={formState.isSubmitting}
              onClick={() => {
                reset(initial);
              }}
            >
              {t(m.actions.discard)}
            </Button>
          ) : null}
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {mode === 'create'
              ? t(formState.isSubmitting ? m.actions.creating : m.actions.create)
              : t(formState.isSubmitting ? m.actions.saving : m.actions.save)}
          </Button>
        </div>
      ) : null}
      <UnsavedChangesDialog guard={guard} />
    </form>
  );
}

type BooleanField =
  | 'is_exclusive'
  | 'show_on_storefront'
  | 'near_miss_enabled'
  | 'exclude_discounted_items'
  | 'exclude_price_list_items'
  | 'first_order_only'
  | 'requires_login'
  | 'is_code_gated'
  | (typeof CHECKS)[number][0];

function SwitchRow({
  control,
  name,
  label,
  readOnly,
}: {
  control: Control<PromotionDraft>;
  name: BooleanField;
  label: string;
  readOnly: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          {label}
        </label>
      )}
    />
  );
}

function CheckRow({
  control,
  name,
  label,
  readOnly,
}: {
  control: Control<PromotionDraft>;
  name: BooleanField;
  label: string;
  readOnly: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={field.value} disabled={readOnly} onCheckedChange={field.onChange} />
          {label}
        </label>
      )}
    />
  );
}

function EligibilitySection({
  control,
  draft,
  client,
  readOnly,
}: {
  control: Control<PromotionDraft>;
  draft: PromotionDraft;
  client: Client;
  readOnly: boolean;
}) {
  const t = useT();
  const search = entitySearch(client, 'customer_group');
  return (
    <Section title={t(m.sections.eligibility)}>
      <Controller
        control={control}
        name="eligibility"
        render={({ field }) => (
          <RadioGroup
            value={field.value}
            disabled={readOnly}
            aria-label={t(m.sections.eligibility)}
            onValueChange={field.onChange}
            className="flex-row gap-6"
          >
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="everyone" />
              {t(m.eligibility.everyone)}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="specific" />
              {t(m.eligibility.specific)}
            </label>
          </RadioGroup>
        )}
      />
      {draft.eligibility === 'specific' ? (
        <div className="flex flex-col gap-3">
          <Controller
            control={control}
            name="eligible_groups"
            render={({ field }) => (
              <EntityPicker
                label={t(m.eligibility.groups)}
                multiple
                disabled={readOnly}
                value={field.value}
                queryKey={['promotion-customer-groups']}
                search={search}
                onChange={(next) => {
                  field.onChange(next.map((option) => ({ id: option.id, label: option.label })));
                }}
              />
            )}
          />
          <Controller
            control={control}
            name="excluded_groups"
            render={({ field }) => (
              <EntityPicker
                label={t(m.eligibility.excluded)}
                multiple
                disabled={readOnly}
                value={field.value}
                queryKey={['promotion-customer-groups']}
                search={search}
                onChange={(next) => {
                  field.onChange(next.map((option) => ({ id: option.id, label: option.label })));
                }}
              />
            )}
          />
          <CheckRow
            control={control}
            name="first_order_only"
            label={t(m.eligibility.firstOrder)}
            readOnly={readOnly}
          />
          <CheckRow
            control={control}
            name="requires_login"
            label={t(m.eligibility.login)}
            readOnly={readOnly}
          />
        </div>
      ) : null}
      <SwitchRow
        control={control}
        name="is_code_gated"
        label={t(m.eligibility.codeGated)}
        readOnly={readOnly}
      />
      <p className="text-muted-fg text-xs">{t(m.eligibility.codeGatedHint)}</p>
    </Section>
  );
}
