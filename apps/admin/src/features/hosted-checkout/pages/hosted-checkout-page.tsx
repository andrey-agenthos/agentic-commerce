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
import { useState } from 'react';
import { Controller, useForm, useWatch, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { ImageField } from '../../../shared/inputs';
import { useT } from '../../../shared/i18n';
import {
  SettingsField,
  SettingsForm,
  SettingsNumber,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  inRange,
  settingsLayoutMessages,
} from '../../../shared/settings';
import {
  Button,
  ColorPicker,
  ConfirmDialog,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Textarea,
  useToast,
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
  const { show } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const { handleSubmit, control, reset, formState } = useForm<Values>({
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
    setProblem(null);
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
      show({ message: t(m.saved) });
    } catch (error) {
      setProblem(problemText(error, t));
    }
  });

  return (
    <>
      <PageHeader title={t(m.title)} />
      <div className="mx-auto grid max-w-[1360px] gap-6 p-4 lg:p-6 xl:grid-cols-[minmax(0,1fr)_26rem]">
        <div className="flex min-w-0 flex-col gap-8">
          <p className="text-muted-fg text-sm">{t(m.description)}</p>
          <StatusCard settings={settings} canWrite={canWrite} />
          <SettingsForm
            embedded
            dirty={formState.isDirty}
            saving={formState.isSubmitting}
            writable={canWrite}
            error={problem}
            errorCount={Object.keys(formState.errors).length}
            onSubmit={() => void submit()}
            onDiscard={() => {
              reset(valuesOf(settings));
              setProblem(null);
            }}
          >
            <SettingsSection stacked title={t(m.branding.title)} description={t(m.branding.help)}>
              <SettingsRow columns={2}>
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
                <p className="text-muted-fg text-xs sm:col-span-2">{t(m.branding.logoHint)}</p>
                <NumberSetting
                  control={control}
                  name="logo_height_px"
                  label={t(m.branding.logoHeight)}
                  unit={t(settingsLayoutMessages.pixels)}
                  min={20}
                  max={64}
                  disabled={!canWrite}
                />
              </SettingsRow>
              <SettingsRow>
                <div className="flex flex-col gap-0.5">
                  <span className="text-sm font-medium">{t(m.branding.colors)}</span>
                  <span className="text-muted-fg text-xs leading-relaxed">
                    {t(m.branding.colorsHelp)}
                  </span>
                </div>
                <div className="grid gap-4 md:grid-cols-2">
                  {HOSTED_CHECKOUT_COLOR_KEYS.map((key) => (
                    <ColorSetting
                      key={key}
                      control={control}
                      colorKey={key}
                      colors={colors}
                      inherited={settings.theme.colors[key]}
                      disabled={!canWrite}
                    />
                  ))}
                </div>
              </SettingsRow>
              <SettingsRow columns={2}>
                <Controller
                  control={control}
                  name="font"
                  render={({ field }) => (
                    <SettingsField id="hosted-font" label={t(m.branding.font)}>
                      {(props) => (
                        <Select
                          {...props}
                          value={field.value}
                          onValueChange={field.onChange}
                          disabled={!canWrite}
                          options={HOSTED_CHECKOUT_FONTS.map((font) => ({
                            value: font,
                            label: t(m.fonts[font]),
                          }))}
                        />
                      )}
                    </SettingsField>
                  )}
                />
                <Choice
                  control={control}
                  name="corner_style"
                  label={t(m.branding.corners)}
                  disabled={!canWrite}
                  options={(['sharp', 'rounded', 'pill'] as const).map((value) => [
                    value,
                    t(m.corners[value]),
                  ])}
                />
                <Choice
                  control={control}
                  name="header_alignment"
                  label={t(m.branding.alignment)}
                  disabled={!canWrite}
                  options={(['left', 'center'] as const).map((value) => [
                    value,
                    t(m.alignments[value]),
                  ])}
                />
                <Choice
                  control={control}
                  name="summary_on_mobile"
                  label={t(m.branding.summaryMobile)}
                  disabled={!canWrite}
                  options={(['collapsed', 'expanded'] as const).map((value) => [
                    value,
                    t(m.summaryModes[value]),
                  ])}
                />
              </SettingsRow>
            </SettingsSection>

            <SettingsSection stacked title={t(m.content.title)} description={t(m.content.help)}>
              <SettingsRow>
                <Controller
                  control={control}
                  name="notice"
                  rules={{ maxLength: 280 }}
                  render={({ field }) => (
                    <SettingsField
                      id="hosted-notice"
                      label={t(m.branding.notice)}
                      help={t(m.branding.noticeHint)}
                    >
                      {(props) => (
                        <Textarea
                          {...props}
                          rows={2}
                          maxLength={280}
                          disabled={!canWrite}
                          {...field}
                        />
                      )}
                    </SettingsField>
                  )}
                />
                <div>
                  <NoticeTranslations
                    client={api}
                    environmentId={environmentId}
                    settings={settings}
                    disabled={!canWrite}
                  />
                </div>
              </SettingsRow>
              <SettingsRow>
                <Toggle
                  control={control}
                  name="show_express_checkout"
                  label={t(m.branding.expressCheckout)}
                  help={t(m.branding.expressHelp)}
                  disabled={!canWrite}
                />
              </SettingsRow>
            </SettingsSection>

            <SettingsSection stacked title={t(m.links.title)} description={t(m.links.help)}>
              <SettingsRow>
                <Toggle
                  control={control}
                  name="cart_permalinks_enabled"
                  label={t(m.links.permalinks)}
                  help={t(m.links.permalinksHelp)}
                  disabled={!canWrite}
                />
                {watched.cart_permalinks_enabled ? (
                  <NumberSetting
                    control={control}
                    name="permalink_max_lines"
                    label={t(m.links.maxLines)}
                    min={1}
                    max={50}
                    disabled={!canWrite}
                  />
                ) : null}
              </SettingsRow>
              <SettingsRow>
                <Toggle
                  control={control}
                  name="order_page_enabled"
                  label={t(m.links.orderPage)}
                  help={t(m.links.orderPageHelp)}
                  disabled={!canWrite}
                />
                {watched.order_page_enabled ? (
                  <NumberSetting
                    control={control}
                    name="order_page_ttl_days"
                    label={t(m.links.orderPageTtl)}
                    unit={t(settingsLayoutMessages.days)}
                    min={1}
                    max={365}
                    disabled={!canWrite}
                  />
                ) : null}
              </SettingsRow>
            </SettingsSection>
          </SettingsForm>

          <section className="surface-card flex flex-col gap-4 p-5">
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
        <div className="surface-card p-5 xl:sticky xl:top-16 xl:self-start">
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

type FormControl = Control<Values>;

function Choice(props: {
  control: FormControl;
  name: 'corner_style' | 'header_alignment' | 'summary_on_mobile';
  label: string;
  disabled: boolean;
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
            disabled={props.disabled}
            className="flex min-h-8 flex-wrap items-center gap-4"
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
  control: FormControl;
  name: 'show_express_checkout' | 'cart_permalinks_enabled' | 'order_page_enabled';
  label: string;
  help: string;
  disabled: boolean;
}) {
  return (
    <Controller
      control={props.control}
      name={props.name}
      render={({ field }) => (
        <SettingsSwitch
          id={`hosted-${props.name}`}
          label={props.label}
          help={props.help}
          checked={field.value}
          disabled={props.disabled}
          onCheckedChange={field.onChange}
        />
      )}
    />
  );
}

function NumberSetting({
  control,
  name,
  min,
  max,
  ...field
}: {
  control: FormControl;
  name: 'logo_height_px' | 'permalink_max_lines' | 'order_page_ttl_days';
  label: string;
  unit?: string;
  min: number;
  max: number;
  disabled: boolean;
}) {
  return (
    <Controller
      control={control}
      name={name}
      rules={{ validate: (value) => inRange(String(value), min, max) }}
      render={({ field: input, fieldState }) => (
        <SettingsNumber
          {...field}
          id={`hosted-${name}`}
          min={min}
          max={max}
          className="max-w-xs"
          value={Number.isNaN(input.value) ? '' : String(input.value)}
          onChange={(next) => {
            input.onChange(next === '' ? Number.NaN : Number(next));
          }}
          onBlur={input.onBlur}
          invalid={fieldState.invalid}
        />
      )}
    />
  );
}

/** One colour: its own value or the inherited one, and whether text stays readable on it. */
function ColorSetting({
  control,
  colorKey,
  colors,
  inherited,
  disabled,
}: {
  control: FormControl;
  colorKey: ColorKey;
  colors: Record<ColorKey, string>;
  inherited: string;
  disabled: boolean;
}) {
  const t = useT();
  const pairs = pairsOf(colorKey, colors).filter((pair) => pair.fg === colorKey);
  const failing = pairs.find((pair) => !pair.passes);
  const id = `hosted-color-${colorKey}`;
  return (
    <Controller
      control={control}
      name={`colors.${colorKey}`}
      rules={{ validate: (value) => value.trim() === '' || isHex(value.trim()) }}
      render={({ field, fieldState }) => (
        <div className="flex flex-col gap-1.5" data-testid={`color-${colorKey}`}>
          <div className="flex min-h-7 items-center justify-between gap-2">
            <label htmlFor={id} className="text-xs font-medium">
              {t(m.colors[colorKey])}
            </label>
            {field.value.trim() === '' ? (
              <span className="text-muted-fg text-xs">{t(m.branding.inherited)}</span>
            ) : disabled ? null : (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  field.onChange('');
                }}
              >
                {t(m.branding.reset)}
              </Button>
            )}
          </div>
          <ColorPicker
            id={id}
            label={t(m.colors[colorKey])}
            value={field.value}
            onChange={field.onChange}
            onBlur={field.onBlur}
            fallback={inherited}
            placeholder={inherited}
            disabled={disabled}
            invalid={fieldState.invalid}
          />
          {pairs.length === 0 ? null : failing ? (
            <span className="text-bad-fg text-xs" data-testid={`contrast-${colorKey}`}>
              {t(m.branding.contrastLow, {
                ratio: String(failing.ratio),
                other: t(m.colors[failing.bg]),
              })}
            </span>
          ) : (
            <span className="text-ok-fg text-xs" data-testid={`contrast-${colorKey}`}>
              {t(m.branding.contrastOk)}
            </span>
          )}
        </div>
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
    <section className="surface-card flex flex-col gap-3 p-5" data-testid="hosted-status">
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
              variant="primary"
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
