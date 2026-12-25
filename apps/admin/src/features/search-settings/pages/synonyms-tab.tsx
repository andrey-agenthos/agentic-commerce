import { callOperation } from '@commerce/api-client';
import {
  SYNONYM_TYPE_VALUES,
  searchSynonymBulkImport,
  searchSynonymCreate,
  searchSynonymDelete,
  searchSynonymList,
  searchSynonymUpdate,
  type SearchSynonym,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Controller, useController, useForm, useFormContext, useWatch } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, Input, Select, Switch, Textarea } from '../../../shared/ui';
import { synonymsQuery } from '../api/queries';
import { Labeled, TermsInput } from '../components/inputs';
import { SettingsForm, SettingsSection } from '../components/settings-form';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { errorText, firstError } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import type { ListTabProps } from '../lib/search-schema';
import type { SettingsValues } from '../lib/settings';

/** Settings › Search › Synonyms & Stop words (§12.11). */
export function SynonymsTab({ channel, ...list }: ListTabProps & { channel: string | null }) {
  const t = useT();
  return (
    <SettingsForm channel={channel} sections={['stop_words']} before={<SynonymList {...list} />}>
      <SettingsSection section="stop_words" title={t(m.stopWords.title)}>
        <p className="text-muted-fg text-xs">{t(m.stopWords.hint)}</p>
        <StopWords />
      </SettingsSection>
    </SettingsForm>
  );
}

/** The text a set shows: "a, b" or "a, b → c". */
export function termsText(t: ReturnType<typeof useT>, synonym: SearchSynonym): string {
  return synonym.type === 'equivalent'
    ? (synonym.terms ?? []).join(', ')
    : t(m.synonyms.oneWay, {
        from: (synonym.input_terms ?? []).join(', '),
        to: (synonym.synonyms ?? []).join(', '),
      });
}

type Editing = { synonym: SearchSynonym | null } | null;

