import {
  RELATION_RULE_STATUS_VALUES,
  RELATION_RULE_TEMPLATE_VALUES,
  type RelationRule,
} from '@commerce/contracts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Link, useRouter } from '@tanstack/react-router';
import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyPanel,
  ErrorPanel,
  Select,
  StatusBadge,
  type StatusTone,
} from '../../../shared/ui';
import { rulesQuery } from '../api/rule-queries';
import { merchandisingMessages } from '../lib/messages';
import { RULE_RELATION_TYPES } from '../lib/rule-form';
import { ruleMessages as m } from '../lib/rule-messages';
import type { RulesSearch } from '../lib/rule-search';
import {
  ActivateDialog,
  DeleteDialog,
  PauseDialog,
  useRuleActions,
  type BulkAction,
} from './rule-dialogs';
import { RuleEdgesSheet } from './rule-edges';
import { JOB_TONE } from './jobs-tab';
import { NewRuleButton } from './new-rule-button';

export const RULE_TONE: Record<RelationRule['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
};
const typeLabel = merchandisingMessages.relations.typeLabel;

export type StoreParams = { orgSlug: string; storeSlug: string; envSlug: string };
export type RulePermissions = { write: boolean; delete: boolean };
type Pending = { action: 'activate' | 'pause' | 'delete'; rules: readonly RelationRule[] } | null;

/** Which rules a bulk action applies to; the others of the selection are left as they are. */
const APPLIES: Record<BulkAction, (rule: RelationRule) => boolean> = {
  activate: (rule) => rule.status !== 'active',
  pause: (rule) => rule.status === 'active',
  run: (rule) => rule.status === 'active',
  delete: () => true,
};
const BULK_ACTIONS = ['activate', 'pause', 'run', 'delete'] as const;

/** Seconds a finished run took. */
const secondsOf = (run: NonNullable<RelationRule['last_run']>) =>
  run.started_at === null || run.completed_at === null
    ? undefined
    : Math.max(0, Date.parse(run.completed_at) - Date.parse(run.started_at)) / 1000;

/** The sources of the last run when it covered the whole catalogue (a partial run counts less). */
const sourcesOf = (run: RelationRule['last_run']) =>
  run?.status === 'completed' && run.scope.full === true ? run.stats.sources : undefined;

function RunDuration({ run }: { run: NonNullable<RelationRule['last_run']> }) {
  const format = useFormat();
  const seconds = secondsOf(run);
  return seconds === undefined ? null : (
    <span className="num text-muted-fg text-xs">{format.duration(seconds)}</span>
  );
}

