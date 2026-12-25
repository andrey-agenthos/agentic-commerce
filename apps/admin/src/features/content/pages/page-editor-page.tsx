import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  pageCreate,
  pageDelete,
  pagePublish,
  pageUnpublish,
  pageUpdate,
  type Page,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import {
  AttributeRenderer,
  attributeGroupsQuery,
  blocksFromDoc,
  docFromBlocks,
  validateAttributes,
  type EditorContext,
} from '../../attributes';
import { can, dashboardContextQuery } from '../../dashboard';
import {
  attributeEntries,
  draftsOf,
  sendAttributes,
  withDraft,
  type AttributeDrafts,
} from '../../products';
import { CheckboxField, Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { RichTextEditor } from '../../../shared/inputs';
import {
  Button,
  ConfirmDialog,
  Input,
  PageHeader,
  Select,
  StatusBadge,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { pageAttributesQuery, pageQuery, pageTypesQuery } from '../api/queries';
import { PagePreviewDialog } from '../components/page-preview';
import { PageTranslationForm, translationState } from '../components/page-translation';
import { PageTypeAttributesDialog } from '../components/page-type-attributes';
import { contentMessages as m } from '../lib/messages';
import { assignmentsOf } from '../lib/page-attributes';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/pages/$pageId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Doc = Parameters<typeof RichTextEditor>[0]['value'];

type Values = {
  page_type_id: string;
  title: string;
  slug: string;
  excerpt: string;
  content: Doc;
  /** Drafts by attribute id. */
  attributes: AttributeDrafts;
  seo_title: string;
  seo_description: string;
  noindex: boolean;
};

const TONES = {
  draft: 'neutral',
  scheduled: 'info',
  published: 'ok',
  expired: 'warn',
  archived: 'neutral',
  trashed: 'bad',
} as const;

/** `/pages/$pageId` (`new` creates): the page editor (F21 §12.4, MVP part). */
export function PageEditorPage() {
  const router = useRouter();
  const { pageId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = pageId === 'new';
  const { data: page } = useQuery({
    ...pageQuery(api, environmentId, creating ? '' : pageId),
    enabled: !creating,
  });
  if (!creating && !page) return null;
  return <PageEditor key={page?.version ?? 'new'} page={creating ? null : (page ?? null)} />;
}

function PageEditor({ page }: { page: Page | null }) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: types } = useSuspenseQuery(pageTypesQuery(api, environmentId));
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const locales = context.content_locales.filter((code) => code !== context.default_locale);
  /** The language of the translation mode; null edits the page itself. */
  const translating =
    page !== null && search.locale !== undefined && locales.includes(search.locale)
      ? search.locale
      : null;
  const languageOf = (code: string) =>
    new Intl.DisplayNames([context.i18n.language], { type: 'language' }).of(code) ?? code;
  const canWrite = can(context.permissions, 'pages:write');
  const canPublish = can(context.permissions, 'pages:publish');
  const canDelete = can(context.permissions, 'pages:delete');
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [editingType, setEditingType] = useState(false);
  /** Messages of the API by attribute id, and whether the client problems show (a save was tried). */
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const held = draftsOf(page?.attributes ?? []);
  const { register, handleSubmit, control, setValue, formState } = useForm<Values>({
    defaultValues: {
      page_type_id: page?.page_type.id ?? types.items[0]?.id ?? '',
      title: page?.title ?? '',
      slug: page?.slug ?? '',
      excerpt: page?.excerpt ?? '',
      content: docFromBlocks(page?.content ?? null),
      attributes: held,
      seo_title: page?.seo.title ?? '',
      seo_description: page?.seo.description ?? '',
      noindex: page?.seo.noindex ?? false,
    },
  });
  const typeId = useWatch({ control, name: 'page_type_id' });

  const type = types.items.find((item) => item.id === typeId);
  const mayRead = can(context.permissions, 'attributes:read');
  const canEditType = can(context.permissions, 'page_types:write');
  const attributes = useQuery({ ...pageAttributesQuery(api, environmentId), enabled: mayRead });
  const groups = useQuery({ ...attributeGroupsQuery(api, environmentId), enabled: mayRead });
  const assignments = assignmentsOf(type, attributes.data ?? [], groups.data?.items ?? []);
  const editorContext: EditorContext = {
    client,
    timeZone: context.store_settings.timezone,
    canCreateValues: (attribute) =>
      can(
        context.permissions,
        attribute.input_config['inline_values_require_permission'] === 'attributes:write'
          ? 'attributes:write'
          : 'pages:write',
      ),
    manageValues: can(context.permissions, 'attributes:write')
      ? { canDelete: can(context.permissions, 'attributes:delete') }
      : undefined,
  };

  const failure = (error: unknown) => {
    const errors = error instanceof ApiRequestError ? (error.body?.errors ?? []) : [];
    // `attributes.<id>` of a value, `attributes.<slug>` of a required attribute (publish gate).
    const rows: Record<string, string> = {};
    for (const item of errors) {
      const key = /^attributes\.([^.[]+)/.exec(item.field ?? '')?.[1];
      const row = assignments.find(
        ({ attribute }) => attribute.id === key || attribute.slug === key,
      );
      if (row) rows[row.attribute.id] = item.message;
    }
    setRefused(rows);
    if (Object.keys(rows).length > 0) {
      setProblem(t(m.editor.attributes.invalid));
      return;
    }
    const [first] = errors;
    setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.editor.failed));
  };
  const refresh = async () => {
    await queryClient.invalidateQueries();
  };
  const optional = (text: string) => (text.trim() === '' ? null : text.trim());

  const save = handleSubmit(async (values) => {
    setProblem(null);
    setRefused({});
    if (
      Object.keys(validateAttributes(assignments, values.attributes, { publish: false })).length
    ) {
      setShowErrors(true);
      setProblem(t(m.editor.attributes.invalid));
      return;
    }
    const entries = attributeEntries(assignments, values.attributes, held);
    const sent = [{ entries, from: '', to: '' }];
    const body = {
      title: values.title.trim(),
      excerpt: optional(values.excerpt),
      content: blocksFromDoc(values.content),
      seo_title: optional(values.seo_title),
      seo_description: optional(values.seo_description),
      noindex: values.noindex,
      ...(entries.length > 0 ? { attributes: entries } : {}),
    };
    try {
      if (page === null) {
        const created = await sendAttributes(sent, () =>
          callOperation(client, pageCreate, {
            page_type_id: values.page_type_id,
            ...body,
            ...(values.slug.trim() === '' ? {} : { slug: values.slug.trim() }),
          }),
        );
        await refresh();
        void router.navigate({
          to: '/$orgSlug/$storeSlug/$envSlug/pages/$pageId',
          params: { ...params, pageId: created.id },
        });
      } else {
        await sendAttributes(sent, () =>
          callOperation(client, pageUpdate, {
            id: page.id,
            expected_version: page.version,
            ...body,
            slug: values.slug.trim(),
          }),
        );
        await refresh();
      }
      toast.show({ message: t(m.editor.saved) });
    } catch (error) {
      failure(error);
    }
  });

  const act = async (run: () => Promise<unknown>) => {
    setProblem(null);
    setRefused({});
    try {
      await run();
      await refresh();
    } catch (error) {
      failure(error);
    }
  };

  const actions =
    page === null ? null : (
      <>
        <Button
          onClick={() => {
            setPreviewing(true);
          }}
        >
          {t(m.preview.button)}
        </Button>
        {canPublish && page.status !== 'published' ? (
          <Button
            onClick={() => {
              void act(() =>
                callOperation(client, pagePublish, { id: page.id, expected_version: page.version }),
              );
            }}
          >
            {t(m.editor.publish)}
          </Button>
        ) : null}
        {canPublish && page.status === 'published' ? (
          <Button
            onClick={() => {
              void act(() =>
                callOperation(client, pageUnpublish, {
                  id: page.id,
                  expected_version: page.version,
                }),
              );
            }}
          >
            {t(m.editor.unpublish)}
          </Button>
        ) : null}
        {canDelete ? (
          <Button
            onClick={() => {
              setConfirming(true);
            }}
          >
            {t(m.editor.delete)}
          </Button>
        ) : null}
      </>
    );

  return (
    <>
      <PageHeader
        title={page?.title ?? t(m.pages.newTitle)}
        actions={
          <>
            {page !== null && locales.length > 0 ? (
              <Select
                aria-label={t(m.editor.translation.language)}
                value={translating ?? ''}
                onValueChange={(next) => {
                  void navigate({ search: next === '' ? {} : { locale: next } });
                }}
                options={[
                  {
                    value: '',
                    label: t(m.editor.translation.defaultLanguage, {
                      language: languageOf(context.default_locale),
                    }),
                  },
                  ...locales.map((code) => ({
                    value: code,
                    label: t(m.editor.translation.option, {
                      language: languageOf(code),
                      state: translationState(page, code),
                    }),
                  })),
                ]}
              />
            ) : null}
            {actions}
            {canWrite && translating === null ? (
              <Button
                type="submit"
                form="page-form"
                variant="primary"
                disabled={formState.isSubmitting}
              >
                {t(page === null ? m.editor.create : m.editor.save)}
              </Button>
            ) : null}
          </>
        }
      >
        {page ? <StatusBadge tone={TONES[page.state]}>{t(m.state[page.state])}</StatusBadge> : null}
      </PageHeader>
      {page !== null && translating !== null ? (
        <PageTranslationForm
          key={`${translating}:${page.translations.find((row) => row.locale === translating)?.updated_at ?? ''}`}
          page={page}
          locale={translating}
          language={languageOf(translating)}
          client={client}
          canWrite={canWrite ? can(context.permissions, 'translations:write') : null}
        />
      ) : null}
      {/* Stays mounted in translation mode, so unsaved input of the page is kept. */}
      <form
        id="page-form"
        noValidate
        hidden={translating !== null}
        className={translating === null ? 'flex max-w-3xl flex-col gap-4 p-6' : undefined}
        onSubmit={(event) => {
          void save(event);
        }}
      >
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {page === null && types.items.length === 0 ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.editor.noTypes)}
          </p>
        ) : null}
        <Field id="page-type" label={t(m.editor.type)}>
          <Select
            id="page-type"
            value={typeId}
            disabled={page !== null || !canWrite}
            onValueChange={(next) => {
              setValue('page_type_id', next, { shouldDirty: true });
            }}
            options={types.items.map((type) => ({ value: type.id, label: type.name }))}
          />
        </Field>
        <Field id="page-title" label={t(m.editor.title)}>
          <Input
            id="page-title"
            disabled={!canWrite}
            aria-invalid={formState.errors.title ? true : undefined}
            {...register('title', { required: t(m.editor.titleRequired) })}
          />
        </Field>
        {formState.errors.title ? (
          <p role="alert" className="text-bad-fg text-xs">
            {formState.errors.title.message}
          </p>
        ) : null}
        <Field id="page-slug" label={t(m.editor.slug)} hint={t(m.editor.slugHint)}>
          <Input id="page-slug" className="num" disabled={!canWrite} {...register('slug')} />
        </Field>
        {page?.path ? (
          <p className="text-muted-fg num text-xs">{t(m.editor.path, { path: page.path })}</p>
        ) : null}
        <Controller
          control={control}
          name="content"
          render={({ field }) => (
            <RichTextEditor
              label={t(m.editor.content)}
              value={field.value}
              onChange={field.onChange}
              readOnly={!canWrite}
            />
          )}
        />
        {type === undefined || (type.attributes.length === 0 && !canEditType) ? null : !mayRead ||
          attributes.isError ? (
          <p className="text-muted-fg text-sm">{t(m.editor.attributes.unavailable)}</p>
        ) : attributes.isPending ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.editor.attributes.loading)}
          </p>
        ) : (
          <Controller
            control={control}
            name="attributes"
            render={({ field }) => (
              <AttributeRenderer
                context={editorContext}
                title={t(m.editor.attributes.title)}
                assignments={assignments}
                groups={groups.data?.items ?? []}
                values={field.value}
                readOnly={!canWrite}
                showErrors={showErrors}
                serverErrors={refused}
                action={
                  canEditType ? (
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => {
                        setEditingType(true);
                      }}
                    >
                      {t(m.editor.attributes.edit)}
                    </Button>
                  ) : null
                }
                onChange={(id, draft) => {
                  const assignment = assignments.find((row) => row.attribute.id === id);
                  if (assignment) field.onChange(withDraft(field.value, held, assignment, draft));
                }}
              />
            )}
          />
        )}
        <Field id="page-excerpt" label={t(m.editor.excerpt)}>
          <Textarea id="page-excerpt" rows={2} disabled={!canWrite} {...register('excerpt')} />
        </Field>
        <h2 className="text-sm font-semibold">{t(m.editor.seo)}</h2>
        <Field id="page-seo-title" label={t(m.editor.seoTitle)}>
          <Input id="page-seo-title" disabled={!canWrite} {...register('seo_title')} />
        </Field>
        <Field id="page-seo-description" label={t(m.editor.seoDescription)}>
          <Textarea
            id="page-seo-description"
            rows={2}
            disabled={!canWrite}
            {...register('seo_description')}
          />
        </Field>
        <CheckboxField
          control={control}
          name="noindex"
          label={t(m.editor.noindex)}
          disabled={!canWrite}
        />
      </form>
      {type && editingType ? (
        <PageTypeAttributesDialog
          typeId={type.id}
          client={client}
          canWrite
          canCreate={can(context.permissions, 'attributes:write')}
          onClose={() => {
            setEditingType(false);
          }}
        />
      ) : null}
      {page ? (
        <PagePreviewDialog
          page={page}
          client={client}
          channels={context.channels}
          canRevoke={canWrite}
          open={previewing}
          onOpenChange={setPreviewing}
        />
      ) : null}
      {page ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t(m.editor.deleteTitle)}
          body={t(m.editor.deleteBody)}
          confirmLabel={t(m.editor.delete)}
          destructive
          onConfirm={() => {
            void act(async () => {
              await callOperation(client, pageDelete, { id: page.id, confirm: true });
              setConfirming(false);
              void router.navigate({ to: '/$orgSlug/$storeSlug/$envSlug/pages', params });
            });
          }}
        />
      ) : null}
    </>
  );
}
