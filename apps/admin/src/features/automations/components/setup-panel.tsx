import type { MessageDescriptor } from '@commerce/messages';
import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  defaultRecipeSettings,
  journeyCreateFromRecipe,
  journeyPublish,
  journeyRecipeSettingsUpdate,
  RECIPE_EMAILS,
  RECIPE_SETTINGS_SCHEMAS,
  type AnyRecipeSettings,
  type RecipeEmail,
  type RecipeKey,
  type RecipeState,
} from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch, type Resolver } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, Switch, useToast } from '../../../shared/ui';
import { discountsQuery, emailsQuery } from '../api/queries';
import { canvasMessages as c } from '../lib/canvas-messages';
import { failureOf, problemText, type Problem } from '../lib/errors';
import { environmentParams } from '../lib/params';
import { automationsMessages } from '../lib/messages';
import { recipeEmailNames, recipeNames, setupMessages as m } from '../lib/setup-messages';
import type { AutomationPermissions } from './automations-tab';
import { RecipePreview } from './recipe-preview';

type Values = Record<string, number | boolean | string | null>;
type NumberField = {
  name: string;
  label: MessageDescriptor;
  hint?: MessageDescriptor;
  locked?: boolean;
};

export type SetupPermissions = AutomationPermissions & {
  discounts: boolean;
  checkoutSettings: boolean;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  recipe: RecipeKey;
  permissions: SetupPermissions;
  state: RecipeState;
  /** The answers that are not saved yet, for the canvas to draw; null when there is none. */
  onPreview: (settings: AnyRecipeSettings | null) => void;
  onSaved: (journeyId: string) => void;
};

function timingFields(recipe: RecipeKey, permissions: SetupPermissions): NumberField[] {
  switch (recipe) {
    case 'abandoned_cart':
      return [
        {
          name: 'first_wait_minutes',
          label: m.firstWait,
          hint: permissions.checkoutSettings ? m.firstWaitHint : m.firstWaitLocked,
          locked: !permissions.checkoutSettings,
        },
        { name: 'second_wait_days', label: m.secondWait },
        { name: 'third_wait_days', label: m.thirdWait },
      ];
    case 'welcome_series':
      return [{ name: 'second_wait_days', label: m.welcomeWait }];
    case 'post_purchase_thank_you':
      return [{ name: 'wait_days', label: m.purchaseWait }];
    case 'win_back':
      return [
        { name: 'lapsed_days', label: m.lapsed },
        { name: 'wait_days', label: m.winBackWait },
      ];
  }
}

/**
 * F19 §8.15.0: one short form in the panel beside the canvas, what customers get, then *Turn on*.
 * Nothing exists until it is saved or turned on.
 */