/** §12.4 rules list: filters, the rule columns and the row actions. */
export function RulesTab({
  environmentId,
  params,
  search,
  onSearch,
  permissions,
}: {
  environmentId: string;
  params: StoreParams;
  search: RulesSearch;
  onSearch: (patch: Partial<RulesSearch>) => void;
  permissions: RulePermissions;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const actions = useRuleActions(client);
  const filters = { status: search.status, type: search.type, template: search.template };
  const rules = useInfiniteQuery(rulesQuery(api, environmentId, filters));
  const rows = rules.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = Object.values(filters).some((value) => value !== undefined);
  const [pending, setPending] = useState<Pending>(null);
  const close = () => {
    setPending(null);
  };
  const [edgesOf, setEdgesOf] = useState<RelationRule | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const chosen = rows.filter((rule) => selected.has(rule.id));
  const subject = {
    name:
      pending?.rules.length === 1
        ? (pending.rules[0]?.name ?? '')
        : t(m.bulk.rules, { count: pending?.rules.length ?? 0 }),
    count: pending?.rules.length ?? 0,
  };
  const only = pending?.rules.length === 1 ? pending.rules[0] : undefined;
  const bulk = async (action: BulkAction, list: readonly RelationRule[], option = false) => {
    close();
    await actions.bulk(action, list, option);
    setSelected(new Set());
  };
  const any = t(m.any);
  const selectable = permissions.write || permissions.delete;
  const duplicate = async (rule: RelationRule) => {
    const id = await actions.duplicate(rule);
    if (id === undefined) return;
    await router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId',
      params: { ...params, ruleId: id },
    });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex w-40 flex-col gap-1 text-xs">
          {t(m.filter.status)}
          <Select
            value={search.status ?? ''}
            onValueChange={(value) => {
              onSearch({ status: value === '' ? undefined : (value as RulesSearch['status']) });
            }}
            options={[
              { value: '', label: any },
              ...RELATION_RULE_STATUS_VALUES.map((value) => ({
                value,
                label: t(m.status[value]),
              })),
            ]}
          />
        </label>
        <label className="flex w-48 flex-col gap-1 text-xs">
          {t(m.filter.type)}
          <Select
            value={search.type ?? ''}
            onValueChange={(value) => {
              onSearch({ type: value === '' ? undefined : (value as RulesSearch['type']) });
            }}
            options={[
              { value: '', label: any },
              ...RULE_RELATION_TYPES.map((value) => ({ value, label: t(typeLabel[value]) })),
            ]}
          />
        </label>
        <label className="flex w-56 flex-col gap-1 text-xs">
          {t(m.filter.template)}
          <Select
            value={search.template ?? ''}
            onValueChange={(value) => {
              onSearch({
                template: value === '' ? undefined : (value as RulesSearch['template']),
              });
            }}
            options={[
              { value: '', label: any },
              ...RELATION_RULE_TEMPLATE_VALUES.map((value) => ({
                value,
                label: t(m.template[value]),
              })),
            ]}
          />
        </label>
      </div>
      {chosen.length === 0 ? null : (
        <div
          role="group"
          aria-label={t(m.bulk.selected, { count: chosen.length })}
          className="bg-subtle flex flex-wrap items-center gap-2 rounded-md px-3 py-1.5 text-sm"
        >
          <span className="num">{t(m.bulk.selected, { count: chosen.length })}</span>
          {BULK_ACTIONS.filter((action) =>
            action === 'delete' ? permissions.delete : permissions.write,
          ).map((action) => {
            const list = chosen.filter(APPLIES[action]);
            return (
              <Button
                key={action}
                size="sm"
                variant={action === 'delete' ? 'danger-outline' : 'secondary'}
                disabled={list.length === 0}
                onClick={() => {
                  if (action === 'run') void bulk('run', list);
                  else setPending({ action, rules: list });
                }}
              >
                {t(m.action[action])}
              </Button>
            );
          })}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setSelected(new Set());
            }}
          >
            {t(m.bulk.clear)}
          </Button>
        </div>
      )}
      {rules.isError ? (
        <ErrorPanel
          error={rules.error}
          onRetry={() => {
            void rules.refetch();
          }}
        />
      ) : rules.isPending ? null : rows.length === 0 ? (
        filtered ? (
          <p className="text-muted-fg text-sm">{t(m.list.noMatch)}</p>
        ) : (
          <EmptyPanel
            title={t(m.list.emptyTitle)}
            body={t(m.list.emptyBody)}
            actions={
              permissions.write ? (
                <NewRuleButton params={params}>{t(m.create)}</NewRuleButton>
              ) : undefined
            }
          />
        )
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t(m.title)}>
            <thead>
              <tr className="text-muted-fg text-left">
                {selectable ? (
                  <th className="w-8 py-1 pl-1">
                    <Checkbox
                      aria-label={t(m.bulk.selectAll)}
                      checked={chosen.length === rows.length}
                      onCheckedChange={(checked) => {
                        setSelected(new Set(checked ? rows.map((rule) => rule.id) : []));
                      }}
                    />
                  </th>
                ) : null}
                <th className="py-1 font-normal">{t(m.list.column.name)}</th>
                <th className="py-1 font-normal">{t(m.list.column.template)}</th>
                <th className="py-1 font-normal">{t(m.list.column.type)}</th>
                <th className="py-1 font-normal">{t(m.list.column.status)}</th>
                <th className="py-1 font-normal">{t(m.list.column.output)}</th>
                <th className="py-1 pr-6 text-right font-normal">{t(m.list.column.sources)}</th>
                <th className="py-1 pr-6 text-right font-normal">{t(m.list.column.edges)}</th>
                <th className="py-1 font-normal">{t(m.list.column.lastRun)}</th>
                <th className="py-1 text-right font-normal">{t(m.list.column.priority)}</th>
                <th className="py-1 font-normal">
                  <span className="sr-only">{t(m.list.column.actions)}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((rule) => (
                <tr key={rule.id} className="border-border hover:bg-subtle border-t">
                  {selectable ? (
                    <td className="py-1.5 pl-1">
                      <Checkbox
                        aria-label={t(m.bulk.select, { name: rule.name })}
                        checked={selected.has(rule.id)}
                        onCheckedChange={(checked) => {
                          const next = new Set(selected);
                          if (checked) next.add(rule.id);
                          else next.delete(rule.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                  ) : null}
                  <td className="py-1.5">
                    <Link
                      className="hover:underline"
                      to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId"
                      params={{ ...params, ruleId: rule.id }}
                    >
                      {rule.name}
                    </Link>
                    {rule.warnings.includes('same_leaf_category_allowed') ? (
                      <StatusBadge tone="warn" className="ml-2">
                        {t(m.list.warnings)}
                      </StatusBadge>
                    ) : null}
                  </td>
                  <td className="py-1.5">{t(m.template[rule.template_key])}</td>
                  <td className="py-1.5">{t(typeLabel[rule.relation_type])}</td>
                  <td className="py-1.5">
                    <StatusBadge tone={RULE_TONE[rule.status]}>
                      {t(m.status[rule.status])}
                    </StatusBadge>
                  </td>
                  <td className="py-1.5">{t(m.output[rule.output_status])}</td>
                  <td className="num py-1.5 pr-6 text-right">
                    {sourcesOf(rule.last_run) === undefined
                      ? null
                      : format.number(sourcesOf(rule.last_run) ?? 0)}
                  </td>
                  <td className="num py-1.5 pr-6 text-right">{format.number(rule.edge_count)}</td>
                  <td className="py-1.5">
                    {rule.last_run === null ? (
                      <span className="text-muted-fg">{t(m.list.never)}</span>
                    ) : (
                      <span className="flex items-center gap-2">
                        <StatusBadge tone={JOB_TONE[rule.last_run.status]}>
                          {t(m.jobs.status[rule.last_run.status])}
                        </StatusBadge>
                        <span className="text-muted-fg text-xs">
                          {format.relative(rule.last_run.completed_at ?? rule.last_run.created_at)}
                        </span>
                        <RunDuration run={rule.last_run} />
                      </span>
                    )}
                  </td>
                  <td className="num py-1.5 text-right">{format.number(rule.priority)}</td>
                  <td className="py-1.5 text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t(m.list.actionsFor, { name: rule.name })}
                        >
                          <MoreHorizontal className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onSelect={() => {
                            void router.navigate({
                              to: '/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId',
                              params: { ...params, ruleId: rule.id },
                            });
                          }}
                        >
                          {t(m.action.edit)}
                        </DropdownMenuItem>
                        {permissions.write && rule.status !== 'active' ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              setPending({ action: 'activate', rules: [rule] });
                            }}
                          >
                            {t(m.action.activate)}
                          </DropdownMenuItem>
                        ) : null}
                        {permissions.write && rule.status === 'active' ? (
                          <>
                            <DropdownMenuItem
                              onSelect={() => {
                                setPending({ action: 'pause', rules: [rule] });
                              }}
                            >
                              {t(m.action.pause)}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              onSelect={() => {
                                void actions.runNow(rule);
                              }}
                            >
                              {t(m.action.run)}
                            </DropdownMenuItem>
                          </>
                        ) : null}
                        <DropdownMenuItem
                          onSelect={() => {
                            onSearch({ tab: 'jobs', rule: rule.id, job: undefined });
                          }}
                        >
                          {t(m.action.viewRuns)}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onSelect={() => {
                            setEdgesOf(rule);
                          }}
                        >
                          {t(m.action.viewEdges)}
                        </DropdownMenuItem>
                        {permissions.write ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              void duplicate(rule);
                            }}
                          >
                            {t(m.action.duplicate)}
                          </DropdownMenuItem>
                        ) : null}
                        {permissions.delete ? (
                          <DropdownMenuItem
                            destructive
                            onSelect={() => {
                              setPending({ action: 'delete', rules: [rule] });
                            }}
                          >
                            {t(m.action.delete)}
                          </DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rules.hasNextPage ? (
        <div>
          <Button
            onClick={() => {
              void rules.fetchNextPage();
            }}
          >
            {t(m.loadMore)}
          </Button>
        </div>
      ) : null}
      {edgesOf === null ? null : (
        <RuleEdgesSheet
          rule={edgesOf}
          client={client}
          params={params}
          onClose={() => {
            setEdgesOf(null);
          }}
        />
      )}
      {pending?.action === 'activate' ? (
        <ActivateDialog
          rule={subject}
          onClose={close}
          onConfirm={() => {
            if (only) void actions.activate(only);
            else void bulk('activate', pending.rules);
          }}
        />
      ) : null}
      {pending?.action === 'pause' ? (
        <PauseDialog
          rule={subject}
          onClose={close}
          onConfirm={(removeEdges) => {
            close();
            if (only) void actions.pause(only, removeEdges);
            else void bulk('pause', pending.rules, removeEdges);
          }}
        />
      ) : null}
      {pending?.action === 'delete' ? (
        <DeleteDialog
          rule={subject}
          onClose={close}
          onConfirm={(keepEdges) => {
            close();
            if (only) void actions.remove(only, keepEdges);
            else void bulk('delete', pending.rules, keepEdges);
          }}
        />
      ) : null}
    </div>
  );
}
