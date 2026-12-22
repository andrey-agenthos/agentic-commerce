import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  templateArchive,
  templateDraftSave,
  templatePublish,
  richTextFromLiquid,
  richTextToLiquid,
  type EmailBlock,
  type TemplateDetail,
  type TemplateVersion,
} from '@commerce/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import { useTechnicalDetails } from '../../../shared/preferences';
import { Button, Input, PageHeader, Select, StatusBadge, Textarea } from '../../../shared/ui';
import { templateQuery } from '../api/queries';
import { EmailBuilder } from '../components/email-builder';
import { RichTextField } from '../components/rich-text-field';
import { TemplatePreview, TestSendDialog } from '../components/template-preview';
import { isComplete } from '../lib/blocks';
import { hasFallbacks } from '../lib/rich-text';
import { templatesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/templates/$templateId');

type Content = Record<string, unknown>;
/** The editable fields of one locale; channels without dedicated fields are edited as JSON. */
type LocaleFields = {
  subject: string;
  preheader: string;
  html: string;
  text: string;
  body: string;
  title: string;
  json: string;
  blocks: EmailBlock[];
};
type Values = { default_locale: string; fields: Record<string, LocaleFields> };

const str = (value: unknown) => (typeof value === 'string' ? value : '');

function toFields(content: Content): LocaleFields {
  return {
    subject: str(content['subject']),
    preheader: str(content['preheader']),
    html: str((content['body'] as { html?: unknown } | undefined)?.html),
    text: str(content['text']),
    body: str(content['body']),
    title: str(content['title']),
    json: JSON.stringify(content, null, 2),
    blocks: (content['body'] as { blocks?: EmailBlock[] } | undefined)?.blocks ?? [],
  };
}

function toContent(
  channel: TemplateDetail['channel'],
  kind: TemplateDetail['kind'],
  editor: TemplateDetail['editor'],
  fields: LocaleFields,
): Content {
  if (channel === 'email') {
    const body =
      editor === 'visual'
        ? { type: 'visual', blocks: fields.blocks }
        : { type: 'code', html: fields.html };
    if (kind !== 'message') return { body };
    return {
      subject: fields.subject,
      preheader: fields.preheader === '' ? null : fields.preheader,
      body,
      text: fields.text === '' ? null : fields.text,
    };
  }
  if (channel === 'sms') return { body: fields.body };
  return JSON.parse(fields.json) as Content;
}

/** F19 §12.13 template code editor: per-locale content, lint, preview, publish and test send. */
export function TemplateEditorPage() {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: template } = useSuspenseQuery(templateQuery(api, environmentId, params.templateId));
  const writable = can(dashboard.permissions, 'templates:write');
  const [technical] = useTechnicalDetails(api, environmentId);
  const current: TemplateVersion | null = template.draft_version ?? template.published_version;
  const contents = current?.contents ?? {};
  const [locale, setLocale] = useState(current?.default_locale ?? Object.keys(contents)[0] ?? 'en');
  const [newLocale, setNewLocale] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const { control, register, handleSubmit, getValues, setValue } = useForm<Values>({
    defaultValues: {
      default_locale: current?.default_locale ?? locale,
      fields: Object.fromEntries(
        Object.entries(contents).map(([key, content]) => [key, toFields(content)]),
      ),
    },
  });
  const watchedFields = useWatch({ control, name: 'fields' });
  const defaultLocale = useWatch({ control, name: 'default_locale' });
  const locales = Object.keys(watchedFields);
  const scoped = { ...api, environmentId };
  const failed = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.failed));
  };
  const refresh = () => queryClient.invalidateQueries();

  const save = useMutation({
    mutationFn: (values: Values) => {
      const built: Record<string, Content> = {};
      for (const [key, fields] of Object.entries(values.fields)) {
        try {
          built[key] = toContent(template.channel, template.kind, template.editor, fields);
        } catch {
          throw new Error(t(m.editor.jsonInvalid));
        }
      }
      return callOperation(scoped, templateDraftSave, {
        id: template.id,
        default_locale: values.default_locale,
        contents: built,
      });
    },
    onMutate: () => {
      setProblem(null);
      setNotice(null);
    },
    onSuccess: async () => {
      setNotice(t(m.editor.saved));
      await refresh();
    },
    onError: (error: unknown) => {
      if (error instanceof ApiRequestError) failed(error);
      else setProblem(error instanceof Error ? error.message : t(m.failed));
    },
  });
  const publish = useMutation({
    mutationFn: () => callOperation(scoped, templatePublish, { id: template.id }),
    onMutate: () => {
      setProblem(null);
      setNotice(null);
    },
    onSuccess: async (version) => {
      setNotice(t(m.editor.published, { version: version.version_number }));
      await refresh();
    },
    onError: failed,
  });
  const archive = useMutation({
    mutationFn: () =>
      callOperation(scoped, templateArchive, {
        id: template.id,
        archived: template.status === 'active',
      }),
    onSuccess: refresh,
    onError: failed,
  });

  const lint = current?.lint ?? { errors: [], warnings: [] };
  const lintText = (code: string, fallback: string) =>
    code in m.lint.code ? t(m.lint.code[code as keyof typeof m.lint.code]) : fallback;
  const field = <Name extends keyof LocaleFields>(name: Name) =>
    `fields.${locale}.${name}` as const;
  const isEmail = template.channel === 'email';
  const visual = template.editor === 'visual';
  // A visual email is saved only when every block is filled in.
  const unfinished =
    visual &&
    Object.values(watchedFields).some(
      (fields) =>
        !fields.blocks.every(isComplete) ||
        [fields.subject, fields.preheader].some(
          (value) => !hasFallbacks(richTextFromLiquid(value) ?? []),
        ),
    );

  return (
    <>
      <PageHeader
        title={template.name}
        actions={
          <span className="flex flex-wrap justify-end gap-2">
            <Button asChild>
              <Link
                to="/$orgSlug/$storeSlug/$envSlug/templates"
                params={{
                  orgSlug: params.orgSlug,
                  storeSlug: params.storeSlug,
                  envSlug: params.envSlug,
                }}
                search={{
                  tab: template.kind === 'message' ? template.channel : 'layouts',
                }}
              >
                {t(m.editor.back)}
              </Link>
            </Button>
            {writable ? (
              <>
                <Button
                  disabled={archive.isPending}
                  onClick={() => {
                    archive.mutate();
                  }}
                >
                  {t(template.status === 'active' ? m.editor.archive : m.editor.restore)}
                </Button>
                {template.kind === 'message' &&
                (template.channel === 'email' || template.channel === 'sms') ? (
                  <Button
                    onClick={() => {
                      setTesting(true);
                    }}
                  >
                    {t(m.editor.testSend)}
                  </Button>
                ) : null}
                <Button
                  disabled={save.isPending || unfinished}
                  onClick={() => {
                    void handleSubmit((values) => {
                      save.mutate(values);
                    })();
                  }}
                >
                  {t(m.editor.save)}
                </Button>
                <Button
                  variant="primary"
                  disabled={publish.isPending || template.draft_version === null}
                  onClick={() => {
                    publish.mutate();
                  }}
                >
                  {t(m.editor.publish)}
                </Button>
              </>
            ) : null}
          </span>
        }
      />
      <div className="grid gap-4 p-4 sm:p-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-3">
          {problem !== null ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}
          {notice !== null ? (
            <p role="status" className="text-ok-fg text-sm">
              {notice}
            </p>
          ) : null}
          {writable ? null : <p className="text-muted-fg text-sm">{t(m.editor.readOnly)}</p>}
          <p className="text-muted-fg text-xs">
            {current
              ? t(current.status === 'draft' ? m.editor.draftOf : m.editor.version, {
                  version: current.version_number,
                })
              : null}
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex flex-col gap-1 text-sm">
              <span>{t(m.editor.locale)}</span>
              <Select
                aria-label={t(m.editor.locale)}
                value={locale}
                onValueChange={setLocale}
                options={locales.map((value) => ({ value, label: value }))}
              />
            </div>
            <div className="flex flex-col gap-1 text-sm">
              <span>{t(m.editor.defaultLocale)}</span>
              <Select
                aria-label={t(m.editor.defaultLocale)}
                value={defaultLocale}
                onValueChange={(value) => {
                  setValue('default_locale', value);
                }}
                options={locales.map((value) => ({ value, label: value }))}
              />
            </div>
            {writable ? (
              <>
                <Input
                  aria-label={t(m.editor.addLocaleLabel)}
                  className="num w-28"
                  value={newLocale}
                  onChange={(event) => {
                    setNewLocale(event.target.value);
                  }}
                />
                <Button
                  disabled={newLocale.trim().length < 2 || locales.includes(newLocale.trim())}
                  onClick={() => {
                    const code = newLocale.trim();
                    const source = getValues(`fields.${locale}`);
                    setValue(`fields.${code}`, { ...source });
                    setLocale(code);
                    setNewLocale('');
                  }}
                >
                  {t(m.editor.addLocale)}
                </Button>
              </>
            ) : null}
          </div>
          <fieldset key={locale} disabled={!writable} className="flex flex-col gap-3">
            {isEmail && template.kind === 'message' ? (
              <>
                {(['subject', 'preheader'] as const).map((name) => (
                  <Controller
                    key={name}
                    control={control}
                    name={field(name)}
                    render={({ field: input }) => {
                      const label = t(name === 'subject' ? m.editor.subject : m.editor.preheader);
                      const parts = visual ? richTextFromLiquid(input.value) : null;
                      // Hand-written Liquid (from the API) stays in a plain input.
                      return parts ? (
                        <RichTextField
                          label={label}
                          disabled={!writable}
                          value={parts}
                          onChange={(next) => {
                            input.onChange(richTextToLiquid(next));
                          }}
                        />
                      ) : (
                        <label className="flex flex-col gap-1 text-sm">
                          {label}
                          <Input maxLength={2000} {...input} />
                        </label>
                      );
                    }}
                  />
                ))}
              </>
            ) : null}
            {visual ? (
              <Controller
                control={control}
                name={field('blocks')}
                render={({ field: input }) => (
                  <EmailBuilder
                    blocks={input.value}
                    onChange={input.onChange}
                    marketing={template.category === 'marketing'}
                    context={{ client: api, environmentId, disabled: !writable, technical }}
                  />
                )}
              />
            ) : !technical && template.channel !== 'sms' ? (
              <p className="border-border bg-panel text-muted-fg rounded-lg border p-3 text-sm">
                {t(m.editor.codeHidden)}
              </p>
            ) : isEmail ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.editor.html)}
                <Textarea className="num min-h-80 text-xs" {...register(field('html'))} />
              </label>
            ) : template.channel === 'sms' ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.editor.body)}
                <Textarea className="num min-h-40 text-xs" {...register(field('body'))} />
              </label>
            ) : (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.editor.json)}
                <Textarea className="num min-h-80 text-xs" {...register(field('json'))} />
              </label>
            )}
            {isEmail && template.kind === 'message' && (!visual || technical) ? (
              <label className="flex flex-col gap-1 text-sm">
                {t(m.editor.text)}
                <Textarea className="num min-h-24 text-xs" {...register(field('text'))} />
              </label>
            ) : null}
          </fieldset>
        </div>
        <div className="flex flex-col gap-4">
          <section
            aria-label={t(m.lint.title)}
            className="border-border bg-panel flex flex-col gap-2 rounded-lg border p-4 text-sm"
          >
            <h2 className="font-medium">{t(m.lint.title)}</h2>
            {lint.errors.length === 0 && lint.warnings.length === 0 ? (
              <p className="text-muted-fg">{t(m.lint.clean)}</p>
            ) : null}
            {[
              ...lint.errors.map((finding) => ({ finding, tone: 'bad' as const })),
              ...lint.warnings.map((finding) => ({ finding, tone: 'warn' as const })),
            ].map(({ finding, tone }, index) => (
              <div key={`${finding.code}-${String(index)}`} className="flex items-start gap-2">
                <StatusBadge tone={tone}>
                  {t(tone === 'bad' ? m.lint.errors : m.lint.warnings)}
                </StatusBadge>
                <span>
                  {lintText(finding.code, finding.message)}
                  {finding.locale !== null ? (
                    <span className="text-muted-fg num block text-xs">
                      {t(m.lint.where, { locale: finding.locale, field: finding.field ?? '' })}
                    </span>
                  ) : null}
                </span>
              </div>
            ))}
          </section>
          {template.kind === 'message' ? (
            <TemplatePreview
              client={api}
              environmentId={environmentId}
              templateId={template.id}
              locale={locale}
              visual={visual}
            />
          ) : null}
        </div>
      </div>
      {testing ? (
        <TestSendDialog
          client={api}
          environmentId={environmentId}
          templateId={template.id}
          locale={locale}
          onClose={() => {
            setTesting(false);
          }}
        />
      ) : null}
    </>
  );
}
