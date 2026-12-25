import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  COLLECTION_RULE_FIELDS,
  COLLECTION_RULE_OPERATORS,
  collectionConvertKind,
  collectionCreate,
  collectionDelete,
  collectionPreviewRules,
  collectionRematerialize,
  collectionUpdate,
  collectionUpdateChannelListings,
  type Collection,
  type CollectionRuleInput,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { DetailList, DetailSheet, EntitySurface, formMessages } from '../../../shared/form';
import { useRetained } from '../../../shared/hooks/use-retained';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Input, Select, useToast } from '../../../shared/ui';
import { collectionQuery } from '../api/queries';
import { collectionsMessages as m } from '../lib/messages';
import { decodeRuleValue, encodeRuleValue } from '../lib/rule-value';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type RuleDraft = {
  key: string;
  field: CollectionRuleInput['field'];
  operator: CollectionRuleInput['operator'];
  text: string;
  is_negated: boolean;
  channel: string | undefined;
  attribute: string | undefined;
};

const emptyRule = (): RuleDraft => ({
  key: crypto.randomUUID(),
  field: 'name',
  operator: 'contains',
  text: '',
  is_negated: false,
  channel: undefined,
  attribute: undefined,
});

type Channel = { id: string; name: string };

type CollectionSurfacesProps = {
  /** The open collection's id, `new` for the create dialog, or nothing (F25 §12.8.1). */
  item: string | undefined;
  /** `1` while the edit dialog is open over the collection's sheet. */
  edit: string | undefined;
  canWrite: boolean;
  canDelete: boolean;
  canPublish: boolean;
  channels: readonly Channel[];
  onClose: () => void;
  onEdit: (id: string) => void;
  onCloseForm: () => void;
  onOpenItem: (id: string) => void;
};

/**
 * What a collection row opens: a read-only side sheet with Edit, and a large centred dialog for the
 * create and edit form (rule builder, channels).
 */
export function CollectionDrawer({ item, edit, ...rest }: CollectionSurfacesProps) {
  const viewId = item !== undefined && item !== 'new' ? item : undefined;
  const formTarget =
    item === 'new'
      ? rest.canWrite
        ? 'new'
        : undefined
      : edit === '1' && rest.canWrite
        ? viewId
        : undefined;
  const sheet = useRetained(viewId);
  const form = useRetained(formTarget);
  return (
    <>
      {sheet.value === undefined ? null : (
        <CollectionSheet
          key={sheet.gen}
          id={sheet.value}
          open={sheet.open}
          canWrite={rest.canWrite}
          channels={rest.channels}
          onClose={rest.onClose}
          onEdit={rest.onEdit}
        />
      )}
      {form.value === undefined ? null : (
        <CollectionFormDialog key={form.gen} target={form.value} open={form.open} {...rest} />
      )}
    </>
  );
}

function ruleText(rule: Collection['rules'][number]) {
  return decodeRuleValue(rule.field, rule.operator, rule.value);
}

