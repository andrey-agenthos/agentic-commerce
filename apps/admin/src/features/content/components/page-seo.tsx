import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  seoAuditIssues,
  seoSettingsPreviewTitle,
  type DashboardContext,
  type Page,
} from '@commerce/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Controller, useFormState, useWatch, type Control } from 'react-hook-form';
import { Card, CheckboxField, Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { ImageField, useDebounced } from '../../../shared/inputs';
import { Input, StatusBadge, Textarea } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';
import { overridesFrom, type PageFormValues } from '../lib/page-form';
import { detailsText, SEVERITY_TONES } from '../lib/seo-audit-list';

const m = contentMessages.editor;
/** Search engines cut longer titles and descriptions. */
const SHOWN = { title: 60, description: 160 } as const;

type SeoProps = {
  control: Control<PageFormValues>;
  client: ApiClientOptions & { environmentId: string };
  /** Null while the page is new. */
  page: Page | null;
  /** `seo:read`: the title templates and the issues of the audit. */
  canReadSeo: boolean;
};

/** The page as a search result, with the title template of the shop applied to unsaved texts. */
function Snippet({
  control,
  client,
  page,
  canReadSeo,
  channel,
}: SeoProps & { channel: DashboardContext['channels'][number] | undefined }) {
  const t = useT();
  const [title, excerpt, seoTitle, seoDescription] = useWatch({
    control,
    name: ['title', 'excerpt', 'seo_title', 'seo_description'],
  });
  const key = useDebounced(JSON.stringify([title, excerpt, seoTitle, seoDescription]), 400);
  const enabled = page !== null && canReadSeo && channel !== undefined;
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-20: the client is the session's, the environment scopes the key
  const preview = useQuery({
    queryKey: [
      'seo_settings.preview_title',
      client.environmentId,
      page?.id,
      page?.version,
      channel?.id,
      key,
    ],
    enabled,
    placeholderData: keepPreviousData,
    queryFn: () => {
      const [name = '', summary = '', custom = '', description = ''] = JSON.parse(key) as string[];
      return callOperation(client, seoSettingsPreviewTitle, {
        entity: { type: 'page', id: page?.id ?? '' },
        channel_id: channel?.id ?? '',
        draft: {
          title: name,
          excerpt: summary.slice(0, 500),
          seo_title: custom.slice(0, 70),
          seo_description: description.slice(0, 300),
        },
      });
    },
  });
  const shown = {
    title: preview.data?.title ?? (seoTitle || title),
    description: preview.data?.description ?? (seoDescription || excerpt),
  };
  const cut = (text: string, limit: number) =>
    text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
  const long = shown.title.length > SHOWN.title;
  return (
    <section
      aria-label={t(m.snippet.title)}
      className="border-border bg-bg flex flex-col gap-0.5 rounded-md border p-3"
    >
      <span className="text-muted-fg num text-xs">{page?.path ?? '/…'}</span>
      <span className="text-info-fg text-base break-words">
        {shown.title === '' ? t(m.snippet.empty) : cut(shown.title, SHOWN.title)}
      </span>
      <span className="text-muted-fg text-sm break-words">
        {shown.description === ''
          ? t(m.snippet.noDescription)
          : cut(shown.description, SHOWN.description)}
      </span>
      <span className={long ? 'text-warn-fg mt-1 text-xs' : 'text-muted-fg mt-1 text-xs'}>
        {t(long ? m.snippet.titleLong : m.snippet.titleLength, {
          count: shown.title.length,
          max: SHOWN.title,
        })}
      </span>
    </section>
  );
}

/** What the SEO audit found on the page and is still open. */
function OpenIssues({ client, page }: { client: SeoProps['client']; page: Page }) {
  const t = useT();
  const found = useQuery(
    operationQueryOptions(client, seoAuditIssues, {
      first: 50,
      entity: page.id,
      filter: { status: { eq: 'open' } },
    }),
  );
  if (!found.data || found.data.items.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium">
        {t(m.issues.title, { count: found.data.items.length })}
      </h3>
      <ul aria-label={t(m.issues.list)} className="flex flex-col gap-2 text-sm">
        {found.data.items.map((issue) => {
          const { tone, label } = SEVERITY_TONES[issue.severity];
          return (
            <li key={issue.id} className="flex flex-wrap items-baseline gap-2">
              <StatusBadge tone={tone}>{t(label)}</StatusBadge>
              <span>{t(contentMessages.audit.codes[issue.code])}</span>
              <span className="text-muted-fg text-xs break-all">{detailsText(issue.details)}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-muted-fg text-xs">{t(m.issues.hint)}</p>
    </section>
  );
}

/** The SEO card of the page editor (F21 §12.4). */
export function PageSeo({
  channels,
  canWrite,
  ...props
}: SeoProps & { channels: DashboardContext['channels']; canWrite: boolean }) {
  const t = useT();
  const { control, client, page, canReadSeo } = props;
  const { errors } = useFormState({ control });
  const issues = page?.seo_issues;
  return (
    <Card title={t(m.seo)}>
      <div className="flex flex-col gap-4">
        <Snippet {...props} channel={channels[0]} />
        {page && canReadSeo && issues && issues.error + issues.warning + issues.info > 0 ? (
          <OpenIssues client={client} page={page} />
        ) : null}
        <Controller
          control={control}
          name="seo_title"
          render={({ field }) => (
            <Field id="page-seo-title" label={t(m.seoTitle)} hint={t(m.seoTitleHint)}>
              <Input id="page-seo-title" maxLength={70} disabled={!canWrite} {...field} />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="seo_description"
          render={({ field }) => (
            <Field
              id="page-seo-description"
              label={t(m.seoDescription)}
              hint={t(m.snippet.descriptionLength, {
                count: field.value.length,
                max: SHOWN.description,
              })}
            >
              <Textarea
                id="page-seo-description"
                rows={2}
                maxLength={300}
                disabled={!canWrite}
                {...field}
              />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="keywords"
          render={({ field }) => (
            <Field id="page-keywords" label={t(m.keywords)}>
              <Input id="page-keywords" disabled={!canWrite} {...field} />
            </Field>
          )}
        />
        <Controller
          control={control}
          name="og_image"
          render={({ field }) => (
            <ImageField
              label={t(m.ogImage)}
              help={t(m.ogImageHint)}
              client={client}
              value={field.value}
              onChange={field.onChange}
              disabled={!canWrite}
              minWidth={600}
              minHeight={315}
            />
          )}
        />
        <Controller
          control={control}
          name="canonical_url"
          render={({ field }) => (
            <Field id="page-canonical" label={t(m.canonical)} hint={t(m.canonicalHint)}>
              <Input id="page-canonical" className="num" disabled={!canWrite} {...field} />
            </Field>
          )}
        />
        <CheckboxField control={control} name="noindex" label={t(m.noindex)} disabled={!canWrite} />
        <Controller
          control={control}
          name="structured_data"
          rules={{ validate: (text) => overridesFrom(text) !== null || t(m.structuredDataInvalid) }}
          render={({ field }) => (
            <Field
              id="page-structured-data"
              label={t(m.structuredData)}
              hint={t(m.structuredDataHint)}
            >
              <Textarea
                id="page-structured-data"
                className="font-mono"
                rows={field.value === '' ? 2 : 8}
                disabled={!canWrite}
                aria-invalid={errors.structured_data ? true : undefined}
                {...field}
              />
            </Field>
          )}
        />
        {errors.structured_data ? (
          <p role="alert" className="text-bad-fg text-xs">
            {errors.structured_data.message}
          </p>
        ) : null}
      </div>
    </Card>
  );
}
