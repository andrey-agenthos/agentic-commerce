import {
  ApiRequestError,
  callOperation,
  operationQueryOptions,
  type ApiClientOptions,
} from '@commerce/api-client';
import {
  REDIRECT_ENTITY_TYPE_VALUES,
  REDIRECT_MATCH_TYPE_VALUES,
  REDIRECT_TARGET_TYPE_VALUES,
  urlRedirectCreate,
  urlRedirectDelete,
  urlRedirectGet,
  urlRedirectTest,
  urlRedirectUpdate,
  type UrlRedirect,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { ListPage, type ListSearch } from '../../../shared/list';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Dialog,
  Input,
  Select,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { RedirectCleanUpDialog } from '../components/redirect-clean-up';
import { RedirectExportDialog } from '../components/redirect-export';
import { RedirectImportDialog } from '../components/redirect-import';
import { contentMessages as m } from '../lib/messages';
import { redirectsList } from '../lib/pages-list';
import { targetSearch } from '../lib/target-search';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/marketing/seo/');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type MatchType = (typeof REDIRECT_MATCH_TYPE_VALUES)[number];
type TargetType = (typeof REDIRECT_TARGET_TYPE_VALUES)[number];
type EntityType = (typeof REDIRECT_ENTITY_TYPE_VALUES)[number];
const STATUS_CODES = ['301', '302', '307', '308', '410'] as const;

/** `/marketing/seo`: redirects (F21 §12.7, MVP part), edited in a dialog; Test URL modal. */
export function RedirectsPage() {
  const t = useT();
  const router = useRouter();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: context } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const [testing, setTesting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const queryClient = useQueryClient();
  const client = { ...api, environmentId };
  const canWrite = can(context.permissions, 'seo:write');
  const close = () => {
    void navigate({ search: (previous) => ({ ...previous, item: undefined }) });
  };
  return (
    <>
      <div className="flex justify-end gap-2">
        {canWrite ? (
          <Button
            type="button"
            onClick={() => {
              setCleaning(true);
            }}
          >
            {t(m.redirects.cleanUp.open)}
          </Button>
        ) : null}
        {canWrite ? (
          <Button
            type="button"
            onClick={() => {
              setImporting(true);
            }}
          >
            {t(m.redirects.importCsv)}
          </Button>
        ) : null}
        <Button
          type="button"
          onClick={() => {
            setExporting(true);
          }}
        >
          {t(m.redirects.exportCsv)}
        </Button>
        <Button
          type="button"
          onClick={() => {
            setTesting(true);
          }}
        >
          {t(m.redirects.test)}
        </Button>
      </div>
      <ListPage
        definition={redirectsList}
        search={search}
        onSearchChange={(patch: Partial<ListSearch>) => {
          void navigate({ search: (previous) => ({ ...previous, ...patch }) });
        }}
        environmentId={environmentId}
        environmentType={context.environment.type}
        base={`/${orgSlug}/${storeSlug}/${envSlug}`}
        formatting={{
          locale: context.i18n.formatting_locale,
          timeZone: context.store_settings.timezone,
        }}
        channels={context.channels}
        channelLocked={context.channel_scope.restricted}
        onOpen={(href) => {
          void router.navigate({ href });
        }}
      />
      {search.item === undefined ? null : (
        <RedirectDialog
          key={search.item}
          target={search.item}
          canWrite={canWrite}
          onClose={close}
        />
      )}
      {importing ? (
        <RedirectImportDialog
          client={client}
          onDone={() => queryClient.invalidateQueries()}
          onClose={() => {
            setImporting(false);
          }}
        />
      ) : null}
      {cleaning ? (
        <RedirectCleanUpDialog
          client={client}
          onDone={() => queryClient.invalidateQueries()}
          onClose={() => {
            setCleaning(false);
          }}
        />
      ) : null}
      {exporting ? (
        <RedirectExportDialog
          client={client}
          channels={context.channels}
          canExportEdge={can(context.permissions, 'exports:run')}
          onClose={() => {
            setExporting(false);
          }}
        />
      ) : null}
      {testing ? (
        <TestDialog
          client={client}
          onClose={() => {
            setTesting(false);
          }}
        />
      ) : null}
    </>
  );
}

function RedirectDialog({
  target,
  canWrite,
  onClose,
}: {
  target: string;
  canWrite: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = target === 'new';
  const { data: redirect } = useQuery({
    ...operationQueryOptions({ ...api, environmentId }, urlRedirectGet, { id: target }),
    enabled: !creating,
  });
  if (!creating && !redirect) return null;
  return (
    <RedirectForm
      redirect={creating ? null : (redirect ?? null)}
      canWrite={canWrite}
      onClose={onClose}
    />
  );
}

function RedirectForm({
  redirect,
  canWrite,
  onClose,
}: {
  redirect: UrlRedirect | null;
  canWrite: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [matchType, setMatchType] = useState<MatchType>(redirect?.match_type ?? 'exact');
  const [source, setSource] = useState(redirect?.source_path ?? '');
  const [targetType, setTargetType] = useState<TargetType>(redirect?.target_type ?? 'path');
  const [targetPath, setTargetPath] = useState(redirect?.target_path ?? '');
  const [targetUrl, setTargetUrl] = useState(redirect?.target_url ?? '');
  const [entityType, setEntityType] = useState<EntityType>(
    redirect?.target_entity?.type ?? 'category',
  );
  const [entity, setEntity] = useState<{ id: string; label: string } | null>(
    redirect?.target_entity?.id
      ? { id: redirect.target_entity.id, label: redirect.target_entity.id }
      : null,
  );
  const [status, setStatus] = useState(String(redirect?.status_code ?? 301));
  const [preserveQuery, setPreserveQuery] = useState(redirect?.preserve_query ?? true);
  const [preserveSuffix, setPreserveSuffix] = useState(redirect?.preserve_suffix ?? true);
  const [forced, setForced] = useState(redirect?.is_forced ?? false);
  const [enabled, setEnabled] = useState(redirect?.is_enabled ?? true);
  const [note, setNote] = useState(redirect?.note ?? '');

  const failure = (error: unknown) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.message ?? t(m.redirects.form.failed));
  };

  const save = async () => {
    setProblem(null);
    setSaving(true);
    const gone = targetType === 'none';
    const body = {
      match_type: matchType,
      source_path: source.trim(),
      target_type: targetType,
      status_code: (gone ? 410 : Number(status === '410' ? '301' : status)) as
        301 | 302 | 307 | 308 | 410,
      ...(targetType === 'path' ? { target_path: targetPath.trim() } : {}),
      ...(targetType === 'url' ? { target_url: targetUrl.trim() } : {}),
      ...(targetType === 'entity'
        ? {
            target_entity:
              entityType === 'home' ? { type: entityType } : { type: entityType, id: entity?.id },
          }
        : {}),
      preserve_query: preserveQuery,
      preserve_suffix: preserveSuffix,
      is_forced: forced,
      note: note.trim() === '' ? null : note.trim(),
    };
    try {
      if (redirect === null) {
        const made = await callOperation(client, urlRedirectCreate, body);
        toast.show({ message: t(m.redirects.created, { rewritten: made.rewritten_redirects }) });
      } else {
        await callOperation(client, urlRedirectUpdate, {
          id: redirect.id,
          expected_version: redirect.version,
          ...body,
          is_enabled: enabled,
        });
      }
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      failure(error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={redirect === null ? t(m.redirects.create) : t(m.redirects.edit)}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <Field id="redirect-match" label={t(m.redirects.form.matchType)}>
          <Select
            id="redirect-match"
            value={matchType}
            disabled={!canWrite}
            onValueChange={(value) => {
              setMatchType(value as MatchType);
            }}
            options={REDIRECT_MATCH_TYPE_VALUES.map((value) => ({
              value,
              label: t(m.redirects.matchTypes[value]),
            }))}
          />
        </Field>
        <Field id="redirect-source" label={t(m.redirects.form.source)}>
          <Input
            id="redirect-source"
            className="font-mono"
            value={source}
            disabled={!canWrite}
            onChange={(event) => {
              setSource(event.target.value);
            }}
          />
        </Field>
        <Field id="redirect-target-type" label={t(m.redirects.form.targetType)}>
          <Select
            id="redirect-target-type"
            value={targetType}
            disabled={!canWrite}
            onValueChange={(value) => {
              setTargetType(value as TargetType);
            }}
            options={REDIRECT_TARGET_TYPE_VALUES.map((value) => ({
              value,
              label: t(m.redirects.targetTypes[value]),
            }))}
          />
        </Field>
        {targetType === 'path' ? (
          <Field id="redirect-target-path" label={t(m.redirects.form.targetPath)}>
            <Input
              id="redirect-target-path"
              className="font-mono"
              value={targetPath}
              disabled={!canWrite}
              onChange={(event) => {
                setTargetPath(event.target.value);
              }}
            />
          </Field>
        ) : null}
        {targetType === 'url' ? (
          <Field id="redirect-target-url" label={t(m.redirects.form.targetUrl)}>
            <Input
              id="redirect-target-url"
              value={targetUrl}
              disabled={!canWrite}
              onChange={(event) => {
                setTargetUrl(event.target.value);
              }}
            />
          </Field>
        ) : null}
        {targetType === 'entity' ? (
          <>
            <Field id="redirect-entity-type" label={t(m.redirects.form.entityType)}>
              <Select
                id="redirect-entity-type"
                value={entityType}
                disabled={!canWrite}
                onValueChange={(value) => {
                  setEntityType(value as EntityType);
                  setEntity(null);
                }}
                options={REDIRECT_ENTITY_TYPE_VALUES.map((value) => ({
                  value,
                  label: t(m.redirects.entityTypes[value]),
                }))}
              />
            </Field>
            {entityType === 'home' ? null : (
              <EntityPicker
                label={t(m.redirects.form.entity)}
                disabled={!canWrite}
                queryKey={['redirect-target', entityType]}
                search={targetSearch(client, entityType)}
                value={entity ? [entity] : []}
                onChange={(picked) => {
                  setEntity(picked[0] ?? null);
                }}
              />
            )}
          </>
        ) : null}
        {targetType === 'none' ? null : (
          <Field id="redirect-status" label={t(m.redirects.form.status)}>
            <Select
              id="redirect-status"
              value={status}
              disabled={!canWrite}
              onValueChange={setStatus}
              options={STATUS_CODES.filter((code) => code !== '410').map((value) => ({
                value,
                label: t(m.redirects.statuses[value]),
              }))}
            />
          </Field>
        )}
        <Toggle
          id="redirect-query"
          label={t(m.redirects.form.preserveQuery)}
          checked={preserveQuery}
          disabled={!canWrite}
          onChange={setPreserveQuery}
        />
        {matchType === 'prefix' ? (
          <Toggle
            id="redirect-suffix"
            label={t(m.redirects.form.preserveSuffix)}
            checked={preserveSuffix}
            disabled={!canWrite}
            onChange={setPreserveSuffix}
          />
        ) : null}
        <Toggle
          id="redirect-forced"
          label={t(m.redirects.form.forced)}
          checked={forced}
          disabled={!canWrite}
          onChange={setForced}
        />
        {redirect === null ? null : (
          <Toggle
            id="redirect-enabled"
            label={t(m.redirects.form.enabled)}
            checked={enabled}
            disabled={!canWrite}
            onChange={setEnabled}
          />
        )}
        <Field id="redirect-note" label={t(m.redirects.form.note)}>
          <Textarea
            id="redirect-note"
            value={note}
            disabled={!canWrite}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </Field>
        <div className="flex justify-between gap-2">
          <div>
            {canWrite && redirect !== null ? (
              <Button
                type="button"
                variant="danger-outline"
                onClick={() => {
                  setConfirming(true);
                }}
              >
                {t(m.redirects.form.delete)}
              </Button>
            ) : null}
          </div>
          <div className="flex gap-2">
            <Button type="button" onClick={onClose}>
              {t(m.redirects.form.cancel)}
            </Button>
            {canWrite ? (
              <Button type="submit" variant="primary" disabled={saving}>
                {t(m.redirects.form.save)}
              </Button>
            ) : null}
          </div>
        </div>
      </form>
      {redirect ? (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t(m.redirects.form.deleteTitle)}
          body={t(m.redirects.form.deleteBody)}
          confirmLabel={t(m.redirects.form.delete)}
          destructive
          onConfirm={() => {
            void (async () => {
              try {
                await callOperation(client, urlRedirectDelete, { id: redirect.id });
                setConfirming(false);
                await queryClient.invalidateQueries();
                onClose();
              } catch (error) {
                setConfirming(false);
                failure(error);
              }
            })();
          }}
        />
      ) : null}
    </Dialog>
  );
}

function Toggle({
  id,
  label,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}

type TestOutcome = Awaited<ReturnType<typeof runTest>>;
const runTest = (client: ApiClientOptions, path: string) =>
  callOperation(client, urlRedirectTest, { path });

/** The Test URL modal: what the redirect rules do with a path, with the steps tried. */
function TestDialog({ client, onClose }: { client: ApiClientOptions; onClose: () => void }) {
  const t = useT();
  const [path, setPath] = useState('');
  const [outcome, setOutcome] = useState<TestOutcome | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async () => {
    setProblem(null);
    try {
      setOutcome(await runTest(client, path.trim()));
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.redirects.form.failed));
    }
  };
  const result = outcome?.result ?? null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.redirects.test)}
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run();
        }}
      >
        <Field id="redirect-test-path" label={t(m.redirects.tester.path)}>
          <Input
            id="redirect-test-path"
            className="font-mono"
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
            }}
          />
        </Field>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {outcome ? (
          <div className="flex flex-col gap-1 text-sm" data-testid="redirect-test-outcome">
            <p className="font-medium">
              {result === null
                ? t(m.redirects.tester.none)
                : result.status === 410
                  ? t(m.redirects.tester.gone)
                  : t(m.redirects.tester.redirect, {
                      status: result.status,
                      location: result.location ?? '',
                    })}
            </p>
            <ul className="text-muted-fg">
              {outcome.trace.map((step) => (
                <li key={`${step.step}:${step.rule_id ?? ''}`}>
                  {t(m.redirects.tester.step, { step: step.step, matched: String(step.matched) })}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            {t(m.redirects.tester.close)}
          </Button>
          <Button type="submit" variant="primary">
            {t(m.redirects.tester.run)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
