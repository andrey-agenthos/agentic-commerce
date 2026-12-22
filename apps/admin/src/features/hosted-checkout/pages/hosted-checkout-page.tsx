import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  HOSTED_CHECKOUT_COLOR_KEYS,
  HOSTED_CHECKOUT_FONTS,
  assetGet,
  hostedCheckoutDisable,
  hostedCheckoutEnable,
  hostedCheckoutSettingsUpdate,
  type HostedCheckoutSettings,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { Field } from '../../../shared/form';
import { ImageField } from '../../../shared/inputs';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { usePreviews } from '../../../shared/uploads';
import { hostedCheckoutReadinessQuery, hostedCheckoutSettingsQuery } from '../api/queries';
import { BrandingPreview } from '../components/branding-preview';
import { ChannelSettingsCard } from '../components/channel-settings-card';
import { NoticeTranslations } from '../components/notice-translations';
import { hostedCheckoutMessages as m } from '../lib/messages';
import { problemText } from '../lib/problems';
import { effectiveColors, isHex, pairsOf, type ColorKey } from '../lib/theme';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Corner = 'sharp' | 'rounded' | 'pill';
type Values = {
  logo_asset_id: string | null;
  logo_height_px: number;
  icon_asset_id: string | null;
  colors: Record<ColorKey, string>;
  font: (typeof HOSTED_CHECKOUT_FONTS)[number];
  corner_style: Corner;
  header_alignment: 'left' | 'center';
  notice: string;
  summary_on_mobile: 'collapsed' | 'expanded';
  show_express_checkout: boolean;
  cart_permalinks_enabled: boolean;
  permalink_max_lines: number;
  order_page_enabled: boolean;
  order_page_ttl_days: number;
};

/** The form's values from the saved settings; an inherited color is an empty field. */
export function valuesOf(settings: HostedCheckoutSettings): Values {
  const colors = {} as Record<ColorKey, string>;
  for (const key of HOSTED_CHECKOUT_COLOR_KEYS) colors[key] = settings.colors[key] ?? '';
  return {
    logo_asset_id: settings.logo_asset_id,
    logo_height_px: settings.logo_height_px,
    icon_asset_id: settings.icon_asset_id,
    colors,
    font: settings.font,
    corner_style: settings.corner_style,
    header_alignment: settings.header_alignment,
    notice: settings.notice ?? '',
    summary_on_mobile: settings.summary_on_mobile,
    show_express_checkout: settings.show_express_checkout,
    cart_permalinks_enabled: settings.cart_permalinks_enabled,
    permalink_max_lines: settings.permalink_max_lines,
    order_page_enabled: settings.order_page_enabled,
    order_page_ttl_days: settings.order_page_ttl_days,
  };
}

/** The update input: only colors the merchant set are sent, the rest keep inheriting (§8.8). */
export function patchOf(values: Values, version: number) {
  const colors: Partial<Record<ColorKey, string>> = {};
  for (const key of HOSTED_CHECKOUT_COLOR_KEYS) {
    const value = values.colors[key].trim();
    if (isHex(value)) colors[key] = value.toUpperCase();
  }
  return {
    expected_version: version,
    logo_asset_id: values.logo_asset_id,
    logo_height_px: values.logo_height_px,
    icon_asset_id: values.icon_asset_id,
    colors,
    font: values.font,
    corner_style: values.corner_style,
    header_alignment: values.header_alignment,
    notice: values.notice.trim() === '' ? null : values.notice.trim(),
    summary_on_mobile: values.summary_on_mobile,
    show_express_checkout: values.show_express_checkout,
    cart_permalinks_enabled: values.cart_permalinks_enabled,
    permalink_max_lines: values.permalink_max_lines,
    order_page_enabled: values.order_page_enabled,
    order_page_ttl_days: values.order_page_ttl_days,
  };
}

