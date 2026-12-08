import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  mediaSettingsRotatePathToken,
  mediaSettingsRotateSigningSecret,
  mediaSettingsUpdate,
  type MediaSettings,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { mediaSettingsQuery } from '../api/queries';
import { useMediaApi, useStoreBase } from '../hooks/use-media-api';
import { mediaMessages } from '../lib/messages';
import { mediaSettingsMessages as m } from '../lib/settings-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const MB = 1024 * 1024;
const SIZE_KINDS = ['image', 'video', 'audio', 'document', 'model_3d', 'other'] as const;
const VIDEO_FORMATS = ['hls', 'dash', 'mp4'] as const;

type OptionKey = keyof typeof m.options;
const SELECTS = {
  default_visibility: ['public', 'private'],
  dedupe_mode: ['off', 'warn', 'reuse'],
  virus_scan: ['all', 'non_images', 'off'],
  svg_policy: ['sanitize', 'rasterize_only', 'reject'],
  signing_mode: ['off', 'presets_unsigned', 'required'],
  video_ladder_profile: ['economy', 'standard', 'premium'],
  delete_policy: ['block', 'detach'],
  license_expiry_action: ['warn', 'block_delivery'],
  ai_alt_text: ['off', 'suggest', 'auto_fill'],
} as const satisfies Record<string, readonly OptionKey[]>;
type SelectName = keyof typeof SELECTS;

const NUMBERS = [
  'max_image_megapixels',
  'max_output_dimension',
  'default_quality',
  'private_url_ttl_s',
  'max_video_duration_s',
  'trash_retention_days',
  'version_retention_days',
  'license_warning_days',
] as const;
type NumberName = (typeof NUMBERS)[number];

type SwitchName = 'strip_metadata' | 'auto_format';

type Values = Record<SelectName, string> &
  Record<NumberName, string> &
  Record<SwitchName, boolean> & {
    max_mb: Record<(typeof SIZE_KINDS)[number], string>;
    allowed_widths: string;
    retain_exif_fields: string;
    hotlink: string;
    video_formats: string[];
  };

type Field =
  | { type: 'select'; name: SelectName }
  | { type: 'number'; name: NumberName }
  | { type: 'switch'; name: SwitchName }
  | { type: 'text'; name: 'allowed_widths' | 'retain_exif_fields' }
  | { type: 'hotlink' }
  | { type: 'sizes' }
  | { type: 'formats' };

/** §12.7 sections; Storage & usage arrives with metering (F09.11). */
const SECTIONS: { title: MessageDescriptor; fields: Field[] }[] = [
  {
    title: m.sections.uploads,
    fields: [
      { type: 'sizes' },
      { type: 'number', name: 'max_image_megapixels' },
      { type: 'select', name: 'default_visibility' },
      { type: 'select', name: 'dedupe_mode' },
    ],
  },
  {
    title: m.sections.privacy,
    fields: [
      { type: 'switch', name: 'strip_metadata' },
      { type: 'text', name: 'retain_exif_fields' },
      { type: 'select', name: 'virus_scan' },
      { type: 'select', name: 'svg_policy' },
      { type: 'hotlink' },
    ],
  },
  {
    title: m.sections.delivery,
    fields: [
      { type: 'select', name: 'signing_mode' },
      { type: 'text', name: 'allowed_widths' },
      { type: 'number', name: 'max_output_dimension' },
      { type: 'number', name: 'default_quality' },
      { type: 'switch', name: 'auto_format' },
      { type: 'number', name: 'private_url_ttl_s' },
    ],
  },
  {
    title: m.sections.video,
    fields: [
      { type: 'select', name: 'video_ladder_profile' },
      { type: 'formats' },
      { type: 'number', name: 'max_video_duration_s' },
    ],
  },
  {
    title: m.sections.lifecycle,
    fields: [
      { type: 'select', name: 'delete_policy' },
      { type: 'number', name: 'trash_retention_days' },
      { type: 'number', name: 'version_retention_days' },
    ],
  },
  {
    title: m.sections.rights,
    fields: [
      { type: 'number', name: 'license_warning_days' },
      { type: 'select', name: 'license_expiry_action' },
    ],
  },
  { title: m.sections.ai, fields: [{ type: 'select', name: 'ai_alt_text' }] },
];

const list = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '');

