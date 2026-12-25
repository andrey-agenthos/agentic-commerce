import { callOperation } from '@commerce/api-client';
import {
  reviewSettingsPreviewAutoPublish,
  reviewSettingsUpdate,
  type ReviewSettings,
} from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import {
  Controller,
  useFieldArray,
  useForm,
  useWatch,
  type Control,
  type FieldPath,
  type UseFormRegister,
} from 'react-hook-form';
import { useFormat, useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  ErrorPanel,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { reviewSettingsQuery } from '../api/queries';
import { reviewsMessages as m } from '../lib/messages';
import { isConflict, problemMessage } from '../lib/problem';
import {
  BOOLEAN_FIELDS,
  LIST_OPS,
  NUMBER_FIELDS,
  RULE_FIELDS,
  RULE_OPS,
  reviewSettingsFormSchema,
  toFormValues,
  toPatch,
  wordCount,
  type ReviewSettingsFormValues,
} from '../lib/settings-form';

type Values = ReviewSettingsFormValues;
type BooleanName = {
  [K in keyof Values]: Values[K] extends boolean ? K : never;
}[keyof Values];
type NumberName = {
  [K in keyof Values]: Values[K] extends number ? K : never;
}[keyof Values];

const ERROR_MESSAGES: readonly MessageDescriptor[] = [
  m.settings.wordTooLong,
  m.settings.rules.invalidNumber,
];

/** A form error: our own message keys are translated, anything else is shown as is. */
function useErrorText() {
  const t = useT();
  return (message: string | undefined) => {
    if (message === undefined) return undefined;
    const own = ERROR_MESSAGES.find((descriptor) => descriptor.key === message);
    return own ? t(own) : message;
  };
}

/** §12.10 Settings → Reviews: one form over `review_settings.get` / `review_settings.update`. */
export function SettingsTab({
  environmentId,
  canConfigure,
}: {
  environmentId: string;
  canConfigure: boolean;
}) {
  const router = useRouter();
  const { api } = router.options.context;
  const settings = useQuery(reviewSettingsQuery(api, environmentId));
  if (settings.isPending) return null;
  if (settings.isError) {
    return (
      <ErrorPanel
        error={settings.error}
        onRetry={() => {
          void settings.refetch();
        }}
      />
    );
  }
  return (
    <SettingsForm
      key={settings.data.version}
      environmentId={environmentId}
      settings={settings.data}
      canConfigure={canConfigure}
    />
  );
}

function SettingsForm({
  environmentId,
  settings,
  canConfigure,
}: {
  environmentId: string;
  settings: ReviewSettings;
  canConfigure: boolean;
}) {
  const t = useT();
  const errorText = useErrorText();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const [problem, setProblem] = useState<string | null>(null);
  const { register, control, handleSubmit, formState } = useForm<Values>({
    resolver: zodResolver(reviewSettingsFormSchema),
    defaultValues: toFormValues(settings),
  });
  const conditions = useFieldArray({ control, name: 'conditions' });
  const [mode, customWords, allowWords] = useWatch({
    control,
    name: ['auto_publish_mode', 'custom_words', 'allow_words'],
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await callOperation({ ...api, environmentId }, reviewSettingsUpdate, {
        ...toPatch(values, settings),
        expected_version: settings.version,
      });
      show({ message: t(m.settings.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      setProblem(
        isConflict(error) ? t(m.settings.conflict) : (problemMessage(error) ?? t(m.failed)),
      );
    }
  });

  const toggle = (name: BooleanName) => (
    <SwitchField control={control} name={name} label={t(m.settings.field[name])} />
  );
  const number = (name: NumberName, step?: number) => (
    <NumberField
      register={register}
      name={name}
      label={t(m.settings.field[name])}
      step={step}
      error={errorText(formState.errors[name]?.message)}
    />
  );

  return (
    <form
      className="flex max-w-3xl flex-col gap-6"
      data-testid="review-settings"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {canConfigure ? null : <p className="text-muted-fg text-sm">{t(m.settings.readOnly)}</p>}
      <fieldset disabled={!canConfigure} className="flex flex-col gap-6">
        <Section title={t(m.settings.section.general)}>
          {toggle('reviews_enabled')}
          {toggle('allow_guest_reviews')}
          {toggle('require_verified_purchase')}
          {toggle('verified_requires_fulfillment')}
          {toggle('verified_excludes_refunded')}
        </Section>

        <Section title={t(m.settings.section.content)}>
          <div className="grid grid-cols-2 gap-3">
            {number('min_body_length')}
            {number('max_body_length')}
          </div>
          {toggle('require_title')}
          {toggle('allow_media')}
          {number('max_images')}
          {toggle('allow_video')}
          {number('max_video_seconds')}
        </Section>

        <Section title={t(m.settings.section.autoPublish)}>
          <Controller
            control={control}
            name="auto_publish_mode"
            render={({ field }) => (
              <RadioGroup
                aria-label={t(m.settings.field.auto_publish_mode)}
                value={field.value}
                onValueChange={field.onChange}
                disabled={!canConfigure}
              >
                {(['never', 'always', 'rules'] as const).map((value) => (
                  <label key={value} className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value={value} />
                    {t(m.settings.mode[value])}
                  </label>
                ))}
              </RadioGroup>
            )}
          />
          {mode === 'rules' ? (
            <div className="border-border flex flex-col gap-3 rounded border p-3">
              <label className="flex items-center gap-2 text-sm">
                {t(m.settings.rules.match)}
                <div className="w-56">
                  <Controller
                    control={control}
                    name="rules_match"
                    render={({ field }) => (
                      <Select
                        aria-label={t(m.settings.rules.match)}
                        disabled={!canConfigure}
                        value={field.value}
                        onValueChange={field.onChange}
                        options={[
                          { value: 'all', label: t(m.settings.rules.matchAll) },
                          { value: 'any', label: t(m.settings.rules.matchAny) },
                        ]}
                      />
                    )}
                  />
                </div>
              </label>
              {conditions.fields.length === 0 ? (
                <p className="text-muted-fg text-sm">{t(m.settings.rules.empty)}</p>
              ) : null}
              {conditions.fields.map((item, index) => (
                <ConditionRow
                  key={item.id}
                  index={index}
                  control={control}
                  register={register}
                  disabled={!canConfigure}
                  error={errorText(formState.errors.conditions?.[index]?.value?.message)}
                  onRemove={() => {
                    conditions.remove(index);
                  }}
                />
              ))}
              {canConfigure && conditions.fields.length < 20 ? (
                <div>
                  <Button
                    onClick={() => {
                      conditions.append({ field: 'rating', op: 'gte', value: '4' });
                    }}
                  >
                    {t(m.settings.rules.add)}
                  </Button>
                </div>
              ) : null}
              {toggle('always_hold_if_author_flagged')}
            </div>
          ) : null}
          <AutoPublishPreview environmentId={environmentId} settings={settings} control={control} />
        </Section>

        <Section title={t(m.settings.section.filters)}>
          {toggle('profanity_filter_enabled')}
          <label className="flex max-w-md flex-col gap-1 text-sm">
            {t(m.settings.field.profanity_action)}
            <Controller
              control={control}
              name="profanity_action"
              render={({ field }) => (
                <Select
                  aria-label={t(m.settings.field.profanity_action)}
                  disabled={!canConfigure}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={(['hold', 'reject', 'mask'] as const).map((value) => ({
                    value,
                    label: t(m.settings.profanityAction[value]),
                  }))}
                />
              )}
            />
          </label>
          <div className="grid gap-3 md:grid-cols-2">
            <WordsField
              label={t(m.settings.field.profanity_custom_words)}
              count={wordCount(customWords)}
              error={errorText(formState.errors.custom_words?.message)}
              {...register('custom_words')}
            />
            <WordsField
              label={t(m.settings.field.profanity_allow_words)}
              count={wordCount(allowWords)}
              error={errorText(formState.errors.allow_words?.message)}
              {...register('allow_words')}
            />
          </div>
          {toggle('spam_filter_enabled')}
          <div className="grid grid-cols-2 gap-3">
            {number('spam_hold_threshold', 0.05)}
            {number('spam_reject_threshold', 0.05)}
          </div>
          {toggle('external_moderation_enabled')}
          <p className="text-muted-fg text-xs">{t(m.settings.externalHint)}</p>
        </Section>

        <Section title={t(m.settings.section.reports)}>
          {number('report_auto_hide_threshold')}
        </Section>

        <Section title={t(m.settings.section.editing)}>
          {toggle('allow_author_edit')}
          {number('edit_window_days')}
        </Section>

        <Section title={t(m.settings.section.requests)}>
          {toggle('request_enabled')}
          <div className="grid grid-cols-2 gap-3">
            {number('request_delay_days')}
            {number('request_fallback_days_after_fulfilled')}
            {number('request_token_ttl_days')}
            {number('request_max_products')}
          </div>
        </Section>

        <Section title={t(m.settings.section.structuredData)}>
          {toggle('structured_data_enabled')}
          <div className="grid grid-cols-2 gap-3">
            {number('structured_data_min_reviews')}
            {number('structured_data_max_reviews')}
          </div>
        </Section>

        <Section title={t(m.settings.section.display)}>
          <label className="flex max-w-md flex-col gap-1 text-sm">
            {t(m.settings.field.display_name_format)}
            <Controller
              control={control}
              name="display_name_format"
              render={({ field }) => (
                <Select
                  aria-label={t(m.settings.field.display_name_format)}
                  disabled={!canConfigure}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={(
                    ['first_name_last_initial', 'first_name', 'full_name', 'anonymous'] as const
                  ).map((value) => ({ value, label: t(m.settings.nameFormat[value]) }))}
                />
              )}
            />
          </label>
          {number('bayesian_prior_weight')}
        </Section>
      </fieldset>
      {problem === null ? null : (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      )}
      {canConfigure ? (
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
            {t(m.settings.save)}
          </Button>
        </div>
      ) : null}
    </form>
  );
}

type Preview = Awaited<ReturnType<typeof previewAutoPublish>>;

/** The settings the dry-run reads, from the form as it stands (saved or not). */
async function previewAutoPublish(
  scoped: Parameters<typeof callOperation>[0],
  values: Values,
  settings: ReviewSettings,
) {
  const patch = toPatch(values, settings);
  return callOperation(scoped, reviewSettingsPreviewAutoPublish, {
    auto_publish_mode: patch.auto_publish_mode,
    auto_publish_rules: patch.auto_publish_rules,
    profanity_filter_enabled: patch.profanity_filter_enabled,
    profanity_custom_words: patch.profanity_custom_words,
    profanity_allow_words: patch.profanity_allow_words,
    profanity_action: patch.profanity_action,
    spam_filter_enabled: patch.spam_filter_enabled,
    spam_hold_threshold: patch.spam_hold_threshold,
    spam_reject_threshold: patch.spam_reject_threshold,
  });
}

/** §12.10 "Last 30 days: 82 % of reviews would be auto-published", a dry-run of the form. */
function AutoPublishPreview({
  environmentId,
  settings,
  control,
}: {
  environmentId: string;
  settings: ReviewSettings;
  control: Control<Values>;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const values = useWatch({ control });
  const [result, setResult] = useState<Preview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setProblem(null);
    const parsed = reviewSettingsFormSchema.safeParse(values);
    if (!parsed.success) {
      setResult(null);
      setProblem(t(m.settings.preview.invalid));
      return;
    }
    setRunning(true);
    try {
      setResult(await previewAutoPublish({ ...api, environmentId }, parsed.data, settings));
    } catch (error) {
      setResult(null);
      setProblem(problemMessage(error) ?? t(m.failed));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="auto-publish-preview">
      <div>
        <Button
          disabled={running}
          onClick={() => {
            void run();
          }}
        >
          {t(m.settings.preview.run)}
        </Button>
      </div>
      {problem ? <p className="text-danger text-sm">{problem}</p> : null}
      {result === null ? null : result.total === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.settings.preview.none, { days: result.days })}</p>
      ) : (
        <div className="text-sm" role="status">
          <p>
            {t(m.settings.preview.result, {
              days: result.days,
              share: format.percent(result.published / result.total),
              published: format.number(result.published),
              total: format.number(result.total),
              pending: format.number(result.pending),
              rejected: format.number(result.rejected),
            })}
          </p>
          <p className="text-muted-fg">
            {t(m.settings.preview.changed, { count: result.changed })}
            {result.truncated ? ` ${t(m.settings.preview.truncated)}` : null}
          </p>
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function SwitchField({
  control,
  name,
  label,
}: {
  control: Control<Values>;
  name: BooleanName;
  label: string;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={field.value} onCheckedChange={field.onChange} aria-label={label} />
          {label}
        </label>
      )}
    />
  );
}

function NumberField({
  register,
  name,
  label,
  step,
  error,
}: {
  register: UseFormRegister<Values>;
  name: NumberName;
  label: string;
  step?: number | undefined;
  error: string | undefined;
}) {
  const id = `review-settings-${name}`;
  return (
    <div className="flex max-w-xs flex-col gap-1 text-sm">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type="number"
        step={step ?? 1}
        aria-invalid={error ? true : undefined}
        {...register(name, { valueAsNumber: true })}
      />
      {error ? (
        <p role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function WordsField({
  label,
  count,
  error,
  ...field
}: {
  label: string;
  count: number;
  error: string | undefined;
} & ReturnType<UseFormRegister<Values>>) {
  const t = useT();
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="flex justify-between">
        {label}
        <span className="text-muted-fg num text-xs">{t(m.settings.wordCount, { count })}</span>
      </span>
      <Textarea rows={6} aria-invalid={error ? true : undefined} {...field} />
      {error ? (
        <span role="alert" className="text-bad-fg text-xs">
          {error}
        </span>
      ) : null}
    </label>
  );
}

function ConditionRow({
  index,
  control,
  register,
  disabled,
  error,
  onRemove,
}: {
  index: number;
  control: Control<Values>;
  register: UseFormRegister<Values>;
  disabled: boolean;
  error: string | undefined;
  onRemove: () => void;
}) {
  const t = useT();
  const field = useWatch({ control, name: `conditions.${index}.field` });
  const op = useWatch({ control, name: `conditions.${index}.op` });
  const valueName: FieldPath<Values> = `conditions.${index}.value`;
  const isBoolean = BOOLEAN_FIELDS.includes(field);
  // Booleans compare with is / is not; numbers also order; text values match or are listed.
  const ops = RULE_OPS.filter((value) =>
    isBoolean
      ? value === 'eq' || value === 'neq'
      : NUMBER_FIELDS.includes(field)
        ? true
        : value === 'eq' || value === 'neq' || LIST_OPS.includes(value),
  );
  return (
    <div className="flex flex-wrap items-start gap-2" data-testid="rule-condition">
      <div className="w-56">
        <Controller
          control={control}
          name={`conditions.${index}.field`}
          render={({ field: bound }) => (
            <Select
              aria-label={t(m.settings.rules.field)}
              disabled={disabled}
              value={bound.value}
              onValueChange={bound.onChange}
              options={RULE_FIELDS.map((value) => ({ value, label: t(m.ruleField[value]) }))}
            />
          )}
        />
      </div>
      <div className="w-40">
        <Controller
          control={control}
          name={`conditions.${index}.op`}
          render={({ field: bound }) => (
            <Select
              aria-label={t(m.settings.rules.op)}
              disabled={disabled}
              value={ops.includes(bound.value) ? bound.value : ''}
              onValueChange={bound.onChange}
              options={ops.map((value) => ({ value, label: t(m.ruleOp[value]) }))}
            />
          )}
        />
      </div>
      <div className="flex w-48 flex-col gap-1">
        {isBoolean ? (
          <Controller
            control={control}
            name={valueName}
            render={({ field: bound }) => (
              <Select
                aria-label={t(m.settings.rules.value)}
                disabled={disabled}
                value={bound.value === 'true' ? 'true' : 'false'}
                onValueChange={bound.onChange}
                options={[
                  { value: 'true', label: t(m.yes) },
                  { value: 'false', label: t(m.no) },
                ]}
              />
            )}
          />
        ) : (
          <Input
            aria-label={t(m.settings.rules.value)}
            aria-invalid={error ? true : undefined}
            {...register(valueName)}
          />
        )}
        {LIST_OPS.includes(op) ? (
          <span className="text-muted-fg text-xs">{t(m.settings.rules.listHint)}</span>
        ) : null}
        {error ? (
          <span role="alert" className="text-bad-fg text-xs">
            {error}
          </span>
        ) : null}
      </div>
      {disabled ? null : (
        <Button variant="ghost" onClick={onRemove}>
          {t(m.settings.rules.remove)}
        </Button>
      )}
    </div>
  );
}