function CollectionSheet({
  id,
  open,
  canWrite,
  channels,
  onClose,
  onEdit,
}: {
  id: string;
  open: boolean;
  canWrite: boolean;
  channels: readonly Channel[];
  onClose: () => void;
  onEdit: (id: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: collection, isError } = useQuery(collectionQuery(api, environmentId, id));
  const [converting, setConverting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const isSmart = collection?.kind === 'smart';

  const convert = async () => {
    try {
      await callOperation(client, collectionConvertKind, { id, to: 'manual' });
      setConverting(false);
      await queryClient.invalidateQueries();
    } catch {
      setConverting(false);
      setProblem(t(m.detail.convertFailed));
    }
  };

  return (
    <>
      <DetailSheet
        open={open}
        title={collection?.name ?? t(m.detail.title)}
        size="lg"
        loading={collection === undefined && !isError}
        failed={collection === undefined && isError}
        onEdit={
          canWrite
            ? () => {
                onEdit(id);
              }
            : undefined
        }
        onClose={onClose}
      >
        {collection ? (
          <div className="flex flex-col gap-4">
            {problem ? (
              <p role="alert" className="text-bad-fg text-sm">
                {problem}
              </p>
            ) : null}
            {collection.materialization.error ? (
              <p role="status" className="text-bad-fg text-sm">
                {t(m.detail.error, { message: collection.materialization.error.message })}
              </p>
            ) : null}
            <p className="text-muted-fg num text-sm">
              {t(m.detail.summary, {
                kind: t(isSmart ? m.kind.smart : m.kind.manual),
                status: t(m.status[collection.materialization.status]),
                products: format.number(collection.product_count),
                pins: format.number(collection.pins_count),
                exclusions: format.number(collection.exclusions_count),
              })}
            </p>
            {canWrite && isSmart ? (
              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    void callOperation(client, collectionRematerialize, { id }).then(() =>
                      queryClient.invalidateQueries(),
                    );
                  }}
                >
                  {t(m.detail.rematerialize)}
                </Button>
                <Button
                  onClick={() => {
                    setConverting(true);
                  }}
                >
                  {t(m.detail.convert)}
                </Button>
              </div>
            ) : null}
            <DetailList
              rows={[
                { label: t(m.form.name), value: collection.name },
                { label: t(m.form.slug), value: <span className="num">{collection.slug}</span> },
                ...(isSmart
                  ? [
                      {
                        label: t(m.rules.match),
                        value: t(
                          collection.rule_match === 'any' ? m.rules.matchAny : m.rules.matchAll,
                        ),
                      },
                      {
                        label: t(m.rules.scope),
                        value: t(
                          collection.evaluation_scope === 'per_channel'
                            ? m.rules.scopePerChannel
                            : m.rules.scopeGlobal,
                        ),
                      },
                      {
                        label: t(m.rules.title),
                        value: (
                          <ul className="flex flex-col gap-1">
                            {collection.rules.map((rule) => (
                              <li key={rule.rule_id} className="num">
                                {rule.is_negated ? `${t(m.rules.negated)} ` : ''}
                                {rule.field} {rule.operator} {ruleText(rule)}
                              </li>
                            ))}
                          </ul>
                        ),
                      },
                    ]
                  : []),
                ...channels.map((channel) => ({
                  label: channel.name,
                  value: t(
                    collection.channel_listings.some(
                      (l) => l.channel.id === channel.id && l.is_published,
                    )
                      ? formMessages.yes
                      : formMessages.no,
                  ),
                })),
              ]}
            />
          </div>
        ) : null}
      </DetailSheet>
      <Dialog
        open={converting}
        onOpenChange={setConverting}
        title={t(m.detail.convertTitle)}
        description={t(m.detail.convertBody)}
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setConverting(false);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void convert();
            }}
          >
            {t(m.detail.confirmConvert)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function CollectionFormDialog({
  target,
  open,
  ...rest
}: Omit<CollectionSurfacesProps, 'item' | 'edit' | 'onEdit'> & { target: string; open: boolean }) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const creating = target === 'new';
  const { data: collection } = useQuery({
    ...collectionQuery(api, environmentId, creating ? '' : target),
    enabled: !creating,
  });
  if (!creating && !collection) return null;
  return (
    <CollectionForm collection={creating ? null : (collection ?? null)} open={open} {...rest} />
  );
}

function initialDraft(collection: Collection | null) {
  return {
    name: collection?.name ?? '',
    rules: (collection?.rules ?? []).map((rule): RuleDraft => ({
      key: rule.rule_id,
      field: rule.field,
      operator: rule.operator,
      text: decodeRuleValue(rule.field, rule.operator, rule.value),
      is_negated: rule.is_negated,
      channel: rule.channel_id ?? undefined,
      attribute: rule.attribute ?? undefined,
    })),
    match: collection?.rule_match ?? 'all',
    scope: collection?.evaluation_scope ?? 'global',
    published: Object.fromEntries(
      (collection?.channel_listings ?? []).map((l) => [l.channel.id, l.is_published]),
    ) as Record<string, boolean>,
  };
}