function toValues(settings: MediaSettings): Values {
  const selects = Object.fromEntries(
    Object.keys(SELECTS).map((name) => [name, settings[name as SelectName]]),
  ) as Record<SelectName, string>;
  const numbers = Object.fromEntries(
    NUMBERS.map((name) => [name, String(settings[name])]),
  ) as Record<NumberName, string>;
  return {
    ...selects,
    ...numbers,
    strip_metadata: settings.strip_metadata,
    auto_format: settings.auto_format,
    max_mb: Object.fromEntries(
      SIZE_KINDS.map((kind) => [kind, String(Math.round((settings.max_bytes[kind] ?? 0) / MB))]),
    ) as Values['max_mb'],
    allowed_widths: settings.allowed_widths.join(', '),
    retain_exif_fields: settings.retain_exif_fields.join(', '),
    hotlink: (settings.hotlink_allowed_referrers ?? []).join('\n'),
    video_formats: settings.video_formats,
  };
}

/** Only what changed goes to `media_settings.update`. */
function toPatch(values: Values, settings: MediaSettings): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...Object.fromEntries(Object.keys(SELECTS).map((name) => [name, values[name as SelectName]])),
    ...Object.fromEntries(NUMBERS.map((name) => [name, Number(values[name])])),
    strip_metadata: values.strip_metadata,
    auto_format: values.auto_format,
    allowed_widths: list(values.allowed_widths).map(Number),
    retain_exif_fields: list(values.retain_exif_fields),
    video_formats: VIDEO_FORMATS.filter((format) => values.video_formats.includes(format)),
  };
  const hosts = values.hotlink
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  next['hotlink_allowed_referrers'] = hosts.length === 0 ? null : hosts;
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    if (JSON.stringify(value) !== JSON.stringify(settings[key as keyof MediaSettings])) {
      patch[key] = value;
    }
  }
  const sizes: Record<string, number> = {};
  for (const kind of SIZE_KINDS) {
    const bytes = Math.round(Number(values.max_mb[kind]) * MB);
    if (bytes !== Math.round(settings.max_bytes[kind] ?? 0)) sizes[kind] = bytes;
  }
  if (Object.keys(sizes).length > 0) patch['max_bytes'] = sizes;
  return patch;
}

function FieldRow({
  field,
  control,
  disabled,
}: {
  field: Field;
  control: Control<Values>;
  disabled: boolean;
}) {
  const t = useT();
  if (field.type === 'sizes') {
    return (
      <div className="grid grid-cols-3 gap-3">
        {SIZE_KINDS.map((kind) => (
          <label key={kind} className="flex flex-col gap-1 text-sm">
            <span className="font-medium">
              {t(m.fields.max_bytes, { kind: t(mediaMessages.kinds[kind]) })}
            </span>
            <Controller
              control={control}
              name={`max_mb.${kind}`}
              render={({ field: input }) => (
                <Input
                  inputMode="numeric"
                  disabled={disabled}
                  value={input.value}
                  onChange={input.onChange}
                />
              )}
            />
          </label>
        ))}
      </div>
    );
  }
  if (field.type === 'formats') {
    return (
      <fieldset className="flex flex-col gap-1 text-sm">
        <legend className="font-medium">{t(m.fields.video_formats)}</legend>
        <Controller
          control={control}
          name="video_formats"
          render={({ field: input }) => (
            <div className="flex gap-4">
              {VIDEO_FORMATS.map((format) => (
                <label key={format} className="flex items-center gap-2">
                  <Checkbox
                    disabled={disabled}
                    checked={input.value.includes(format)}
                    onCheckedChange={(checked) => {
                      input.onChange(
                        checked
                          ? [...input.value, format]
                          : input.value.filter((value) => value !== format),
                      );
                    }}
                  />
                  {t(m.options[format])}
                </label>
              ))}
            </div>
          )}
        />
      </fieldset>
    );
  }
  if (field.type === 'hotlink') {
    return (
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t(m.fields.hotlink_allowed_referrers)}</span>
        <Controller
          control={control}
          name="hotlink"
          render={({ field: input }) => (
            <Textarea rows={3} disabled={disabled} value={input.value} onChange={input.onChange} />
          )}
        />
      </label>
    );
  }
  if (field.type === 'switch') {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <label className="flex items-center gap-2">
          <Controller
            control={control}
            name={field.name}
            render={({ field: input }) => (
              <Switch disabled={disabled} checked={input.value} onCheckedChange={input.onChange} />
            )}
          />
          {t(m.fields[field.name])}
        </label>
        {field.name === 'strip_metadata' ? (
          <span className="text-muted-fg text-xs">{t(m.fields.strip_gps)}</span>
        ) : null}
      </div>
    );
  }
  const label = t(m.fields[field.name]);
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <Controller
        control={control}
        name={field.name}
        render={({ field: input }) =>
          field.type === 'select' ? (
            <Select
              aria-label={label}
              disabled={disabled}
              value={input.value}
              onValueChange={input.onChange}
              options={SELECTS[field.name].map((value) => ({
                value,
                label: t(m.options[value]),
              }))}
            />
          ) : (
            <Input
              inputMode={field.type === 'number' ? 'numeric' : 'text'}
              disabled={disabled}
              value={input.value}
              onChange={input.onChange}
            />
          )
        }
      />
    </label>
  );
}

