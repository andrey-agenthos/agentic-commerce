import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  LICENSE_TYPES,
  assetRevertVersion,
  assetTranslate,
  assetUpdate,
  type Asset,
  type AssetTranslation,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  DatePicker,
  Dialog,
  EmptyPanel,
  Input,
  Select,
  StatusBadge,
  Textarea,
  useFailureToast,
  useToast,
} from '../../../shared/ui';
import { translationsQuery, usagesQuery, versionsQuery } from '../api/queries';
import { mediaMessages as m } from '../lib/messages';
import { refreshAssets } from './delete-dialog';

type TabProps = { api: ApiClientOptions; asset: Asset; canWrite: boolean };

function codeOf(error: unknown): string {
  return error instanceof ApiRequestError ? (error.code ?? '') : '';
}

/** §12.2 tab 3: where the asset is used. */
export function UsageTab({ api, asset }: TabProps) {
  const t = useT();
  const usages = useQuery(usagesQuery(api, asset.id));
  const items = usages.data?.items ?? [];
  if (usages.isPending) return null;
  if (items.length === 0) return <EmptyPanel title={t(m.usageEmpty)} />;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm font-medium">
        {t(m.usageHeader, { count: usages.data?.total ?? items.length })}
      </p>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-border text-muted-fg border-b text-left text-xs">
            <th className="py-2">{t(m.usageEntity)}</th>
            <th>{t(m.usageField)}</th>
            <th>{t(m.usageLocale)}</th>
            <th>{t(m.usageStorefront)}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((usage) => (
            <tr key={usage.id} className="border-border border-b">
              <td className="py-2">
                {usage.url_in_dashboard ? (
                  <a className="underline" href={usage.url_in_dashboard}>
                    {usage.entity_label ?? usage.entity_id}
                  </a>
                ) : (
                  (usage.entity_label ?? usage.entity_id)
                )}
                <span className="text-muted-fg ml-2 text-xs">{usage.entity_type}</span>
              </td>
              <td>{usage.field}</td>
              <td>{usage.locale ?? ''}</td>
              <td>{usage.is_storefront_visible ? t(m.yes) : t(m.no)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** §12.2 tab 4: versions with revert. */
export function VersionsTab({ api, asset, canWrite }: TabProps) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const queryClient = useQueryClient();
  const failed = useFailureToast();
  const versions = useQuery(versionsQuery(api, asset.id));
  const [reverting, setReverting] = useState<number | null>(null);
  const revert = useMutation({
    mutationFn: (number: number) =>
      callOperation(api, assetRevertVersion, { id: asset.id, version_number: number }),
    onSuccess: async (_, number) => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.versionReverted, { number }) });
    },
    onError: failed,
  });
  const items = versions.data?.items ?? [];
  if (versions.isPending) return null;
  if (items.length === 0) return <EmptyPanel title={t(m.versionsEmpty)} />;
  return (
    <>
      <ul className="flex flex-col gap-2">
        {items.map((version) => (
          <li
            key={version.version_number}
            className="border-border flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm"
          >
            <span className="font-medium">
              {t(m.versionNumber, { number: version.version_number })}
            </span>
            {version.is_current ? <StatusBadge tone="ok">{t(m.versionCurrent)}</StatusBadge> : null}
            <span className="text-muted-fg num text-xs">{format.bytes(version.bytes)}</span>
            {version.width !== null && version.height !== null ? (
              <span className="text-muted-fg num text-xs">
                {t(m.dimensions, { width: version.width, height: version.height })}
              </span>
            ) : null}
            <span className="text-muted-fg text-xs">{format.dateTime(version.created_at)}</span>
            {version.change_note ? <span className="text-xs">{version.change_note}</span> : null}
            {version.purge_after ? (
              <span className="text-muted-fg text-xs">
                {t(m.versionPurge, { date: format.date(version.purge_after) })}
              </span>
            ) : null}
            {canWrite && !version.is_current && version.pipeline_state === 'done' ? (
              <Button
                size="sm"
                className="ml-auto"
                onClick={() => {
                  setReverting(version.version_number);
                }}
              >
                {t(m.versionRevert)}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={reverting !== null}
        onOpenChange={(open) => {
          if (!open) setReverting(null);
        }}
        title={t(m.versionRevertTitle, { number: reverting ?? 0 })}
        body={t(m.versionRevertBody)}
        confirmLabel={t(m.versionRevert)}
        onConfirm={() => {
          if (reverting !== null) revert.mutate(reverting);
        }}
      />
    </>
  );
}

/** §12.2 tab 2: one row per non-default content language. */
export function TranslationsTab({
  api,
  asset,
  canWrite,
  locales,
}: TabProps & { locales: readonly string[] }) {
  const t = useT();
  const translations = useQuery(translationsQuery(api, asset.id));
  const [editing, setEditing] = useState<string | null>(null);
  if (locales.length === 0) return <EmptyPanel title={t(m.translationsNone)} />;
  const byLocale = new Map((translations.data?.items ?? []).map((row) => [row.locale, row]));
  return (
    <>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-border text-muted-fg border-b text-left text-xs">
            <th className="py-2">{t(m.translationLocale)}</th>
            <th>{t(m.alt)}</th>
            <th>{t(m.titleField)}</th>
            <th>{t(m.translationStatus)}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {locales.map((locale) => {
            const row = byLocale.get(locale);
            return (
              <tr key={locale} className="border-border border-b">
                <td className="num py-2">{locale}</td>
                <td>{row?.alt ?? ''}</td>
                <td>{row?.title ?? ''}</td>
                <td className="flex items-center gap-1 py-2">
                  {row ? (
                    <StatusBadge tone={row.status === 'published' ? 'ok' : 'neutral'}>
                      {t(row.status === 'published' ? m.translationPublished : m.translationDraft)}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral">{t(m.translationMissing)}</StatusBadge>
                  )}
                  {row?.outdated ? (
                    <StatusBadge tone="warn">{t(m.translationOutdated)}</StatusBadge>
                  ) : null}
                </td>
                <td className="text-right">
                  {canWrite ? (
                    <Button
                      size="sm"
                      onClick={() => {
                        setEditing(locale);
                      }}
                    >
                      {t(m.translationEdit, { locale })}
                    </Button>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {editing === null ? null : (
        <TranslationDialog
          api={api}
          asset={asset}
          locale={editing}
          row={byLocale.get(editing)}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function TranslationDialog({
  api,
  asset,
  locale,
  row,
  onClose,
}: {
  api: ApiClientOptions;
  asset: Asset;
  locale: string;
  row: AssetTranslation | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [alt, setAlt] = useState(row?.alt ?? '');
  const [title, setTitle] = useState(row?.title ?? '');
  const [caption, setCaption] = useState(row?.caption ?? '');
  const [published, setPublished] = useState(row?.status !== 'draft');
  const save = useMutation({
    mutationFn: () =>
      callOperation(api, assetTranslate, {
        id: asset.id,
        locale,
        alt: alt.trim() === '' ? null : alt.trim(),
        title: title.trim() === '' ? null : title.trim(),
        caption: caption.trim() === '' ? null : caption.trim(),
        status: published ? 'published' : 'draft',
        translated_by: 'human',
      }),
    onSuccess: async () => {
      await refreshAssets(queryClient);
      onClose();
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.translationTitle, { locale })}
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.alt)}</span>
          <Textarea
            rows={2}
            value={alt}
            onChange={(event) => {
              setAlt(event.target.value);
            }}
          />
          {asset.alt ? <span className="text-muted-fg text-xs">{asset.alt}</span> : null}
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.titleField)}</span>
          <Input
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t(m.caption)}</span>
          <Textarea
            rows={2}
            value={caption}
            onChange={(event) => {
              setCaption(event.target.value);
            }}
          />
        </label>
        <label className="flex items-center gap-2">
          <Checkbox checked={published} onCheckedChange={setPublished} />
          {t(m.translationPublish)}
        </label>
        {save.isError ? (
          <p role="alert" className="text-bad-fg">
            {t(m.saveFailed, { code: codeOf(save.error) })}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** §12.2 tab 6: license and rights. */
export function RightsTab({ api, asset, canWrite }: TabProps) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [type, setType] = useState<Asset['license']['type']>(asset.license.type);
  const [credit, setCredit] = useState(asset.license.credit ?? '');
  const [holder, setHolder] = useState(asset.license.copyright_holder ?? '');
  const [url, setUrl] = useState(asset.license.url ?? '');
  const [expires, setExpires] = useState(asset.license.expires_on ?? '');
  const [notes, setNotes] = useState(asset.license.notes ?? '');
  const orNull = (text: string) => (text.trim() === '' ? null : text.trim());
  const save = useMutation({
    mutationFn: () =>
      callOperation(api, assetUpdate, {
        id: asset.id,
        expected_version: asset.version,
        license: {
          type,
          credit: orNull(credit),
          copyright_holder: orNull(holder),
          url: orNull(url),
          expires_on: orNull(expires),
          notes: orNull(notes),
        },
      }),
    onSuccess: async () => {
      await refreshAssets(queryClient);
      toast.show({ message: t(m.saved) });
    },
  });
  const text = (label: string, value: string, set: (value: string) => void) => (
    <label className="flex flex-col gap-1">
      <span className="font-medium">{label}</span>
      <Input
        value={value}
        disabled={!canWrite}
        onChange={(event) => {
          set(event.target.value);
        }}
      />
    </label>
  );
  return (
    <div className="flex max-w-xl flex-col gap-3 text-sm">
      {asset.license.status === 'expired' ? (
        <p role="status" className="bg-bad-bg text-bad-fg rounded-md px-3 py-2">
          {t(m.expiredBanner)}
        </p>
      ) : null}
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t(m.licenseType)}</span>
        <Select
          aria-label={t(m.licenseType)}
          value={type}
          disabled={!canWrite}
          onValueChange={(value) => {
            setType(value as Asset['license']['type']);
          }}
          options={LICENSE_TYPES.map((value) => ({ value, label: t(m.licenseTypes[value]) }))}
        />
      </label>
      {text(t(m.credit), credit, setCredit)}
      {text(t(m.copyrightHolder), holder, setHolder)}
      {text(t(m.licenseUrl), url, setUrl)}
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t(m.licenseExpires)}</span>
        <DatePicker
          aria-label={t(m.licenseExpires)}
          value={expires}
          disabled={!canWrite}
          onChange={setExpires}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t(m.rightsNotes)}</span>
        <Textarea
          rows={3}
          value={notes}
          disabled={!canWrite}
          onChange={(event) => {
            setNotes(event.target.value);
          }}
        />
      </label>
      {save.isError ? (
        <p role="alert" className="text-bad-fg">
          {t(m.saveFailed, { code: codeOf(save.error) })}
        </p>
      ) : null}
      {canWrite ? (
        <div>
          <Button
            variant="primary"
            disabled={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t(m.save)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
