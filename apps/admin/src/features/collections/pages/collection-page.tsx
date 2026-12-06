import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  COLLECTION_RULE_FIELDS,
  COLLECTION_RULE_OPERATORS,
  collectionConvertKind,
  collectionDelete,
  collectionPreviewRules,
  collectionRematerialize,
  collectionUpdate,
  collectionUpdateChannelListings,
  type CollectionRuleInput,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, PageHeader, inputClass } from '../../../shared/ui';
import { collectionQuery } from '../api/queries';
import { collectionsMessages as m } from '../lib/messages';
import { decodeRuleValue, encodeRuleValue } from '../lib/rule-value';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/collections/$collectionId');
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

export function CollectionPage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { collectionId } = route.useParams();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: collection } = useSuspenseQuery(collectionQuery(api, environmentId, collectionId));
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'collections:write');
  const canDelete = can(dashboard.permissions, 'collections:delete');
  const canPublish = can(dashboard.permissions, 'collections:publish');
  const isSmart = collection.kind === 'smart';

  const [name, setName] = useState(collection.name);
  const [problem, setProblem] = useState<string | null>(null);
  const [rules, setRules] = useState<RuleDraft[]>(
    collection.rules.map((rule) => ({
      key: rule.rule_id,
      field: rule.field,
      operator: rule.operator,
      text: decodeRuleValue(rule.field, rule.operator, rule.value),
      is_negated: rule.is_negated,
      channel: rule.channel_id ?? undefined,
      attribute: rule.attribute ?? undefined,
    })),
  );
  const [match, setMatch] = useState(collection.rule_match ?? 'all');
  const [scope, setScope] = useState(collection.evaluation_scope ?? 'global');
  const [previewCount, setPreviewCount] = useState<number | null>(null);
  const [published, setPublished] = useState<Record<string, boolean>>(
    Object.fromEntries(collection.channel_listings.map((l) => [l.channel.id, l.is_published])),
  );
  const [confirming, setConfirming] = useState<'delete' | 'convert' | null>(null);
  const [inUse, setInUse] = useState(false);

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

  const saveName = async () => {
    setProblem(null);
    try {
      await callOperation(client, collectionUpdate, {
        id: collection.id,
        expected_version: collection.version,
        name: name.trim(),
      });
      await refresh();
    } catch (error) {
      fail(error, t(m.form.failed));
    }
  };

  const saveRules = async () => {
    setProblem(null);
    if (rules.length === 0) {
      setProblem(t(m.rules.empty));
      return;
    }
    try {
      await callOperation(client, collectionUpdate, {
        id: collection.id,
        expected_version: collection.version,
        rule_match: match,
        evaluation_scope: scope,
        rules: ruleInputs(),
      });
      await refresh();
    } catch (error) {
      fail(error, t(m.rules.failed));
    }
  };

  const preview = async () => {
    setProblem(null);
    try {
      const result = await callOperation(client, collectionPreviewRules, {
        rules: ruleInputs(),
        rule_match: match,
        evaluation_scope: scope,
        collection_id: collection.id,
      });
      setPreviewCount(result.counts.reduce((max, c) => Math.max(max, c.total), 0));
    } catch (error) {
      setPreviewCount(null);
      fail(error, t(m.rules.failed));
    }
  };

  const saveListings = async () => {
    setProblem(null);
    try {
      await callOperation(client, collectionUpdateChannelListings, {
        id: collection.id,
        add_or_update: dashboard.channels.map((channel) => ({
          channel_id: channel.id,
          is_published: published[channel.id] ?? false,
        })),
      });
      await refresh();
    } catch (error) {
      fail(error, t(m.listings.failed));
    }
  };

  const remove = async (force: boolean) => {
    try {
      await callOperation(client, collectionDelete, {
        id: collection.id,
        ...(force ? { force: true } : {}),
      });
      await refresh();
      await router.navigate({
        to: '/$orgSlug/$storeSlug/$envSlug/collections',
        params,
        search: {},
      });
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      if (first?.code === 'DEPENDENCY') setInUse(true);
      else {
        setConfirming(null);
        setProblem(t(m.detail.deleteFailed));
      }
    }
  };

  const convert = async () => {
    try {
      await callOperation(client, collectionConvertKind, {
        id: collection.id,
        to: 'manual',
      });
      setConfirming(null);
      await refresh();
    } catch {
      setConfirming(null);
      setProblem(t(m.detail.convertFailed));
    }
  };

  const updateRule = (index: number, patch: Partial<RuleDraft>) => {
    setRules(rules.map((rule, at) => (at === index ? { ...rule, ...patch } : rule)));
    setPreviewCount(null);
  };

  return (
    <>
      <PageHeader
        title={collection.name}
        actions={
          <div className="flex gap-2">
            {isSmart && canWrite ? (
              <Button
                variant="secondary"
                onClick={() => {
                  void callOperation(client, collectionRematerialize, { id: collection.id }).then(
                    refresh,
                  );
                }}
              >
                {t(m.detail.rematerialize)}
              </Button>
            ) : null}
            {isSmart && canWrite ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setConfirming('convert');
                }}
              >
                {t(m.detail.convert)}
              </Button>
            ) : null}
            {canDelete ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setInUse(false);
                  setConfirming('delete');
                }}
              >
                {t(m.detail.delete)}
              </Button>
            ) : null}
          </div>
        }
      />
      <div className="flex max-w-3xl flex-col gap-6 p-6">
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

        <section className="flex flex-col gap-2">
          <label htmlFor="collection-name" className="text-sm font-medium">
            {t(m.form.name)}
          </label>
          <div className="flex gap-2">
            <input
              id="collection-name"
              type="text"
              className={inputClass}
              disabled={!canWrite}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
            {canWrite ? (
              <Button
                variant="primary"
                onClick={() => {
                  void saveName();
                }}
              >
                {t(m.form.save)}
              </Button>
            ) : null}
          </div>
        </section>

        {isSmart ? (
          <section className="flex flex-col gap-3" aria-labelledby="rules-title">
            <h2 id="rules-title" className="text-sm font-semibold">
              {t(m.rules.title)}
            </h2>
            <div className="flex flex-wrap gap-3">
              <label className="flex items-center gap-2 text-sm">
                {t(m.rules.match)}
                <select
                  className={inputClass}
                  value={match}
                  disabled={!canWrite}
                  onChange={(event) => {
                    setMatch(event.target.value as 'all' | 'any');
                  }}
                >
                  <option value="all">{t(m.rules.matchAll)}</option>
                  <option value="any">{t(m.rules.matchAny)}</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm">
                {t(m.rules.scope)}
                <select
                  className={inputClass}
                  value={scope}
                  disabled={!canWrite}
                  onChange={(event) => {
                    setScope(event.target.value as 'global' | 'per_channel');
                  }}
                >
                  <option value="global">{t(m.rules.scopeGlobal)}</option>
                  <option value="per_channel">{t(m.rules.scopePerChannel)}</option>
                </select>
              </label>
            </div>
            {rules.map((rule, index) => (
              <div key={rule.key} className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1 text-sm">
                  <input
                    type="checkbox"
                    checked={rule.is_negated}
                    disabled={!canWrite}
                    onChange={(event) => {
                      updateRule(index, { is_negated: event.target.checked });
                    }}
                  />
                  {t(m.rules.negated)}
                </label>
                <select
                  aria-label={t(m.rules.field)}
                  className={inputClass}
                  value={rule.field}
                  disabled={!canWrite}
                  onChange={(event) => {
                    updateRule(index, { field: event.target.value as RuleDraft['field'] });
                  }}
                >
                  {COLLECTION_RULE_FIELDS.map((field) => (
                    <option key={field} value={field}>
                      {field}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t(m.rules.operator)}
                  className={inputClass}
                  value={rule.operator}
                  disabled={!canWrite}
                  onChange={(event) => {
                    updateRule(index, { operator: event.target.value as RuleDraft['operator'] });
                  }}
                >
                  {COLLECTION_RULE_OPERATORS.map((operator) => (
                    <option key={operator} value={operator}>
                      {operator}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={t(m.rules.value)}
                  type="text"
                  className={inputClass}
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
                <Button
                  variant="primary"
                  onClick={() => {
                    void saveRules();
                  }}
                >
                  {t(m.rules.save)}
                </Button>
                {previewCount === null ? null : (
                  <span role="status" className="text-sm num">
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
          {dashboard.channels.map((channel) => (
            <label key={channel.id} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={published[channel.id] ?? false}
                disabled={!canPublish}
                onChange={(event) => {
                  setPublished({ ...published, [channel.id]: event.target.checked });
                }}
              />
              {t(m.listings.channelPublished, { channel: channel.name })}
            </label>
          ))}
          {canPublish ? (
            <div>
              <Button
                variant="secondary"
                onClick={() => {
                  void saveListings();
                }}
              >
                {t(m.listings.save)}
              </Button>
            </div>
          ) : null}
        </section>
      </div>

      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null);
        }}
        title={t(confirming === 'convert' ? m.detail.convertTitle : m.detail.deleteTitle)}
        description={
          confirming === 'convert'
            ? t(m.detail.convertBody)
            : inUse
              ? t(m.detail.inUse)
              : t(m.detail.deleteBody)
        }
      >
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setConfirming(null);
            }}
          >
            {t(m.detail.cancel)}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (confirming === 'convert') void convert();
              else void remove(inUse);
            }}
          >
            {t(
              confirming === 'convert'
                ? m.detail.confirmConvert
                : inUse
                  ? m.detail.forceDelete
                  : m.detail.confirmDelete,
            )}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
