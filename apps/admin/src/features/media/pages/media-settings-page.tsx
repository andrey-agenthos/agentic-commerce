import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  mediaSettingsRotatePathToken,
  mediaSettingsRotateSigningSecret,
  mediaSettingsUpdate,
  type MediaSettings,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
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
  Checkbox,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
  Textarea,
  UnitInput,
  useToast,
} from '../../../shared/ui';
import { mediaSettingsQuery } from '../api/queries';
import { useMediaApi } from '../hooks/use-media-api';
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

/** The number settings with their ranges (F09 §5.12) and units. */
const LIMITS = {
  max_image_megapixels: { min: 1, max: 250, unit: m.megapixels },
  max_output_dimension: { min: 256, max: 8192, unit: settingsLayoutMessages.pixels },
  default_quality: { min: 30, max: 100, unit: settingsLayoutMessages.percent },
  private_url_ttl_s: { min: 60, max: 604_800, unit: settingsLayoutMessages.seconds },
  max_video_duration_s: { min: 1, max: 86_400, unit: settingsLayoutMessages.seconds },
  trash_retention_days: { min: 1, max: 90, unit: settingsLayoutMessages.days },
  version_retention_days: { min: 0, max: 365, unit: settingsLayoutMessages.days },
  license_warning_days: { min: 1, max: 180, unit: settingsLayoutMessages.days },
} as const;
type NumberName = keyof typeof LIMITS;
const NUMBERS = Object.keys(LIMITS) as NumberName[];
/** The largest upload the field accepts, in MB; the plan can be lower. */
const MAX_FILE_MB = 100_000;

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

/** §12.7 sections, each a list of rows; Storage & usage arrives with metering (F09.11). */
const SECTIONS: { title: MessageDescriptor; help: MessageDescriptor; rows: Field[][] }[] = [
  {
    title: m.sections.uploads,
    help: m.sectionHelp.uploads,
    rows: [
      [{ type: 'sizes' }],
      [{ type: 'number', name: 'max_image_megapixels' }],
      [
        { type: 'select', name: 'default_visibility' },
        { type: 'select', name: 'dedupe_mode' },
      ],
    ],
  },
  {
    title: m.sections.privacy,
    help: m.sectionHelp.privacy,
    rows: [
      [{ type: 'switch', name: 'strip_metadata' }],
      [{ type: 'text', name: 'retain_exif_fields' }],
      [
        { type: 'select', name: 'virus_scan' },
        { type: 'select', name: 'svg_policy' },
      ],
      [{ type: 'hotlink' }],
    ],
  },
  {
    title: m.sections.delivery,
    help: m.sectionHelp.delivery,
    rows: [
      [{ type: 'switch', name: 'auto_format' }],
      [
        { type: 'number', name: 'default_quality' },
        { type: 'number', name: 'max_output_dimension' },
      ],
      [{ type: 'text', name: 'allowed_widths' }],
      [
        { type: 'select', name: 'signing_mode' },
        { type: 'number', name: 'private_url_ttl_s' },
      ],
    ],
  },
  {
    title: m.sections.video,
    help: m.sectionHelp.video,
    rows: [
      [
        { type: 'select', name: 'video_ladder_profile' },
        { type: 'number', name: 'max_video_duration_s' },
      ],
      [{ type: 'formats' }],
    ],
  },
  {
    title: m.sections.lifecycle,
    help: m.sectionHelp.lifecycle,
    rows: [
      [{ type: 'select', name: 'delete_policy' }],
      [
        { type: 'number', name: 'trash_retention_days' },
        { type: 'number', name: 'version_retention_days' },
      ],
    ],
  },
  {
    title: m.sections.rights,
    help: m.sectionHelp.rights,
    rows: [
      [
        { type: 'number', name: 'license_warning_days' },
        { type: 'select', name: 'license_expiry_action' },
      ],
    ],
  },
  {
    title: m.sections.ai,
    help: m.sectionHelp.ai,
    rows: [[{ type: 'select', name: 'ai_alt_text' }]],
  },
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
      SIZE_KINDS.map((kind) => [kind, sizeOf(settings, kind)]),
    ) as Values['max_mb'],
    allowed_widths: settings.allowed_widths.join(', '),
    retain_exif_fields: settings.retain_exif_fields.join(', '),
    hotlink: (settings.hotlink_allowed_referrers ?? []).join('\n'),
    video_formats: settings.video_formats,
  };
}