function CollectionForm({
  collection,
  open,
  canWrite,
  canDelete,
  canPublish,
  channels,
  onClose,
  onCloseForm,
  onOpenItem,
  onCreated,
  initialName,
}: Omit<CollectionSurfacesProps, 'item' | 'edit' | 'onEdit' | 'onOpenItem'> & {
  collection: Collection | null;
  open: boolean;
  onOpenItem?: (id: string) => void;
  /** Create dialog over another page (F25 §12.8.2): gets the new collection. */
  onCreated?: (created: { id: string; name: string }) => void;
  initialName?: string;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const toast = useToast();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const creating = collection === null;
  const initial = initialDraft(collection);
  const [kind, setKind] = useState<'manual' | 'smart'>('manual');
  const isSmart = creating ? kind === 'smart' : collection.kind === 'smart';

  const [name, setName] = useState(initial.name || (initialName ?? ''));
  const [problem, setProblem] = useState<string | null>(null);
  const [rules, setRules] = useState<RuleDraft[]>(initial.rules);
  const [match, setMatch] = useState(initial.match);
  const [scope, setScope] = useState(initial.scope);
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [published, setPublished] = useState<Record<string, boolean>>(initial.published);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [inUse, setInUse] = useState(false);
  const idPrefix = useId();

  const fail = (error: unknown, fallback: string) => {
    const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
    setProblem(first?.field ? `${first.field}: ${first.message}` : fallback);
  };
  const refresh = () => queryClient.invalidateQueries();

  const ruleInputs = (): CollectionRuleInput[] =>
    rules.map((rule) => ({
      field: rule.field,
      operator: rule.operator,
      value: encodeRuleValue(rule.field, rule.operator, rule.text),
      ...(rule.is_negated ? { is_negated: true } : {}),
      ...(rule.channel ? { channel: rule.channel } : {}),
      ...(rule.attribute ? { attribute: rule.attribute } : {}),
    }));

  const dirty = creating
    ? name.trim() !== '' || rules.length > 0
    : JSON.stringify({ name, rules, match, scope, published }) !== JSON.stringify({ ...initial });

  const preview = async () => {
    setProblem(null);
    try {
      const result = await callOperation(client, collectionPreviewRules, {
        rules: ruleInputs(),
        rule_match: match,
        evaluation_scope: scope,
        ...(collection ? { collection_id: collection.id } : {}),
      });
      setPreviewCount(result.counts.reduce((max, c) => Math.max(max, c.total), 0));
    } catch (error) {
      setPreviewCount(null);
      fail(error, t(m.rules.failed));
    }
  };

  const listingInputs = () =>
    channels.map((channel) => ({
      channel_id: channel.id,
      is_published: published[channel.id] ?? false,
    }));

  const save = async () => {
    setProblem(null);
    if (name.trim() === '') {
      setProblem(t(m.form.required));
      return;
    }
    if (isSmart && rules.length === 0) {
      setProblem(t(m.rules.empty));
      return;
    }
    setSaving(true);
    try {
      if (creating) {
        const created = await callOperation(client, collectionCreate, {
          name: name.trim(),
          kind,
          ...(isSmart ? { rule_match: match, evaluation_scope: scope, rules: ruleInputs() } : {}),
          ...(canPublish ? { channel_listings: listingInputs() } : {}),
        });
        await refresh();
        onCloseForm();
        onCreated?.(created);
        toast.show({
          message: t(m.toast.created, { name: created.name }),
          ...(onOpenItem && !onCreated
            ? {
                action: {
                  label: t(m.toast.view, { name: created.name }),
                  onSelect: () => {
                    onOpenItem(created.id);
                  },
                },
                durationMs: 10_000,
              }
            : {}),
        });
      } else {
        await callOperation(client, collectionUpdate, {
          id: collection.id,
          expected_version: collection.version,
          name: name.trim(),
          ...(isSmart ? { rule_match: match, evaluation_scope: scope, rules: ruleInputs() } : {}),
        });
        if (canPublish) {
          await callOperation(client, collectionUpdateChannelListings, {
            id: collection.id,
            add_or_update: listingInputs(),
          });
        }
        await refresh();
        onCloseForm();
        toast.show({ message: t(m.toast.saved, { name: name.trim() }) });
      }
    } catch (error) {
      fail(error, t(m.form.failed));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (force: boolean) => {
    if (collection === null) return;
    try {
      await callOperation(client, collectionDelete, {
        id: collection.id,
        ...(force ? { force: true } : {}),
      });
      await refresh();
      setConfirming(false);
      onClose();
      toast.show({ message: t(m.toast.deleted, { name: collection.name }) });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'DEPENDENCY') setInUse(true);
      else {
        setConfirming(false);
        setProblem(t(m.detail.deleteFailed));
      }
    }
  };

  const updateRule = (index: number, patch: Partial<RuleDraft>) => {
    setRules(rules.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)));
    setPreviewCount(null);
  };

  return (
    <>
      <EntitySurface
        open={open}
        width="large"
        title={creating ? t(m.createTitle) : collection.name}
        mode={creating ? 'create' : 'edit'}
        formId="collection-form"
        canWrite={canWrite}
        dirty={dirty}
        submitting={saving}
        onClose={onCloseForm}
        onReset={() => {
          const fresh = initialDraft(collection);
          setName(fresh.name);
          setRules(fresh.rules);
          setMatch(fresh.match);
          setScope(fresh.scope);
          setPublished(fresh.published);
          setPreviewCount(null);
        }}
        deleteAction={
          collection && canDelete
            ? {
                label: t(m.detail.delete),
                onSelect: () => {
                  setInUse(false);
                  setConfirming(true);
                },
              }
            : undefined
        }
      >
        <form
          id="collection-form"
          className="flex flex-col gap-6"
          onSubmit={(event) => {
            event.preventDefault();
            // A dialog over another form: its submit must not reach that form (FE-48b).
            event.stopPropagation();
            void save();
          }}
        >
          {problem ? (
            <p role="alert" className="text-bad-fg text-sm">
              {problem}
            </p>
          ) : null}

          <section className="flex flex-col gap-2">
            <label htmlFor={`${idPrefix}-name`} className="text-sm font-medium">
              {t(m.form.name)}
            </label>
            <Input
              id={`${idPrefix}-name`}
              type="text"
              disabled={!canWrite}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </section>

          {creating ? (
            <section className="flex flex-col gap-2">
              <label htmlFor={`${idPrefix}-kind`} className="text-sm font-medium">
                {t(m.form.kind)}
              </label>
              <Select
                id={`${idPrefix}-kind`}
                value={kind}
                onValueChange={(next) => {
                  setKind(next as 'manual' | 'smart');
                }}
                options={[
                  { value: 'manual', label: t(m.form.kindManual) },
                  { value: 'smart', label: t(m.form.kindSmart) },
                ]}
              />
            </section>
          ) : null}

          {isSmart ? (
            <section className="flex flex-col gap-3" aria-labelledby="rules-title">
              <h2 id="rules-title" className="text-sm font-semibold">
                {t(m.rules.title)}
              </h2>
              <div className="flex flex-wrap gap-3">
                <div className="flex items-center gap-2 text-sm">
                  <span>{t(m.rules.match)}</span>
                  <Select
                    aria-label={t(m.rules.match)}
                    className="w-40"
                    value={match}
                    disabled={!canWrite}
                    onValueChange={(next) => {
                      setMatch(next as 'all' | 'any');
                    }}
                    options={[
                      { value: 'all', label: t(m.rules.matchAll) },
                      { value: 'any', label: t(m.rules.matchAny) },
                    ]}
                  />
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <span>{t(m.rules.scope)}</span>
                  <Select
                    aria-label={t(m.rules.scope)}
                    className="w-60"
                    value={scope}
                    disabled={!canWrite}
                    onValueChange={(next) => {
                      setScope(next as 'global' | 'per_channel');
                    }}
                    options={[
                      { value: 'global', label: t(m.rules.scopeGlobal) },
                      { value: 'per_channel', label: t(m.rules.scopePerChannel) },
                    ]}
                  />
                </div>
              </div>
              {rules.map((rule, index) => (
                <div key={rule.key} className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1 text-sm">
                    <Checkbox
                      id={`${idPrefix}-neg-${rule.key}`}
                      checked={rule.is_negated}
                      disabled={!canWrite}
                      onCheckedChange={(checked) => {
                        updateRule(index, { is_negated: checked });
                      }}
                    />
                    <label htmlFor={`${idPrefix}-neg-${rule.key}`}>{t(m.rules.negated)}</label>
                  </div>
                  <Select
                    aria-label={t(m.rules.field)}
                    className="w-44"
                    value={rule.field}
                    disabled={!canWrite}
                    onValueChange={(next) => {
                      updateRule(index, { field: next as RuleDraft['field'] });
                    }}
                    options={COLLECTION_RULE_FIELDS.map((field) => ({
                      value: field,
                      label: field,
                    }))}
                  />
                  <Select
                    aria-label={t(m.rules.operator)}
                    className="w-40"
                    value={rule.operator}
                    disabled={!canWrite}
                    onValueChange={(next) => {
                      updateRule(index, { operator: next as RuleDraft['operator'] });
                    }}
                    options={COLLECTION_RULE_OPERATORS.map((operator) => ({
                      value: operator,
                      label: operator,
                    }))}
                  />
                  <Input
                    aria-label={t(m.rules.value)}
                    type="text"
                    className="w-48"
                    value={rule.text}
                    disabled={!canWrite}
                    onChange={(event) => {
                      updateRule(index, { text: event.target.value });
                    }}
                  />
                  {canWrite ? (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setRules(rules.filter((_, at) => at !== index));
                        setPreviewCount(null);
                      }}
                    >
                      {t(m.rules.remove)}
                    </Button>
                  ) : null}
                </div>
              ))}
              {canWrite ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setRules([...rules, emptyRule()]);
                    }}
                  >
                    {t(m.rules.add)}
                  </Button>
                  <Button
                    variant="secondary"
                    onClick={() => {
                      void preview();
                    }}
                  >
                    {t(m.rules.preview)}
                  </Button>
                  {previewCount === null ? null : (
                    <span role="status" className="num text-sm">
                      {t(m.rules.previewResult, { count: format.number(previewCount) })}
                    </span>
                  )}
                </div>
              ) : null}
            </section>
          ) : null}

          <section className="flex flex-col gap-2" aria-labelledby="listings-title">
            <h2 id="listings-title" className="text-sm font-semibold">
              {t(m.listings.title)}
            </h2>
            {channels.map((channel) => (
              <div key={channel.id} className="flex items-center gap-2 text-sm">
                <Checkbox
                  id={`${idPrefix}-ch-${channel.id}`}
                  checked={published[channel.id] ?? false}
                  disabled={!canPublish}
                  onCheckedChange={(checked) => {
                    setPublished({ ...published, [channel.id]: checked });
                  }}
                />
                <label htmlFor={`${idPrefix}-ch-${channel.id}`}>
                  {t(m.listings.channelPublished, { channel: channel.name })}
                </label>
              </div>
            ))}
          </section>
        </form>
      </EntitySurface>

      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t(m.detail.deleteTitle)}
        description={inUse ? t(m.detail.inUse) : t(m.detail.deleteBody)}
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setConfirming(false);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              void remove(inUse);
            }}
          >
            {t(inUse ? m.detail.forceDelete : m.detail.confirmDelete)}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/**
 * F25 §12.8.2 (BR-F25-56): the collection form as a create dialog over another page, for entity
 * pickers. `onCreated` gets the new collection; the page underneath keeps its state. The caller
 * offers it only with `collections:write`.
 */
export function CreateCollectionDialog({
  open,
  initialName,
  onCreated,
  onClose,
}: {
  open: boolean;
  initialName?: string;
  onCreated: (created: { id: string; name: string }) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { data: context } = useQuery(
    dashboardContextQuery(router.options.context.api, environmentId),
  );
  if (!open || !context) return null;
  return (
    <CollectionForm
      collection={null}
      open
      canWrite
      canDelete={false}
      canPublish={can(context.permissions, 'collections:publish')}
      channels={context.channels}
      {...(initialName === undefined ? {} : { initialName })}
      onCreated={onCreated}
      onClose={onClose}
      onCloseForm={onClose}
    />
  );
}
