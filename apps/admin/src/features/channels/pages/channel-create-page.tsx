import { ApiRequestError, callOperation, operationQueryOptions } from '@commerce/api-client';
import { channelCreate, channelSettingsDefaults } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { Button, Checkbox, Input, PageHeader } from '../../../shared/ui';
import { splitList } from '../lib/convert';
import { channelMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const STEPS = ['basics', 'market', 'fulfilment', 'payments', 'review'] as const;
type Step = (typeof STEPS)[number];

const TEMPLATES = ['online_store', 'b2b', 'marketplace', 'pos', 'mobile_app', 'other'] as const;
type Template = (typeof TEMPLATES)[number];

type Values = {
  template: Template;
  name: string;
  slug: string;
  code: string;
  color: string;
  currency_code: string;
  countries: string;
  default_country: string;
  locales: string;
  default_locale: string;
  warehouse_ids: string;
  shipping_zone_ids: string;
  payment_method_ids: string;
  storefront_base_url: string;
  activate: boolean;
};

const EMPTY: Values = {
  template: 'online_store',
  name: '',
  slug: '',
  code: '',
  color: '',
  currency_code: '',
  countries: '',
  default_country: '',
  locales: '',
  default_locale: '',
  warehouse_ids: '',
  shipping_zone_ids: '',
  payment_method_ids: '',
  storefront_base_url: '',
  activate: false,
};

/** The step that shows a field an API error names (§12.9: "shows step + field with message"). */
function stepOf(field: string): Step {
  if (/^(name|slug|code|color|channel_type)/.test(field)) return 'basics';
  if (/^(currency_code|countries|default_country|locales|default_locale)/.test(field)) {
    return 'market';
  }
  if (/^(warehouse_ids|shipping_zone_ids)/.test(field)) return 'fulfilment';
  if (/^(settings_overrides|payment_method_ids)/.test(field)) return 'payments';
  return 'review';
}

const STEP_LABEL: Record<Step, MessageDescriptor> = m.wizard.steps;

function nullable(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** The create wizard of F05 §12.9; step 5 (copy listings) arrives with F05.5. */
export function ChannelCreatePage() {
  const t = useT();
  const router = useRouter();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [step, setStep] = useState<Step>('basics');
  const [problem, setProblem] = useState<{ step: Step; message: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { register, control, setValue, getValues, setError, clearErrors, formState } =
    useForm<Values>({ defaultValues: EMPTY });
  const values = useWatch({ control }) as Values;

  const defaults = useQuery(
    operationQueryOptions(client, channelSettingsDefaults, {
      channel_type: values.template === 'other' ? 'other' : values.template,
      ...(values.default_country ? { default_country: values.default_country } : {}),
    }),
  );
  const providers = defaults.data?.providers ?? [];
  const assignments = defaults.data?.assignments;

  const index = STEPS.indexOf(step);

  const requireFields = (names: (keyof Values)[]): boolean => {
    let ok = true;
    for (const name of names) {
      if (String(getValues(name)).trim() === '') {
        setError(name, {
          type: 'required',
          message: t(m.wizard.required),
        });
        ok = false;
      }
    }
    return ok;
  };

  const next = () => {
    clearErrors();
    if (step === 'basics' && !requireFields(['name'])) return;
    if (step === 'market' && !requireFields(['currency_code', 'countries'])) return;
    setStep(STEPS[Math.min(index + 1, STEPS.length - 1)] ?? 'review');
  };

  const submit = async () => {
    setProblem(null);
    setSubmitting(true);
    const v = getValues();
    const locales = splitList(v.locales);
    const ids = (text: string) => splitList(text);
    try {
      const created = await callOperation(client, channelCreate, {
        name: v.name.trim(),
        channel_type: v.template === 'other' ? 'other' : v.template,
        currency_code: v.currency_code.trim().toUpperCase(),
        countries: splitList(v.countries.toUpperCase()),
        ...(nullable(v.slug) ? { slug: v.slug.trim() } : {}),
        ...(nullable(v.code) ? { code: v.code.trim() } : {}),
        ...(nullable(v.color) ? { color: v.color.trim() } : {}),
        ...(nullable(v.default_country) ? { default_country: v.default_country.trim() } : {}),
        ...(locales.length > 0 ? { locales } : {}),
        ...(nullable(v.default_locale) ? { default_locale: v.default_locale.trim() } : {}),
        ...(ids(v.warehouse_ids).length > 0 ? { warehouse_ids: ids(v.warehouse_ids) } : {}),
        ...(ids(v.shipping_zone_ids).length > 0
          ? { shipping_zone_ids: ids(v.shipping_zone_ids) }
          : {}),
        ...(ids(v.payment_method_ids).length > 0
          ? { payment_method_ids: ids(v.payment_method_ids) }
          : {}),
        ...(nullable(v.storefront_base_url)
          ? { storefront_base_url: v.storefront_base_url.trim() }
          : {}),
        ...(v.activate ? { activate: true } : {}),
      });
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/settings/channels/$channelId',
        params: { ...params, channelId: created.id },
        search: { tab: 'general' },
      });
    } catch (error) {
      setSubmitting(false);
      if (!(error instanceof ApiRequestError)) {
        setProblem({ step: 'review', message: t(m.actions.failed) });
        return;
      }
      const first = error.body?.errors[0];
      setProblem({
        step: stepOf(first?.field ?? ''),
        message: first?.field ? `${first.field}: ${first.message}` : error.message,
      });
      setStep(stepOf(first?.field ?? ''));
    }
  };

  const field = (name: keyof Values, label: MessageDescriptor, hint?: MessageDescriptor) => {
    const error = formState.errors[name]?.message;
    return (
      <div className="flex flex-col gap-1">
        <label htmlFor={`wizard-${name}`} className="text-sm font-medium">
          {t(label)}
        </label>
        <Input id={`wizard-${name}`} type="text" {...register(name)} />
        {hint ? <p className="text-muted-fg text-xs">{t(hint)}</p> : null}
        {error ? (
          <p role="alert" className="text-bad-fg text-xs">
            {error}
          </p>
        ) : null}
      </div>
    );
  };

  const moduleDefaults = (modules: string[]) =>
    providers
      .filter((provider) => modules.includes(provider.module))
      .map((provider) => (
        <section key={provider.table} className="border-border rounded border p-3">
          <h3 className="text-sm font-medium">
            {t(m.wizard.moduleDefaults, { module: provider.table })}
          </h3>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-xs">
            {Object.entries(provider.defaults).map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-muted-fg">{key}</dt>
                <dd className="num">{String(value)}</dd>
              </div>
            ))}
          </dl>
        </section>
      ));

  return (
    <>
      <PageHeader title={t(m.createTitle)} />
      <div className="surface-card m-6 flex max-w-2xl flex-col gap-5 p-5">
        <nav aria-label={t(m.createTitle)}>
          <ol className="flex flex-wrap gap-3 text-sm">
            {STEPS.map((name, position) => (
              <li
                key={name}
                aria-current={name === step ? 'step' : undefined}
                className={name === step ? 'font-semibold' : 'text-muted-fg'}
              >
                {t(m.wizard.stepName, {
                  position: String(position + 1),
                  name: t(STEP_LABEL[name]),
                })}
              </li>
            ))}
          </ol>
          <p className="text-muted-fg mt-1 text-xs">
            {t(m.wizard.stepOf, { step: String(index + 1), total: String(STEPS.length) })}
          </p>
        </nav>

        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.wizard.errorAtStep, {
              step: String(STEPS.indexOf(problem.step) + 1),
              message: problem.message,
            })}
          </p>
        ) : null}

        {step === 'basics' ? (
          <div className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">{t(m.wizard.templatesTitle)}</legend>
              <div className="flex flex-wrap gap-2">
                {TEMPLATES.map((template) => (
                  <Button
                    key={template}
                    type="button"
                    variant={values.template === template ? 'primary' : 'secondary'}
                    aria-pressed={values.template === template}
                    onClick={() => {
                      setValue('template', template);
                    }}
                  >
                    {t(m.wizard.templates[template])}
                  </Button>
                ))}
              </div>
            </fieldset>
            {field('name', m.fields.name)}
            {field('slug', m.fields.slug, m.wizard.slugHint)}
            {field('code', m.fields.code)}
            {field('color', m.fields.color)}
          </div>
        ) : null}

        {step === 'market' ? (
          <div className="flex flex-col gap-4">
            {field('currency_code', m.fields.currency, m.wizard.currencyHint)}
            {field('countries', m.fields.countries, m.fields.countriesHint)}
            {field('default_country', m.fields.defaultCountry)}
            {field('locales', m.fields.locales, m.fields.localesHint)}
            {field('default_locale', m.fields.defaultLocale)}
          </div>
        ) : null}

        {step === 'fulfilment' ? (
          <div className="flex flex-col gap-4">
            {assignments?.warehouses
              ? field('warehouse_ids', m.wizard.warehouses, m.wizard.assignHint)
              : null}
            {assignments?.shipping_zones
              ? field('shipping_zone_ids', m.wizard.shippingZones, m.wizard.assignHint)
              : null}
            {moduleDefaults(['F10', 'F17'])}
            {!assignments?.warehouses && !assignments?.shipping_zones && providers.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.wizard.nothingYet)}</p>
            ) : null}
          </div>
        ) : null}

        {step === 'payments' ? (
          <div className="flex flex-col gap-4">
            {assignments?.payment_methods
              ? field('payment_method_ids', m.wizard.paymentMethods, m.wizard.assignHint)
              : null}
            {moduleDefaults(['F12', 'F15', 'F16', 'F18'])}
            {!assignments?.payment_methods && providers.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.wizard.nothingYet)}</p>
            ) : null}
          </div>
        ) : null}

        {step === 'review' ? (
          <div className="flex flex-col gap-4">
            {field('storefront_base_url', m.fields.baseUrl)}
            <label className="flex items-center gap-2 text-sm">
              <Controller
                control={control}
                name="activate"
                render={({ field: controlled }) => (
                  <Checkbox
                    checked={controlled.value}
                    onCheckedChange={controlled.onChange}
                    onBlur={controlled.onBlur}
                  />
                )}
              />
              {t(m.wizard.activateNow)}
            </label>
            <section>
              <h3 className="text-sm font-medium">{t(m.wizard.summary)}</h3>
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 text-sm">
                {(
                  [
                    [m.fields.name, values.name],
                    [m.fields.channelType, t(m.wizard.templates[values.template])],
                    [m.fields.currency, values.currency_code.toUpperCase()],
                    [m.fields.countries, values.countries.toUpperCase()],
                    [m.fields.locales, values.locales],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label.key} className="contents">
                    <dt className="text-muted-fg">{t(label)}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          </div>
        ) : null}

        <div className="flex gap-2">
          {index > 0 ? (
            <Button
              type="button"
              onClick={() => {
                setStep(STEPS[index - 1] ?? 'basics');
              }}
            >
              {t(m.wizard.back)}
            </Button>
          ) : null}
          {step === 'review' ? (
            <Button
              type="button"
              variant="primary"
              disabled={submitting}
              onClick={() => void submit()}
            >
              {t(submitting ? m.actions.creating : m.create)}
            </Button>
          ) : (
            <Button type="button" variant="primary" onClick={next}>
              {t(m.wizard.next)}
            </Button>
          )}
        </div>
      </div>
    </>
  );
}