type Rotation = 'secret' | 'token';

/** `/settings/media` (F09 §12.7). */
export function MediaSettingsPage() {
  const t = useT();
  const api = useMediaApi();
  const base = useStoreBase();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(mediaSettingsQuery(api));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'assets:settings');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [rotation, setRotation] = useState<Rotation | null>(null);
  const { control, handleSubmit, formState, reset } = useForm<Values>({
    defaultValues: toValues(settings),
  });

  const submit = handleSubmit(async (values) => {
    setMessage(null);
    const patch = toPatch(values, settings);
    try {
      const saved = await callOperation(api, mediaSettingsUpdate, {
        ...patch,
        expected_version: settings.version,
      });
      queryClient.setQueryData(mediaSettingsQuery(api).queryKey, saved);
      reset(toValues(saved));
      setMessage({ ok: true, text: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setMessage({
        ok: false,
        text: first?.field
          ? t(m.fieldError, { field: first.field, message: first.message })
          : t(m.failed),
      });
    }
  });

  const rotate = async (kind: Rotation) => {
    setMessage(null);
    try {
      if (kind === 'secret') {
        await callOperation(api, mediaSettingsRotateSigningSecret, { grace_hours: 24 });
      } else {
        await callOperation(api, mediaSettingsRotatePathToken, {});
      }
      setMessage({ ok: true, text: t(m.rotated) });
    } catch {
      setMessage({ ok: false, text: t(m.rotateFailed) });
    }
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          <Button
            onClick={() => {
              void router.navigate({ href: `${base}/settings/media/presets` });
            }}
          >
            {t(m.presetsLink)}
          </Button>
        }
      />
      <form
        className="flex max-w-3xl flex-col gap-6 overflow-y-auto p-6"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="text-muted-fg text-sm">{t(m.intro)}</p>
        {SECTIONS.map((section) => (
          <section
            key={section.title.key}
            aria-label={t(section.title)}
            className="border-border flex flex-col gap-3 border-t pt-4"
          >
            <h2 className="text-sm font-semibold">{t(section.title)}</h2>
            {section.fields.map((field, index) => (
              <FieldRow
                key={`${field.type}-${String(index)}`}
                field={field}
                control={control}
                disabled={!canWrite}
              />
            ))}
            {section.title === m.sections.delivery && canWrite ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => {
                    setRotation('secret');
                  }}
                >
                  {t(m.rotateSecret)}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  onClick={() => {
                    setRotation('token');
                  }}
                >
                  {t(m.rotateToken)}
                </Button>
              </div>
            ) : null}
          </section>
        ))}
        {message ? (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
          >
            {message.text}
          </p>
        ) : null}
        {canWrite ? (
          <div>
            <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
              {t(formState.isSubmitting ? m.saving : m.save)}
            </Button>
          </div>
        ) : null}
      </form>
      <ConfirmDialog
        open={rotation !== null}
        onOpenChange={(open) => {
          if (!open) setRotation(null);
        }}
        title={t(rotation === 'token' ? m.rotateToken : m.rotateSecret)}
        body={t(rotation === 'token' ? m.rotateTokenBody : m.rotateSecretBody)}
        confirmLabel={t(rotation === 'token' ? m.rotateToken : m.rotateSecret)}
        destructive
        onConfirm={() => {
          const kind = rotation;
          setRotation(null);
          if (kind) void rotate(kind);
        }}
      />
    </>
  );
}
