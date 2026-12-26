import { callOperation } from '@commerce/api-client';
import {
  storefrontLayoutDelete,
  storefrontLayoutPreviewToken,
  storefrontLayoutRotatePreviewSecret,
  type StorefrontLayout,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { ArrowLeft, MoreHorizontal } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PreviewLinkDialog } from '../../content';
import { can, dashboardContextQuery } from '../../dashboard';
import { SaveBar, UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useI18n, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  PageHeader,
  Select,
  SurfaceCanvas,
  cn,
  useFailureToast,
  useToast,
} from '../../../shared/ui';
import {
  allowedActionsQuery,
  layoutQuery,
  layoutTargetsQuery,
  refreshLayouts,
} from '../api/queries';
import type { FieldEnv } from '../components/field-support';
import { LayoutState } from '../components/layout-state';
import { PublishChecks } from '../components/publish-checks';
import { RevisionsSheet } from '../components/revisions-sheet';
import { SectionForm } from '../components/section-form';
import { TranslationForm } from '../components/translation-form';
import { ZoneList } from '../components/zone-list';
import { useLayoutEditor } from '../hooks/use-layout-editor';
import { findSection } from '../lib/draft';
import { useEntityNames } from '../lib/entities';
import { layoutsMessages as m } from '../lib/messages';
import { targetName, targetRef } from '../lib/target';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/layouts/$layoutId');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

/** `/layouts/{id}`: the form editor of a layout (F27 §12.3). */
export function LayoutPage() {
  const router = useRouter();
  const { layoutId } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const client = { ...router.options.context.api, environmentId };
  const { data: layout } = useSuspenseQuery(layoutQuery(client, layoutId));
  return <LayoutEditorPage key={layout.id} layout={layout} />;
}

type Asking = 'discard' | 'delete' | 'preview' | 'revisions';

