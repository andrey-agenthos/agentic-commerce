import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  imageTransformPresetCreate,
  imageTransformPresetDelete,
  imageTransformPresetList,
  imageTransformPresetPreview,
  imageTransformPresetUpdate,
  type Asset,
  type ImageTransformPreset,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { AssetPicker } from '../../../shared/inputs';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Switch,
} from '../../../shared/ui';
import { useMediaApi } from '../hooks/use-media-api';
import { presetMessages as m } from '../lib/settings-messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const MAX_PREGENERATED = 10;

export function presetsQuery(api: ApiClientOptions) {
  return operationQueryOptions(api, imageTransformPresetList, { first: 100 });
}

type Params = ImageTransformPreset['params'];

/** `480×480 cover focal auto` (§12.8 list). */
export function paramsSummary(params: Params): string {
  const size =
    params['w'] !== undefined || params['h'] !== undefined
      ? `${String(params['w'] ?? '')}×${String(params['h'] ?? '')}`
      : null;
  return [size, params['fit'], params['g'], params['f'], params['q']]
    .filter((part) => part !== undefined && part !== null)
    .map(String)
    .join(' ');
}

type Values = {
  name: string;
  slug: string;
  w: string;
  h: string;
  fit: string;
  g: string;
  f: string;
  q: string;
  srcset: string;
  pregenerate: boolean;
};

type Draft = { preset: ImageTransformPreset | null; copyOf: ImageTransformPreset | null };

function toValues(source: ImageTransformPreset | null, name: string, slug: string): Values {
  const params = source?.params ?? {};
  const text = (key: string, fallback: string) =>
    params[key] === undefined ? fallback : String(params[key]);
  return {
    name,
    slug,
    w: text('w', ''),
    h: text('h', ''),
    fit: text('fit', 'cover'),
    g: text('g', 'focal'),
    f: text('f', 'auto'),
    q: text('q', 'auto'),
    srcset: (source?.srcset_widths ?? []).join(', '),
    pregenerate: source?.pregenerate ?? false,
  };
}

/** The managed keys replace those of the preset; others (`ar`, `bg`, …) are kept. */
function toParams(values: Values, previous: Params): Params {
  const params: Params = Object.fromEntries(
    Object.entries(previous).filter(([key]) => key !== 'w' && key !== 'h'),
  );
  for (const key of ['w', 'h'] as const) {
    const value = values[key].trim();
    if (value !== '') params[key] = Number(value);
  }
  params['fit'] = values.fit;
  params['g'] = values.g;
  params['f'] = values.f;
  params['q'] = /^\d+$/.test(values.q) ? Number(values.q) : values.q;
  return params;
}

function errorText(error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  return first ? `${first.field ? `${first.field}: ` : ''}${first.message}` : fallback;
}

function PresetEditor({
  api,
  draft,
  onClose,
}: {
  api: ApiClientOptions;
  draft: Draft;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const source = draft.preset ?? draft.copyOf;
  const { control, register, handleSubmit, formState } = useForm<Values>({
    defaultValues: toValues(
      source,
      draft.copyOf ? t(m.copySuffix, { name: draft.copyOf.name }) : (draft.preset?.name ?? ''),
      draft.copyOf ? `${draft.copyOf.slug}_copy`.slice(0, 48) : (draft.preset?.slug ?? ''),
    ),
  });
  const [error, setError] = useState<string | null>(null);
  const [sample, setSample] = useState<Asset | null>(null);
  const [picking, setPicking] = useState(false);
  const params = toParams(useWatch({ control }) as Values, source?.params ?? {});
  const preview = useQuery({
    ...operationQueryOptions(api, imageTransformPresetPreview, {
      params,
      asset_id: sample?.id ?? '',
    }),
    enabled: sample !== null,
  });
  const lockedSlug = draft.preset?.is_system === true;

  const submit = handleSubmit(async (values) => {
    setError(null);
    const srcset = values.srcset
      .split(/[\s,]+/)
      .filter((part) => part !== '')
      .map(Number);
    const body = {
      name: values.name,
      params: toParams(values, source?.params ?? {}),
      srcset_widths: srcset.length === 0 ? null : srcset,
      pregenerate: values.pregenerate,
    };
    try {
      if (draft.preset) {
        await callOperation(api, imageTransformPresetUpdate, {
          id: draft.preset.id,
          ...body,
          ...(lockedSlug ? {} : { slug: values.slug }),
        });
      } else {
        await callOperation(api, imageTransformPresetCreate, {
          ...body,
          slug: values.slug,
          ...(draft.copyOf ? { applies_to: draft.copyOf.applies_to } : {}),
        });
      }
      await queryClient.invalidateQueries({ queryKey: presetsQuery(api).queryKey });
      onClose();
    } catch (caught) {
      setError(errorText(caught, t(m.failed)));
    }
  });

  const select = (name: 'fit' | 'g' | 'f', label: string, options: Record<string, unknown>) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{label}</span>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <Select
            aria-label={label}
            value={field.value}
            onValueChange={field.onChange}
            options={Object.entries(options).map(([value, message]) => ({
              value,
              label: t(message as Parameters<typeof t>[0]),
            }))}
          />
        )}
      />
    </label>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.editorTitle)}
      variant="large"
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={formState.isSubmitting}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-6 text-sm">
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.name)}</span>
            <Input {...register('name')} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.slug)}</span>
            <Input disabled={lockedSlug} {...register('slug')} />
            <span className="text-muted-fg text-xs">
              {t(lockedSlug ? m.slugLocked : m.slugHint)}
            </span>
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t(m.width)}</span>
              <Input inputMode="numeric" {...register('w')} />
            </label>
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t(m.height)}</span>
              <Input inputMode="numeric" {...register('h')} />
            </label>
          </div>
          {select('fit', t(m.fit), m.fitOptions)}
          {select('g', t(m.gravity), m.gravityOptions)}
          {select('f', t(m.format), m.formatOptions)}
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.quality)}</span>
            <Input {...register('q')} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="font-medium">{t(m.srcsetWidths)}</span>
            <Input {...register('srcset')} />
          </label>
          <label className="flex items-center gap-2">
            <Controller
              control={control}
              name="pregenerate"
              render={({ field }) => (
                <Switch checked={field.value} onCheckedChange={field.onChange} />
              )}
            />
            {t(m.pregenerateToggle)}
          </label>
          {error ? (
            <p role="alert" className="text-bad-fg text-xs">
              {error}
            </p>
          ) : null}
        </div>
        <section aria-label={t(m.preview)} className="flex flex-col gap-3">
          <Button
            onClick={() => {
              setPicking(true);
            }}
          >
            {t(m.previewPick)}
          </Button>
          {preview.data ? (
            <>
              <img
                src={preview.data.url}
                alt={t(m.previewAlt)}
                className="border-border max-h-80 self-start border object-contain"
              />
              <span className="text-muted-fg num text-xs">
                {t(m.previewSize, {
                  width: preview.data.width,
                  height: preview.data.height,
                  kb: Math.round(preview.data.bytes_estimate / 1024),
                })}
              </span>
              <code className="text-muted-fg text-xs break-all">{preview.data.url}</code>
            </>
          ) : null}
        </section>
      </div>
      <AssetPicker
        api={api}
        open={picking}
        onOpenChange={setPicking}
        acceptKinds={['image']}
        onConfirm={(assets) => {
          setSample(assets[0] ?? null);
          setPicking(false);
        }}
      />
    </Dialog>
  );
}