/** The limit of one kind in whole megabytes; empty when the store has none for it. */
function sizeOf(settings: MediaSettings, kind: (typeof SIZE_KINDS)[number]): string {
  const bytes = settings.max_bytes[kind];
  return bytes === undefined ? '' : String(Math.round(bytes / MB));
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
    const size = values.max_mb[kind];
    if (size !== sizeOf(settings, kind)) sizes[kind] = Number(size) * MB;
  }
  if (Object.keys(sizes).length > 0) patch['max_bytes'] = sizes;
  return patch;
}

function FieldControl({
  field,
  control,
  settings,
  disabled,
}: {
  field: Field;
  settings: MediaSettings;
  control: Control<Values>;
  disabled: boolean;
}) {
  const t = useT();
  if (field.type === 'sizes') {
    return (
      <div role="group" aria-label={t(m.fields.max_bytes)} className="flex flex-col gap-3">
        <span className="text-sm font-medium">{t(m.fields.max_bytes)}</span>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          {SIZE_KINDS.map((kind) => (
            <Controller
              key={kind}
              control={control}
              name={`max_mb.${kind}`}
              rules={{
                // A size the user did not touch never blocks saving the rest.
                validate: (value) =>
                  value === sizeOf(settings, kind) || inRange(value, 1, MAX_FILE_MB),
              }}
              render={({ field: input, fieldState }) => (
                <SettingsField
                  id={`media-max-${kind}`}
                  label={t(mediaMessages.kinds[kind])}
                  error={fieldState.invalid ? t(m.invalidSize) : undefined}
                >
                  {(props) => (
                    <UnitInput
                      {...props}
                      type="number"
                      min={1}
                      unit={t(settingsLayoutMessages.megabytes)}
                      disabled={disabled}
                      value={input.value}
                      onChange={input.onChange}
                      onBlur={input.onBlur}
                    />
                  )}
                </SettingsField>
              )}
            />
          ))}
        </div>
      </div>
    );
  }
  if (field.type === 'formats') {
    return (
      <Controller
        control={control}
        name="video_formats"
        rules={{ validate: (value) => value.length > 0 }}
        render={({ field: input, fieldState }) => (
          <div
            role="group"
            aria-label={t(m.fields.video_formats)}
            className="flex flex-col gap-2 text-sm"
          >
            <span className="font-medium">{t(m.fields.video_formats)}</span>
            <div className="flex gap-5">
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
            {fieldState.invalid ? (
              <p role="alert" className="text-bad-fg text-xs">
                {t(m.noFormat)}
              </p>
            ) : null}
            <p className="text-muted-fg text-xs">{t(m.help.video_formats)}</p>
          </div>
        )}
      />
    );
  }
  if (field.type === 'hotlink') {
    return (
      <Controller
        control={control}
        name="hotlink"
        render={({ field: input }) => (
          <SettingsField
            id="media-hotlink"
            label={t(m.fields.hotlink_allowed_referrers)}
            help={t(m.help.hotlink)}
          >
            {(props) => <Textarea {...props} rows={3} disabled={disabled} {...input} />}
          </SettingsField>
        )}
      />
    );
  }
  const id = `media-${field.name}`;
  const label = t(m.fields[field.name]);
  const help = t(m.help[field.name]);
  if (field.type === 'switch') {
    return (
      <Controller
        control={control}
        name={field.name}
        render={({ field: input }) => (
          <SettingsSwitch
            id={id}
            label={label}
            help={help}
            disabled={disabled}
            checked={input.value}
            onCheckedChange={input.onChange}
          />
        )}
      />
    );
  }
  if (field.type === 'number') {
    const { min, max, unit } = LIMITS[field.name];
    return (
      <Controller
        control={control}
        name={field.name}
        rules={{ validate: (value) => inRange(value, min, max) }}
        render={({ field: input, fieldState }) => (
          <SettingsNumber
            id={id}
            label={label}
            help={help}
            unit={t(unit)}
            min={min}
            max={max}
            value={input.value}
            onChange={input.onChange}
            onBlur={input.onBlur}
            disabled={disabled}
            invalid={fieldState.invalid}
          />
        )}
      />
    );
  }
  return (
    <Controller
      control={control}
      name={field.name}
      render={({ field: input }) => (
        <SettingsField id={id} label={label} help={help}>
          {(props) =>
            field.type === 'select' ? (
              <Select
                {...props}
                disabled={disabled}
                value={input.value}
                onValueChange={input.onChange}
                options={SELECTS[field.name].map((value) => ({
                  value,
                  label: t(m.options[value]),
                }))}
              />
            ) : (
              <Input {...props} disabled={disabled} {...input} />
            )
          }
        </SettingsField>
      )}
    />
  );
}