function LayoutEditorPage({ layout }: { layout: StorefrontLayout }) {
  const t = useT();
  const { language } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const failureToast = useFailureToast();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const { data: targets } = useSuspenseQuery(layoutTargetsQuery(client));
  const { data: allowed } = useQuery(allowedActionsQuery(client, layout.id));
  const names = useEntityNames(client, targetRef(layout.target));
  const editor = useLayoutEditor(client, layout);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [leaving, setLeaving] = useState(false);
  const guard = useUnsavedGuard(editor.dirty && !leaving, { withinPage: true });
  const saveForm = useRef<HTMLFormElement>(null);

  // ⌘S / Ctrl+S saves (F25 §12.8): a keyboard event on the document is outside React's tree.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
      event.preventDefault();
      if (event.target instanceof Element && event.target.closest('[role=dialog]')) return;
      saveForm.current?.requestSubmit();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const storefront = targets.clients.find((entry) => entry.key === layout.client_key);
  const title = targetName(layout.target, { t, language, client: storefront, names });
  const languageOf = (code: string) =>
    new Intl.DisplayNames([context.i18n.language], { type: 'language' }).of(code) ?? code;
  const locales = context.content_locales.filter((locale) => locale !== context.default_locale);
  const locale = locales.find((entry) => entry === search.locale);
  const section = findSection(editor.doc, search.section);
  const actions = allowed?.sections.find((entry) => entry.node_id === section?.id);
  const editing = search.section !== undefined;
  const env: FieldEnv = { client, language, timeZone: context.store_settings.timezone };
  const channels = context.channels.filter(
    (channel) =>
      (layout.channel_id === null || channel.id === layout.channel_id) &&
      (!storefront ||
        storefront.channel_ids.length === 0 ||
        storefront.channel_ids.includes(channel.id)),
  );
  const saving = editor.busy && editor.dirty;
  const rights = allowed?.can;
  const canTranslate = rights?.write === true && can(context.permissions, 'translations:write');

  const select = (id: string | undefined) => {
    void navigate({ search: (previous) => ({ ...previous, section: id }) });
  };
  const jumpToProblem = () => {
    const nodeId = Object.entries(editor.problems.byNode).find(
      ([, fields]) => Object.keys(fields).length > 0,
    )?.[0];
    const holder = Object.values(editor.doc.zones)
      .flat()
      .find(
        (entry) =>
          entry.id === nodeId || Object.values(entry.slots).some((block) => block.id === nodeId),
      );
    if (holder) select(holder.id);
  };
  const remove = async () => {
    try {
      await callOperation(client, storefrontLayoutDelete, { id: layout.id });
      setLeaving(true);
      toast.show({ message: t(m.editor.deleted) });
      await router.navigate({ to: '/$orgSlug/$storeSlug/$envSlug/layouts', params });
      await refreshLayouts(queryClient);
    } catch (error) {
      failureToast(error);
    }
  };
  const dialog = (name: Asking) => ({
    open: asking === name,
    onOpenChange: (open: boolean) => {
      setAsking(open ? name : null);
    },
  });
  const errorCount = Object.values(editor.problems.byNode).reduce(
    (sum, fields) => sum + Object.keys(fields).length,
    0,
  );

  return (
    <SurfaceCanvas>
      <PageHeader
        title={title}
        actions={
          <>
            {locales.length === 0 ? null : (
              <Select
                className="w-48! max-sm:w-40!"
                aria-label={t(m.editor.language)}
                value={locale ?? ''}
                disabled={editor.dirty}
                onValueChange={(next) => {
                  void navigate({
                    search: (previous) => ({
                      ...previous,
                      locale: next === '' ? undefined : next,
                    }),
                  });
                }}
                options={[
                  {
                    value: '',
                    label: t(m.editor.defaultLanguage, {
                      locale: languageOf(context.default_locale),
                    }),
                  },
                  ...locales.map((entry) => ({ value: entry, label: languageOf(entry) })),
                ]}
              />
            )}
            <Button
              onClick={() => {
                setAsking('preview');
              }}
            >
              {t(m.editor.preview)}
            </Button>
            {rights?.publish ? (
              <Button
                variant="primary"
                disabled={editor.busy}
                onClick={() => void editor.publish()}
              >
                {t(m.editor.publish)}
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" aria-label={t(m.editor.more)}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => {
                    setAsking('revisions');
                  }}
                >
                  {t(m.editor.revisions)}
                </DropdownMenuItem>
                {rights?.write && layout.published_revision !== null ? (
                  <DropdownMenuItem
                    disabled={!layout.has_unpublished_changes}
                    onSelect={() => {
                      setAsking('discard');
                    }}
                  >
                    {t(m.editor.discard)}
                  </DropdownMenuItem>
                ) : null}
                {rights?.delete ? (
                  <DropdownMenuItem
                    destructive
                    onSelect={() => {
                      setAsking('delete');
                    }}
                  >
                    {t(m.editor.delete)}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      >
        <LayoutState layout={layout} />
      </PageHeader>
      <div className="mx-auto flex max-w-6xl flex-col gap-4 p-4">
        {editor.conflict ? (
          <p role="alert" className="bg-warn-bg text-warn-fg rounded-md p-3 text-sm">
            {t(m.editor.conflict)}
          </p>
        ) : null}
        {layout.attention_state === 'needs_attention' ? (
          <p role="status" className="bg-warn-bg text-warn-fg rounded-md p-3 text-sm">
            {t(m.editor.attention)}
          </p>
        ) : null}
        {rights && !rights.write ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.editor.readOnly)}
          </p>
        ) : null}
        {errorCount > 0 || editor.problems.general.length > 0 ? (
          <div role="alert" className="bg-bad-bg text-bad-fg rounded-md p-3 text-sm">
            {errorCount > 0 ? <p>{t(m.editor.problems)}</p> : null}
            {[...new Set(editor.problems.general)].map((message) => (
              <p key={message}>{message}</p>
            ))}
          </div>
        ) : null}
        {!allowed ? (
          <p role="status" className="text-muted-fg text-sm">
            {t(m.editor.loading)}
          </p>
        ) : locale !== undefined ? (
          <TranslationForm
            key={locale}
            layout={layout}
            allowed={allowed}
            locale={locale}
            defaultLocale={languageOf(context.default_locale)}
            canWrite={canTranslate}
            env={env}
          />
        ) : (
          <div className="grid items-start gap-4 lg:grid-cols-[24rem_1fr]">
            <div className={cn('flex flex-col gap-4', editing && 'max-lg:hidden')}>
              <ZoneList
                allowed={allowed}
                editor={editor}
                language={language}
                selected={section?.id}
                onSelect={select}
              />
              <PublishChecks
                layoutId={layout.id}
                doc={editor.doc}
                allowed={allowed}
                client={client}
                language={language}
                dirty={editor.dirty}
                onSelect={select}
              />
            </div>
            <div className={cn('flex min-w-0 flex-col gap-4', !editing && 'max-lg:hidden')}>
              {editing ? (
                <Button
                  className="self-start lg:hidden"
                  onClick={() => {
                    select(undefined);
                  }}
                >
                  <ArrowLeft aria-hidden="true" className="size-4" />
                  {t(m.editor.back)}
                </Button>
              ) : null}
              {section && actions ? (
                <SectionForm
                  key={`${section.id}:${String(editor.generation)}`}
                  section={section}
                  actions={actions}
                  allowed={allowed}
                  editor={editor}
                  env={env}
                />
              ) : (
                <p className="text-muted-fg text-sm">
                  {t(section ? m.editor.loading : editing ? m.editor.gone : m.editor.choose)}
                </p>
              )}
            </div>
          </div>
        )}
        <form
          ref={saveForm}
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            if (editor.dirty && !editor.busy) void editor.save();
          }}
        >
          <SaveBar
            dirty={editor.dirty}
            saving={saving}
            errorCount={errorCount}
            mode="edit"
            onDiscard={editor.reset}
            onJumpToError={jumpToProblem}
          />
        </form>
      </div>
      <PreviewLinkDialog
        {...dialog('preview')}
        channels={channels}
        canRevoke={rights?.write === true}
        body={t(m.previewBody)}
        noAddress={t(m.previewNoAddress)}
        createLink={({ ttl_s, channel_id }) =>
          callOperation(client, storefrontLayoutPreviewToken, {
            id: layout.id,
            ttl_s,
            channel_id: channel_id ?? '',
            ...(locale === undefined ? {} : { locale }),
          })
        }
        revokeLinks={() =>
          callOperation(client, storefrontLayoutRotatePreviewSecret, { id: layout.id })
        }
      />
      <RevisionsSheet
        {...dialog('revisions')}
        layoutId={layout.id}
        client={client}
        editor={editor}
        canRestore={rights?.structure === true}
      />
      <ConfirmDialog
        {...dialog('discard')}
        title={t(m.editor.discardTitle)}
        body={t(m.editor.discardBody)}
        confirmLabel={t(m.editor.discard)}
        destructive
        onConfirm={() => void editor.discardDraft()}
      />
      <ConfirmDialog
        {...dialog('delete')}
        title={t(m.editor.deleteTitle)}
        body={t(m.editor.deleteBody)}
        confirmLabel={t(m.editor.delete)}
        destructive
        onConfirm={() => void remove()}
      />
      <UnsavedChangesDialog guard={guard} />
    </SurfaceCanvas>
  );
}