/** `/settings/media/presets` (F09 §12.8). */
export function ImagePresetsPage() {
  const t = useT();
  const format = useFormat();
  const api = useMediaApi();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data } = useSuspenseQuery(presetsQuery(api));
  const canWrite = can(dashboard.permissions, 'assets:settings');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<ImageTransformPreset | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const presets = data.items;
  const pregenerated = presets.filter((preset) => preset.pregenerate).length;

  const remove = async (preset: ImageTransformPreset) => {
    try {
      await callOperation(api, imageTransformPresetDelete, { id: preset.id });
      await queryClient.invalidateQueries({ queryKey: presetsQuery(api).queryKey });
      setMessage({ ok: true, text: t(m.deleted) });
    } catch (error) {
      setMessage({ ok: false, text: errorText(error, t(m.failed)) });
    }
  };

  return (
    <>
      <PageHeader
        title={t(m.title)}
        actions={
          canWrite ? (
            <Button
              variant="primary"
              onClick={() => {
                setDraft({ preset: null, copyOf: null });
              }}
            >
              {t(m.create)}
            </Button>
          ) : null
        }
      />
      <div className="surface-card m-6 flex flex-col gap-4 overflow-x-auto p-5">
        <p className="text-muted-fg text-sm">{t(m.intro)}</p>
        <p className="num text-sm">
          {t(m.pregenerateCount, { count: pregenerated, max: MAX_PREGENERATED })}
        </p>
        {message ? (
          <p
            role={message.ok ? 'status' : 'alert'}
            className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
          >
            {message.text}
          </p>
        ) : null}
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.name)}</th>
              <th className="py-1 font-normal">{t(m.slug)}</th>
              <th className="py-1 font-normal">{t(m.params)}</th>
              <th className="py-1 font-normal" />
              <th className="py-1 font-normal">{t(m.updated)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {presets.map((preset) => (
              <tr key={preset.id} className="border-border border-t">
                <td className="py-2">{preset.name}</td>
                <td className="py-2">
                  <code className="num">{t(m.slugCode, { slug: preset.slug })}</code>
                </td>
                <td className="num py-2">{paramsSummary(preset.params)}</td>
                <td className="flex gap-1 py-2">
                  {preset.pregenerate ? (
                    <StatusBadge tone="info">{t(m.pregenerate)}</StatusBadge>
                  ) : null}
                  {preset.is_system ? (
                    <StatusBadge tone="neutral">{t(m.system)}</StatusBadge>
                  ) : null}
                </td>
                <td className="text-muted-fg py-2">{format.date(preset.updated_at)}</td>
                <td className="py-2 text-right">
                  {canWrite ? (
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        aria-label={t(m.edit, { name: preset.name })}
                        onClick={() => {
                          setDraft({ preset, copyOf: null });
                        }}
                      >
                        {t(m.editShort)}
                      </Button>
                      <Button
                        size="sm"
                        aria-label={t(m.duplicate, { name: preset.name })}
                        onClick={() => {
                          setDraft({ preset: null, copyOf: preset });
                        }}
                      >
                        {t(m.duplicateShort)}
                      </Button>
                      {preset.is_system ? null : (
                        <Button
                          size="sm"
                          variant="danger"
                          aria-label={t(m.delete, { name: preset.name })}
                          onClick={() => {
                            setDeleting(preset);
                          }}
                        >
                          {t(m.deleteShort)}
                        </Button>
                      )}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {draft ? (
        <PresetEditor
          key={draft.preset?.id ?? draft.copyOf?.id ?? 'new'}
          api={api}
          draft={draft}
          onClose={() => {
            setDraft(null);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.deleteTitle)}
        body={t(m.deleteBody, { slug: deleting?.slug ?? '' })}
        confirmLabel={t(m.delete, { name: deleting?.name ?? '' })}
        destructive
        onConfirm={() => {
          const preset = deleting;
          setDeleting(null);
          if (preset) void remove(preset);
        }}
      />
    </>
  );
}