type Rotation = 'secret' | 'token';

/** `/settings/media` (F09 §12.7). */
export function MediaSettingsPage() {
  const t = useT();
  const api = useMediaApi();
  const { environmentId } = storeRoute.useRouteContext();
  const queryClient = useQueryClient();
  const { data: settings } = useSuspenseQuery(mediaSettingsQuery(api));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'assets:settings');
  const { show } = useToast();
  const [problem, setProblem] = useState<string | null>(null);
  const [rotation, setRotation] = useState<Rotation | null>(null);
  const { control, handleSubmit, formState, reset } = useForm<Values>({
    defaultValues: toValues(settings),
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    const patch = toPatch(values, settings);
    try {
      const saved = await callOperation(api, mediaSettingsUpdate, {
        ...patch,
        expected_version: settings.version,
      });
      queryClient.setQueryData(mediaSettingsQuery(api).queryKey, saved);
      reset(toValues(saved));
      show({ message: t(m.saved) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    }
  });

  const rotate = async (kind: Rotation) => {
    setProblem(null);
    try {
      if (kind === 'secret') {
        await callOperation(api, mediaSettingsRotateSigningSecret, { grace_hours: 24 });
      } else {
        await callOperation(api, mediaSettingsRotatePathToken, {});
      }
      show({ message: t(m.rotated) });
    } catch {
      setProblem(t(m.rotateFailed));
    }
  };

  return (
    <>
      <PageHeader title={t(m.title)} />
      <SettingsForm
        dirty={formState.isDirty}
        saving={formState.isSubmitting}
        writable={canWrite}
        error={problem}
        errorCount={Object.keys(formState.errors).length}
        onSubmit={() => void submit()}
        onDiscard={() => {
          reset(toValues(settings));
          setProblem(null);
        }}
      >
        {SECTIONS.map((section) => (
          <SettingsSection
            key={section.title.key}
            title={t(section.title)}
            description={t(section.help)}
          >
            {section.rows.map((row) => (
              <SettingsRow
                key={row.map((field) => ('name' in field ? field.name : field.type)).join()}
                columns={row.length > 1 ? 2 : 1}
              >
                {row.map((field) => (
                  <FieldControl
                    settings={settings}
                    key={'name' in field ? field.name : field.type}
                    field={field}
                    control={control}
                    disabled={!canWrite}
                  />
                ))}
              </SettingsRow>
            ))}
          </SettingsSection>
        ))}
        {canWrite ? (
          <SettingsSection title={t(m.sections.keys)} description={t(m.sectionHelp.keys)}>
            {(
              [
                ['secret', m.rotateSecret, m.rotateSecretBody],
                ['token', m.rotateToken, m.rotateTokenBody],
              ] as const
            ).map(([kind, action, body]) => (
              <SettingsRow key={kind}>
                <div className="flex items-center justify-between gap-6">
                  <p className="text-muted-fg text-xs leading-relaxed">{t(body)}</p>
                  <Button
                    variant="danger-outline"
                    onClick={() => {
                      setRotation(kind);
                    }}
                  >
                    {t(action)}
                  </Button>
                </div>
              </SettingsRow>
            ))}
          </SettingsSection>
        ) : null}
      </SettingsForm>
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