export function SetupPanel({
  client,
  environmentId,
  recipe,
  permissions,
  state,
  onPreview,
  onSaved,
}: Props) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const params = useParams({ strict: false, select: environmentParams });
  const [problems, setProblems] = useState<Problem[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const { journey } = state;
  const locked = journey?.recipe_detached === true;
  // The stored record has no order; the recipe lists its emails as customers get them.
  const savedEmails = (RECIPE_EMAILS[recipe] as readonly RecipeEmail[]).flatMap((email) => {
    const id = state.templates[email];
    return id === undefined ? [] : [{ email, id }];
  });
  const defaults = (state.settings ?? defaultRecipeSettings(recipe)) as Values;
  const {
    control,
    register,
    handleSubmit,
    reset,
    formState: { errors, isDirty },
  } = useForm<Values>({
    defaultValues: defaults,
    resolver: zodResolver(RECIPE_SETTINGS_SCHEMAS[recipe]) as unknown as Resolver<Values>,
  });
  const watched = useWatch({ control });
  const parsed = RECIPE_SETTINGS_SCHEMAS[recipe].safeParse(watched);
  // A saved automation is drawn as saved until an answer changes; a new one from the answers.
  const preview = parsed.success && (journey === null || isDirty) ? parsed.data : null;
  const signature = preview === null ? '' : JSON.stringify(preview);
  // The canvas is beside the form, not inside it: it is told when the answers change.
  useEffect(() => {
    onPreview(preview);
    return () => {
      onPreview(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature is the answers
  }, [signature]);
  // A saved email goes by its own name, as on the cards: the merchant may have renamed it.
  const emails = useQuery({ ...emailsQuery(client, environmentId), enabled: journey !== null });
  const discounted = 'discount' in defaults && watched['discount'] === true;
  const discounts = useQuery({
    ...discountsQuery(client, environmentId),
    enabled: discounted && permissions.discounts,
  });

  const submit = useMutation({
    mutationFn: async ({ values, turnOn }: { values: Values; turnOn: boolean }) => {
      const target = { ...client, environmentId };
      const saved = journey
        ? await callOperation(target, journeyRecipeSettingsUpdate, {
            id: journey.id,
            settings: values,
          })
        : await callOperation(target, journeyCreateFromRecipe, {
            recipe_key: recipe,
            name: t(recipeNames[recipe]),
            settings: values,
          });
      if (turnOn) await callOperation(target, journeyPublish, { id: saved.id });
      return saved.id;
    },
    onSuccess: (id, { values, turnOn }) => {
      reset(values);
      toast.show({ message: t(turnOn ? m.on : m.saved) });
      onSaved(id);
    },
    onError: (error) => {
      const found = failureOf(error);
      setProblems(found.problems);
      const needed = found.missing.includes('channel')
        ? m.missingChannel
        : found.missing.includes('topic')
          ? m.missingTopic
          : null;
      setFailure(needed ? t(needed) : (found.message ?? t(automationsMessages.failed)));
    },
    // A failed publish still leaves the saved draft behind.
    onSettled: () => queryClient.invalidateQueries(),
  });
  const send = (turnOn: boolean) => {
    setProblems([]);
    setFailure(null);
    void handleSubmit((values) => {
      submit.mutate({ values, turnOn });
    })();
  };
  const running = journey?.status === 'active' || journey?.status === 'paused';

  const number = ({ name, label, hint, locked: fixed }: NumberField): ReactNode => (
    <label key={name} className="flex flex-col gap-1 text-sm">
      {t(label)}
      <Input
        type="number"
        inputMode="numeric"
        className="num max-w-40"
        readOnly={fixed === true}
        aria-invalid={errors[name] ? true : undefined}
        {...register(name, { valueAsNumber: true })}
      />
      {hint ? <span className="text-muted-fg text-xs">{t(hint)}</span> : null}
      {errors[name] ? <span className="text-bad-fg text-xs">{t(m.invalid)}</span> : null}
    </label>
  );

  return (
    <div className="flex flex-col gap-6">
      <form
        aria-label={t(recipeNames[recipe])}
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          send(true);
        }}
      >
        <h2 className="text-sm font-semibold">{t(c.setupTab)}</h2>
        {isDirty && journey !== null ? (
          <p role="status" className="text-warn-fg text-sm">
            {t(c.previewChanges)}
          </p>
        ) : null}
        {journey === null ? <p className="text-muted-fg text-sm">{t(c.previewOnly)}</p> : null}
        {locked ? <p className="text-muted-fg text-sm">{t(m.detached)}</p> : null}
        {recipe === 'post_purchase_thank_you' ? (
          <p className="text-muted-fg text-sm">{t(m.deliveryNote)}</p>
        ) : null}
        <fieldset disabled={locked} className="flex flex-col gap-3">
          <legend className="pb-2 text-sm font-semibold">{t(m.timing)}</legend>
          {timingFields(recipe, permissions).map(number)}
          {recipe === 'win_back' ? (
            <Toggle control={control} name="include_current" label={t(m.includeCurrent)} />
          ) : null}
        </fieldset>
        {'discount' in defaults ? (
          <fieldset disabled={locked} className="flex flex-col gap-3">
            <legend className="pb-2 text-sm font-semibold">{t(m.discountSection)}</legend>
            <Toggle control={control} name="discount" label={t(m.giveDiscount)} />
            {discounted ? (
              <>
                {permissions.discounts ? (
                  <div className="flex max-w-80 flex-col gap-1 text-sm">
                    <span>{t(m.discount)}</span>
                    <Controller
                      control={control}
                      name="voucher_id"
                      render={({ field }) => (
                        <Select
                          aria-label={t(m.discount)}
                          value={typeof field.value === 'string' ? field.value : ''}
                          onValueChange={(value) => {
                            field.onChange(value === '' ? null : value);
                          }}
                          options={[
                            { value: '', label: t(m.newDiscount) },
                            ...(discounts.data?.items ?? [])
                              .filter(
                                (item) =>
                                  item.status === 'active' && item.personal_code_settings !== null,
                              )
                              .map((item) => ({ value: item.id, label: item.name })),
                          ]}
                        />
                      )}
                    />
                  </div>
                ) : null}
                {(watched['voucher_id'] ?? null) === null
                  ? number({ name: 'discount_percent', label: m.percent })
                  : null}
                {number({ name: 'validity_days', label: m.validity })}
                {recipe === 'abandoned_cart'
                  ? number({ name: 'min_days_between_codes', label: m.between })
                  : null}
              </>
            ) : null}
          </fieldset>
        ) : null}

        {journey ? (
          <section aria-label={t(m.emails)} className="flex flex-col gap-1">
            <h3 className="text-sm font-semibold">{t(m.emails)}</h3>
            <ul className="flex flex-col">
              {savedEmails.map(({ email, id }) => (
                <li key={email} className="flex items-center justify-between gap-3 py-1 text-sm">
                  <span>
                    {emails.data?.items.find((item) => item.id === id)?.name ??
                      t(recipeEmailNames[email])}
                  </span>
                  <Link
                    to="/$orgSlug/$storeSlug/$envSlug/templates/$templateId"
                    params={{ ...params, templateId: id }}
                    className="underline underline-offset-4"
                  >
                    {t(m.editEmail)}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {failure !== null ? (
          <div role="alert" className="text-bad-fg flex flex-col gap-1 text-sm">
            {problems.length === 0 ? (
              <p>{failure}</p>
            ) : (
              <>
                <p className="font-medium">{t(m.problems)}</p>
                <ul className="list-disc pl-5">
                  {[...new Set(problems.map((problem) => problem.code))].map((code) => {
                    const text = problemText(code);
                    return <li key={code}>{text ? t(text) : failure}</li>;
                  })}
                </ul>
              </>
            )}
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {!locked && permissions.publish ? (
            <Button type="submit" variant="primary" disabled={submit.isPending}>
              {t(running ? m.update : m.turnOn)}
            </Button>
          ) : null}
          {!locked && !running ? (
            <Button
              disabled={submit.isPending}
              onClick={() => {
                send(false);
              }}
            >
              {t(m.save)}
            </Button>
          ) : null}
        </div>
      </form>
      {parsed.success ? <RecipePreview recipe={recipe} settings={parsed.data} /> : null}
    </div>
  );
}

function Toggle({
  control,
  name,
  label,
}: {
  control: ReturnType<typeof useForm<Values>>['control'];
  name: string;
  label: string;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={field.value === true} onCheckedChange={field.onChange} />
          {label}
        </label>
      )}
    />
  );
}