/** Settings › Hosted checkout (F30 §12.1): status, branding with preview, channels and links. */
export function HostedCheckoutPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(hostedCheckoutSettingsQuery(api, environmentId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'checkouts:configure');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const noticeId = useId();
  const { register, handleSubmit, control, setValue, reset, formState } = useForm<Values>({
    defaultValues: valuesOf(settings),
  });
  const watched = useWatch({ control });
  const colors = effectiveColors(watched.colors ?? {}, settings.theme.colors);

  const logoId = watched.logo_asset_id ?? null;
  const logo = useQuery({
    queryKey: ['hosted-checkout', 'asset', client, logoId],
    queryFn: () => callOperation(client, assetGet, { id: logoId ?? '' }),
    enabled: logoId !== null,
    staleTime: 60_000,
  });
  const previews = usePreviews(client, logo.data ? [logo.data] : []);
  const logoUrl = logo.data ? previews.get(logo.data.id) : undefined;

  const submit = handleSubmit(async (values) => {
    setMessage(null);
    try {
      const saved = await callOperation(
        client,
        hostedCheckoutSettingsUpdate,
        patchOf(values, settings.version),
      );
      queryClient.setQueryData(hostedCheckoutSettingsQuery(api, environmentId).queryKey, saved);
      reset(valuesOf(saved));
      await queryClient.invalidateQueries({
        queryKey: hostedCheckoutReadinessQuery(api, environmentId).queryKey,
      });
      setMessage({ ok: true, text: t(m.saved) });
    } catch (error) {
      setMessage({ ok: false, text: problemText(error, t) });
    }
  });

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <Button
            onClick={() => {
              void router.navigate({ href: `${router.state.location.pathname}/links` });
            }}
          >
            {t(m.builder.open)}
          </Button>
        }
      />
      <div className="grid gap-6 p-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <p className="text-muted-fg text-sm">{t(m.description)}</p>
          <StatusCard settings={settings} canWrite={canWrite} />
          <form
            className="flex flex-col gap-6"
            onSubmit={(event) => {
              void submit(event);
            }}
          >
            <fieldset
              disabled={!canWrite}
              className="border-border flex flex-col gap-5 rounded-lg border p-5"
            >
              <legend className="px-1 text-sm font-semibold">{t(m.branding.title)}</legend>
              <div className="grid gap-5 md:grid-cols-2">
                <Controller
                  control={control}
                  name="logo_asset_id"
                  render={({ field }) => (
                    <ImageField
                      label={t(m.branding.logo)}
                      client={client}
                      value={field.value}
                      onChange={field.onChange}
                      disabled={!canWrite}
                    />
                  )}
                />
                <Controller
                  control={control}
                  name="icon_asset_id"
                  render={({ field }) => (
                    <ImageField
                      label={t(m.branding.icon)}
                      client={client}
                      value={field.value}
                      onChange={field.onChange}
                      disabled={!canWrite}
                      minWidth={192}
                      minHeight={192}
                    />
                  )}
                />
              </div>
              <p className="text-muted-fg -mt-3 text-xs">{t(m.branding.logoHint)}</p>
              <label className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium">
                  {t(m.branding.logoHeight, {
                    px: String(watched.logo_height_px ?? settings.logo_height_px),
                  })}
                </span>
                <Input
                  type="number"
                  min={20}
                  max={64}
                  className="w-24"
                  {...register('logo_height_px', { valueAsNumber: true, min: 20, max: 64 })}
                />
              </label>

              <div className="flex flex-col gap-2">
                <span className="text-sm font-medium">{t(m.branding.colors)}</span>
                <div className="grid gap-3 md:grid-cols-2">
                  {HOSTED_CHECKOUT_COLOR_KEYS.map((key) => {
                    const own = watched.colors?.[key] ?? '';
                    const pairs = pairsOf(key, colors).filter((pair) => pair.fg === key);
                    const failing = pairs.find((pair) => !pair.passes);
                    return (
                      <div key={key} className="flex flex-col gap-1" data-testid={`color-${key}`}>
                        <span className="text-xs font-medium">{t(m.colors[key])}</span>
                        <div className="flex items-center gap-2">
                          <span
                            aria-hidden
                            className="border-border size-7 shrink-0 rounded border"
                            style={{ background: colors[key] }}
                          />
                          <Input
                            aria-label={t(m.colors[key])}
                            placeholder={settings.theme.colors[key]}
                            className="w-28 font-mono"
                            {...register(`colors.${key}`, {
                              validate: (value) => value.trim() === '' || isHex(value.trim()),
                            })}
                          />
                          {own.trim() === '' ? (
                            <span className="text-muted-fg text-xs">{t(m.branding.inherited)}</span>
                          ) : (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setValue(`colors.${key}`, '', { shouldDirty: true });
                              }}
                            >
                              {t(m.branding.reset)}
                            </Button>
                          )}
                        </div>
                        {pairs.length === 0 ? null : failing ? (
                          <span className="text-bad-fg text-xs" data-testid={`contrast-${key}`}>
                            {t(m.branding.contrastLow, {
                              ratio: String(failing.ratio),
                              other: t(m.colors[failing.bg]),
                            })}
                          </span>
                        ) : (
                          <span className="text-ok-fg text-xs" data-testid={`contrast-${key}`}>
                            {t(m.branding.contrastOk)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-5 md:grid-cols-2">
                <label className="flex flex-col gap-1.5 text-sm">
                  <span className="font-medium">{t(m.branding.font)}</span>
                  <Controller
                    control={control}
                    name="font"
                    render={({ field }) => (
                      <Select
                        aria-label={t(m.branding.font)}
                        value={field.value}
                        onValueChange={field.onChange}
                        disabled={!canWrite}
                        options={HOSTED_CHECKOUT_FONTS.map((font) => ({
                          value: font,
                          label: t(m.fonts[font]),
                        }))}
                      />
                    )}
                  />
                </label>
                <Choice
                  control={control}
                  name="corner_style"
                  label={t(m.branding.corners)}
                  options={(['sharp', 'rounded', 'pill'] as const).map((value) => [
                    value,
                    t(m.corners[value]),
                  ])}
                />
                <Choice
                  control={control}
                  name="header_alignment"
                  label={t(m.branding.alignment)}
                  options={(['left', 'center'] as const).map((value) => [
                    value,
                    t(m.alignments[value]),
                  ])}
                />
                <Choice
                  control={control}
                  name="summary_on_mobile"
                  label={t(m.branding.summaryMobile)}
                  options={(['collapsed', 'expanded'] as const).map((value) => [
                    value,
                    t(m.summaryModes[value]),
                  ])}
                />
              </div>
              <Field id={noticeId} label={t(m.branding.notice)} hint={t(m.branding.noticeHint)}>
                <Textarea
                  id={noticeId}
                  rows={2}
                  maxLength={280}
                  {...register('notice', { maxLength: 280 })}
                />
              </Field>
              <div>
                <NoticeTranslations
                  client={api}
                  environmentId={environmentId}
                  settings={settings}
                  disabled={!canWrite}
                />
              </div>
              <Toggle
                control={control}
                name="show_express_checkout"
                label={t(m.branding.expressCheckout)}
              />
            </fieldset>

            <fieldset
              disabled={!canWrite}
              className="border-border flex flex-col gap-4 rounded-lg border p-5"
            >
              <legend className="px-1 text-sm font-semibold">{t(m.links.title)}</legend>
              <Toggle
                control={control}
                name="cart_permalinks_enabled"
                label={t(m.links.permalinks)}
              />
              <label className="flex items-center gap-3 text-sm">
                <span className="w-64">{t(m.links.maxLines)}</span>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  className="w-24"
                  {...register('permalink_max_lines', { valueAsNumber: true, min: 1, max: 50 })}
                />
              </label>
              <Toggle control={control} name="order_page_enabled" label={t(m.links.orderPage)} />
              <label className="flex items-center gap-3 text-sm">
                <span className="w-64">{t(m.links.orderPageTtl)}</span>
                <Input
                  type="number"
                  min={1}
                  max={365}
                  className="w-24"
                  {...register('order_page_ttl_days', { valueAsNumber: true, min: 1, max: 365 })}
                />
              </label>
            </fieldset>

            {canWrite ? (
              <div className="bg-bg border-border sticky bottom-0 flex items-center gap-3 border-t py-3">
                <Button type="submit" disabled={formState.isSubmitting || !formState.isDirty}>
                  {formState.isSubmitting ? t(m.saving) : t(m.save)}
                </Button>
                {message ? (
                  <span
                    role={message.ok ? 'status' : 'alert'}
                    className={message.ok ? 'text-ok-fg text-sm' : 'text-bad-fg text-sm'}
                  >
                    {message.text}
                  </span>
                ) : null}
              </div>
            ) : null}
          </form>

          <section className="border-border flex flex-col gap-4 rounded-lg border p-5">
            <h2 className="text-sm font-semibold">{t(m.channels.title)}</h2>
            {settings.channels.length === 0 ? (
              <p className="text-muted-fg text-sm">{t(m.channels.none)}</p>
            ) : (
              settings.channels.map((channel) => (
                <ChannelSettingsCard
                  key={channel.channel_id}
                  channel={channel}
                  canWrite={canWrite}
                />
              ))
            )}
          </section>
        </div>
        <div className="xl:sticky xl:top-4 xl:self-start">
          <BrandingPreview
            colors={colors}
            font={watched.font ?? settings.font}
            corner={watched.corner_style ?? settings.corner_style}
            alignment={watched.header_alignment ?? settings.header_alignment}
            logoUrl={logoId === null ? undefined : logoUrl}
            logoHeight={watched.logo_height_px ?? settings.logo_height_px}
            storeName={dashboard.store_settings.store_name}
            notice={watched.notice ?? ''}
          />
        </div>
      </div>
    </>
  );
}

function Choice(props: {
  control: ReturnType<typeof useForm<Values>>['control'];
  name: 'corner_style' | 'header_alignment' | 'summary_on_mobile';
  label: string;
  options: (readonly [string, string])[];
}) {
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <span className="font-medium">{props.label}</span>
      <Controller
        control={props.control}
        name={props.name}
        render={({ field }) => (
          <RadioGroup
            aria-label={props.label}
            value={field.value}
            onValueChange={field.onChange}
            className="flex flex-wrap gap-4"
          >
            {props.options.map(([value, label]) => (
              <label key={value} className="flex items-center gap-1.5">
                <RadioGroupItem value={value} aria-label={label} />
                {label}
              </label>
            ))}
          </RadioGroup>
        )}
      />
    </div>
  );
}

function Toggle(props: {
  control: ReturnType<typeof useForm<Values>>['control'];
  name: 'show_express_checkout' | 'cart_permalinks_enabled' | 'order_page_enabled';
  label: string;
}) {
  return (
    <Controller
      control={props.control}
      name={props.name}
      render={({ field }) => (
        <label className="flex items-center gap-3 text-sm">
          <Switch checked={field.value} onCheckedChange={field.onChange} aria-label={props.label} />
          {props.label}
        </label>
      )}
    />
  );
}

/** §12.1 status card: toggle with readiness checklist (§8.11). */
function StatusCard({
  settings,
  canWrite,
}: {
  settings: HostedCheckoutSettings;
  canWrite: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const readiness = useQuery(hostedCheckoutReadinessQuery(api, environmentId));
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const enabled = settings.status === 'enabled';

  const run = async (enable: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = enable
        ? await callOperation(client, hostedCheckoutEnable, {})
        : await callOperation(client, hostedCheckoutDisable, {});
      queryClient.setQueryData(hostedCheckoutSettingsQuery(api, environmentId).queryKey, saved);
      await queryClient.invalidateQueries({
        queryKey: hostedCheckoutReadinessQuery(api, environmentId).queryKey,
      });
    } catch (error) {
      setProblem(
        error instanceof ApiRequestError ? problemText(error, t) : t(m.status.enableFailed),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className="border-border flex flex-col gap-3 rounded-lg border p-5"
      data-testid="hosted-status"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">{t(m.status.title)}</h2>
          <StatusBadge tone={enabled ? 'ok' : 'neutral'}>
            {enabled ? t(m.status.enabled) : t(m.status.disabled)}
          </StatusBadge>
        </div>
        {canWrite ? (
          enabled ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => {
                setConfirming(true);
              }}
            >
              {t(m.status.disable)}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={busy || readiness.data?.ready !== true}
              onClick={() => void run(true)}
            >
              {t(m.status.enable)}
            </Button>
          )
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {readiness.data ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-muted-fg text-xs">
            {readiness.data.ready ? t(m.status.ready) : t(m.status.readiness)}
          </span>
          <ul className="flex flex-col gap-1 text-sm">
            {readiness.data.checks.map((check) => (
              <li
                key={check.key}
                className="flex items-center gap-2"
                data-testid={`check-${check.key}`}
              >
                <span
                  aria-hidden
                  className={
                    check.passed
                      ? 'text-ok-fg'
                      : check.severity === 'blocking'
                        ? 'text-bad-fg'
                        : 'text-warn-fg'
                  }
                >
                  {check.passed ? '✓' : '✕'}
                </span>
                <span>{checkLabel(check.key, t)}</span>
                {check.passed ? null : (
                  <span className="text-muted-fg text-xs">
                    {check.severity === 'blocking' ? t(m.status.blocking) : t(m.status.warning)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.status.disableTitle)}
        body={t(m.status.disableBody)}
        confirmLabel={t(m.status.disable)}
        destructive
        onConfirm={() => {
          setConfirming(false);
          void run(false);
        }}
      />
    </section>
  );
}

function checkLabel(key: string, t: ReturnType<typeof useT>): string {
  const label = m.checks[key];
  return label ? t(label) : t(m.checkOther, { key });
}