function SynonymList({ search, setSearch }: ListTabProps) {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const { dashboard, canWrite } = useSearchContext();
  const queryClient = useQueryClient();
  const filter = {
    ...(search.q ? { search: search.q } : {}),
    ...(search.locale ? { locale: search.locale } : {}),
    ...(search.type ? { type: search.type } : {}),
  };
  const synonyms = useQuery(synonymsQuery(api, filter));
  const [editing, setEditing] = useState<Editing>(null);
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<SearchSynonym | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [searchSynonymList.name] });

  const toggle = async (synonym: SearchSynonym, enabled: boolean) => {
    setMessage(null);
    try {
      await callOperation(api, searchSynonymUpdate, {
        id: synonym.id,
        expected_version: synonym.version,
        is_enabled: enabled,
      });
      await refresh();
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };
  const remove = async (synonym: SearchSynonym) => {
    setMessage(null);
    try {
      await callOperation(api, searchSynonymDelete, { id: synonym.id });
      await refresh();
      setMessage({ ok: true, text: t(m.synonyms.deleted) });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };

  return (
    <section
      aria-label={t(m.synonyms.title)}
      className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 p-4 lg:p-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">{t(m.synonyms.title)}</h2>
        <Input
          aria-label={t(m.common.search)}
          placeholder={t(m.common.search)}
          className="w-48"
          defaultValue={search.q ?? ''}
          onChange={(event) => {
            const q = event.target.value.trim();
            setSearch({ q: q === '' ? undefined : q });
          }}
        />
        <Select
          aria-label={t(m.synonyms.filterLocale)}
          className="w-40"
          value={search.locale ?? ''}
          onValueChange={(value) => {
            setSearch({ locale: value === '' ? undefined : value });
          }}
          options={[
            { value: '', label: t(m.common.allLocales) },
            ...dashboard.content_locales.map((code) => ({ value: code, label: code })),
          ]}
        />
        <Select
          aria-label={t(m.synonyms.filterType)}
          className="w-40"
          value={search.type ?? ''}
          onValueChange={(value) => {
            setSearch({ type: value === '' ? undefined : value });
          }}
          options={[
            { value: '', label: t(m.common.all) },
            ...SYNONYM_TYPE_VALUES.map((value) => ({ value, label: t(m.synonymTypes[value]) })),
          ]}
        />
        {canWrite ? (
          <>
            <Button
              onClick={() => {
                setImporting(true);
              }}
            >
              {t(m.synonyms.import)}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setEditing({ synonym: null });
              }}
            >
              {t(m.synonyms.create)}
            </Button>
          </>
        ) : null}
      </div>
      {message ? (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={message.ok ? 'text-sm' : 'text-bad-fg text-sm'}
        >
          {message.text}
        </p>
      ) : null}
      {synonyms.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.common.loadFailed)}
        </p>
      ) : synonyms.data && synonyms.data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.common.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.synonyms.type)}</th>
              <th className="py-1 font-normal">{t(m.synonyms.terms)}</th>
              <th className="py-1 font-normal">{t(m.synonyms.locale)}</th>
              <th className="py-1 font-normal">{t(m.common.enabled)}</th>
              <th className="py-1 font-normal">{t(m.synonyms.source)}</th>
              <th className="py-1 font-normal">{t(m.common.updated)}</th>
              <th className="py-1 font-normal">
                <span className="sr-only">{t(m.common.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {(synonyms.data?.items ?? []).map((synonym) => {
              const terms = termsText(t, synonym);
              return (
                <tr key={synonym.id} className="border-border border-t">
                  <td className="py-2">{t(m.synonymTypes[synonym.type])}</td>
                  <td className="py-2">{terms}</td>
                  <td className="num py-2">{synonym.locale ?? t(m.common.allLocales)}</td>
                  <td className="py-2">
                    <Switch
                      aria-label={t(m.synonyms.toggleLabel, { terms })}
                      checked={synonym.is_enabled}
                      disabled={!canWrite}
                      onCheckedChange={(checked) => {
                        void toggle(synonym, checked);
                      }}
                    />
                  </td>
                  <td className="py-2">{t(m.synonymSources[synonym.source])}</td>
                  <td className="text-muted-fg py-2">{format.date(synonym.updated_at)}</td>
                  <td className="py-2 text-right">
                    {canWrite ? (
                      <span className="inline-flex gap-1">
                        <Button
                          size="sm"
                          aria-label={t(m.synonyms.editLabel, { terms })}
                          onClick={() => {
                            setEditing({ synonym });
                          }}
                        >
                          {t(m.common.edit)}
                        </Button>
                        <Button
                          size="sm"
                          variant="danger-outline"
                          aria-label={t(m.synonyms.deleteLabel, { terms })}
                          onClick={() => {
                            setDeleting(synonym);
                          }}
                        >
                          {t(m.common.delete)}
                        </Button>
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {editing ? (
        <SynonymDialog
          key={editing.synonym?.id ?? 'new'}
          synonym={editing.synonym}
          onClose={(saved) => {
            setEditing(null);
            if (saved) {
              void refresh();
              setMessage({ ok: true, text: t(m.synonyms.created) });
            }
          }}
        />
      ) : null}
      {importing ? (
        <ImportDialog
          onClose={(text) => {
            setImporting(false);
            if (text) {
              void refresh();
              setMessage({ ok: true, text });
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.synonyms.deleteTitle)}
        body={t(m.synonyms.deleteBody, { terms: deleting ? termsText(t, deleting) : '' })}
        confirmLabel={t(m.common.delete)}
        destructive
        onConfirm={() => {
          const synonym = deleting;
          setDeleting(null);
          if (synonym) void remove(synonym);
        }}
      />
    </section>
  );
}

type SynonymValues = {
  type: SearchSynonym['type'];
  terms: string[];
  input_terms: string[];
  synonyms: string[];
  locale: string;
  is_enabled: boolean;
  note: string;
};

export function SynonymDialog({
  synonym,
  queries,
  onClose,
}: {
  synonym: SearchSynonym | null;
  /** A new one-way set for these queries (Search insights). */
  queries?: readonly string[];
  onClose: (saved: boolean) => void;
}) {
  const t = useT();
  const api = useSearchApi();
  const { dashboard } = useSearchContext();
  const ids = useId();
  const [error, setError] = useState<string | null>(null);
  const { control, handleSubmit, formState } = useForm<SynonymValues>({
    defaultValues: {
      type: synonym?.type ?? (queries === undefined ? 'equivalent' : 'one_way'),
      terms: synonym?.terms ?? [],
      input_terms: synonym?.input_terms ?? [...(queries ?? [])],
      synonyms: synonym?.synonyms ?? [],
      locale: synonym?.locale ?? '',
      is_enabled: synonym?.is_enabled ?? true,
      note: synonym?.note ?? '',
    },
  });
  const type = useWatch({ control, name: 'type' });

  const submit = handleSubmit(async (values) => {
    setError(null);
    const equivalent = values.type === 'equivalent';
    const body = {
      type: values.type,
      locale: values.locale === '' ? null : values.locale,
      terms: equivalent ? values.terms : null,
      input_terms: equivalent ? null : values.input_terms,
      synonyms: equivalent ? null : values.synonyms,
      is_enabled: values.is_enabled,
      note: values.note.trim() === '' ? null : values.note.trim(),
    };
    try {
      if (synonym) {
        await callOperation(api, searchSynonymUpdate, {
          id: synonym.id,
          expected_version: synonym.version,
          ...body,
        });
      } else {
        await callOperation(api, searchSynonymCreate, body);
      }
      onClose(true);
    } catch (caught) {
      setError(
        firstError(caught)?.code === 'UNIQUE' ? t(m.synonyms.duplicate) : errorText(t, caught),
      );
    }
  });

  const terms = (name: 'terms' | 'input_terms' | 'synonyms', label: string) => (
    <Labeled id={`${ids}-${name}`} label={label} hint={t(m.common.termsHint)}>
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <TermsInput
            id={`${ids}-${name}`}
            label={label}
            value={field.value}
            onChange={field.onChange}
          />
        )}
      />
    </Labeled>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(false);
      }}
      title={t(m.synonyms.editTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(false);
            }}
          >
            {t(m.common.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={formState.isSubmitting}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.synonyms.saveSynonym)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Labeled id={`${ids}-type`} label={t(m.synonyms.type)}>
          <Controller
            control={control}
            name="type"
            render={({ field }) => (
              <Select
                id={`${ids}-type`}
                value={field.value}
                onValueChange={field.onChange}
                options={SYNONYM_TYPE_VALUES.map((value) => ({
                  value,
                  label: t(m.synonymTypes[value]),
                }))}
              />
            )}
          />
        </Labeled>
        {type === 'equivalent' ? (
          terms('terms', t(m.synonyms.terms))
        ) : (
          <>
            {terms('input_terms', t(m.synonyms.inputTerms))}
            {terms('synonyms', t(m.synonyms.synonymTerms))}
          </>
        )}
        <Labeled id={`${ids}-locale`} label={t(m.synonyms.locale)}>
          <Controller
            control={control}
            name="locale"
            render={({ field }) => (
              <Select
                id={`${ids}-locale`}
                value={field.value}
                onValueChange={field.onChange}
                options={[
                  { value: '', label: t(m.common.allLocales) },
                  ...dashboard.content_locales.map((code) => ({ value: code, label: code })),
                ]}
              />
            )}
          />
        </Labeled>
        <label className="flex items-center gap-2 text-sm">
          <Controller
            control={control}
            name="is_enabled"
            render={({ field }) => (
              <Switch checked={field.value} onCheckedChange={field.onChange} />
            )}
          />
          {t(m.common.enabled)}
        </label>
        <Labeled id={`${ids}-note`} label={t(m.synonyms.note)}>
          <Controller
            control={control}
            name="note"
            render={({ field }) => (
              <Textarea id={`${ids}-note`} rows={2} value={field.value} onChange={field.onChange} />
            )}
          />
        </Labeled>
        {error ? (
          <p role="alert" className="text-bad-fg text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Lines of a pasted import: "a, b" (equivalent) or "a => b, c" (one way). */
export function parseSynonymLines(text: string, locale: string | null) {
  const split = (part: string) =>
    part
      .split(',')
      .map((term) => term.trim())
      .filter((term) => term !== '');
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const [from, to] = line.split('=>');
      return to === undefined
        ? { type: 'equivalent' as const, locale, terms: split(line) }
        : {
            type: 'one_way' as const,
            locale,
            input_terms: split(from ?? ''),
            synonyms: split(to),
          };
    });
}

function ImportDialog({ onClose }: { onClose: (result: string | null) => void }) {
  const t = useT();
  const api = useSearchApi();
  const { dashboard } = useSearchContext();
  const ids = useId();
  const [text, setText] = useState('');
  const [locale, setLocale] = useState('');
  const [mode, setMode] = useState<'append' | 'replace_locale'>('append');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setError(null);
    const rows = parseSynonymLines(text, locale === '' ? null : locale);
    if (rows.length === 0) return;
    setBusy(true);
    try {
      const result = await callOperation(api, searchSynonymBulkImport, { mode, rows });
      onClose(
        t(m.synonyms.importDone, {
          created: result.created,
          updated: result.updated,
          failed: result.errors.length,
        }),
      );
    } catch (caught) {
      setError(errorText(t, caught));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(null);
      }}
      title={t(m.synonyms.importTitle)}
      description={t(m.synonyms.importHelp)}
      footer={
        <>
          <Button
            onClick={() => {
              onClose(null);
            }}
          >
            {t(m.common.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => {
              void run();
            }}
          >
            {t(m.synonyms.importRun)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Labeled id={`${ids}-lines`} label={t(m.synonyms.importLines)}>
          <Textarea
            id={`${ids}-lines`}
            rows={8}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </Labeled>
        <div className="grid grid-cols-2 gap-3">
          <Labeled id={`${ids}-locale`} label={t(m.synonyms.locale)}>
            <Select
              id={`${ids}-locale`}
              value={locale}
              onValueChange={setLocale}
              options={[
                { value: '', label: t(m.common.allLocales) },
                ...dashboard.content_locales.map((code) => ({ value: code, label: code })),
              ]}
            />
          </Labeled>
          <Labeled id={`${ids}-mode`} label={t(m.synonyms.importMode)}>
            <Select
              id={`${ids}-mode`}
              value={mode}
              onValueChange={(value) => {
                setMode(value === 'replace_locale' ? 'replace_locale' : 'append');
              }}
              options={[
                { value: 'append', label: t(m.synonyms.importAppend) },
                { value: 'replace_locale', label: t(m.synonyms.importReplace) },
              ]}
            />
          </Labeled>
        </div>
        {error ? (
          <p role="alert" className="text-bad-fg text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

const DEFAULT_ENTRY = { use_default: true, add: [] as string[], remove: [] as string[] };

/** Stop words per locale: the built-in list on or off, words added, built-in words removed. */
function StopWords() {
  const t = useT();
  const readOnly = useReadOnly();
  const { dashboard } = useSearchContext();
  const { control } = useFormContext<SettingsValues>();
  const { field } = useController({ control, name: 'stop_words' });
  const value = field.value ?? {};
  const locales = [...new Set([...dashboard.content_locales, ...Object.keys(value)])];
  return (
    <div className="flex flex-col gap-4">
      {locales.map((locale) => {
        const entry = value[locale] ?? DEFAULT_ENTRY;
        const set = (patch: Partial<typeof DEFAULT_ENTRY>) => {
          field.onChange({ ...value, [locale]: { ...entry, ...patch } });
        };
        return (
          <div key={locale} className="flex flex-col gap-2">
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={entry.use_default}
                disabled={readOnly}
                onCheckedChange={(checked) => {
                  set({ use_default: checked });
                }}
              />
              {t(m.stopWords.useDefault, { locale })}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <TermsInput
                label={t(m.stopWords.add, { locale })}
                showLabel
                value={entry.add}
                disabled={readOnly}
                onChange={(add) => {
                  set({ add });
                }}
              />
              <TermsInput
                label={t(m.stopWords.remove, { locale })}
                showLabel
                value={entry.remove}
                disabled={readOnly}
                onChange={(remove) => {
                  set({ remove });
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}
