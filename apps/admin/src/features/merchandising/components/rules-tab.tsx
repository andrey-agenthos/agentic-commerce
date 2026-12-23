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
import { ActivateDialog, DeleteDialog, PauseDialog, useRuleActions } from './rule-dialogs';
import { JOB_TONE } from './jobs-tab';

export const RULE_TONE: Record<RelationRule['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
};
const typeLabel = merchandisingMessages.relations.typeLabel;

export type StoreParams = { orgSlug: string; storeSlug: string; envSlug: string };
export type RulePermissions = { write: boolean; delete: boolean };
type Pending = { action: 'activate' | 'pause' | 'delete'; rule: RelationRule } | null;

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
  const actions = useRuleActions({ ...api, environmentId });
  const filters = { status: search.status, type: search.type, template: search.template };
  const rules = useInfiniteQuery(rulesQuery(api, environmentId, filters));
  const rows = rules.data?.pages.flatMap((page) => page.items) ?? [];
  const filtered = Object.values(filters).some((value) => value !== undefined);
  const [pending, setPending] = useState<Pending>(null);
  const close = () => {
    setPending(null);
  };
  const any = t(m.any);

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
                <Button variant="primary" asChild>
                  <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new" params={params}>
                    {t(m.create)}
                  </Link>
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" aria-label={t(m.title)}>
            <thead>
              <tr className="text-muted-fg text-left">
                <th className="py-1 font-normal">{t(m.list.column.name)}</th>
                <th className="py-1 font-normal">{t(m.list.column.template)}</th>
                <th className="py-1 font-normal">{t(m.list.column.type)}</th>
                <th className="py-1 font-normal">{t(m.list.column.status)}</th>
                <th className="py-1 font-normal">{t(m.list.column.output)}</th>
                <th className="py-1 text-right font-normal">{t(m.list.column.edges)}</th>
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
                  <td className="num py-1.5 text-right">{format.number(rule.edge_count)}</td>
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
                              setPending({ action: 'activate', rule });
                            }}
                          >
                            {t(m.action.activate)}
                          </DropdownMenuItem>
                        ) : null}
                        {permissions.write && rule.status === 'active' ? (
                          <>
                            <DropdownMenuItem
                              onSelect={() => {
                                setPending({ action: 'pause', rule });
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
                        {permissions.delete ? (
                          <DropdownMenuItem
                            destructive
                            onSelect={() => {
                              setPending({ action: 'delete', rule });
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
      {pending?.action === 'activate' ? (
        <ActivateDialog
          rule={pending.rule}
          onClose={close}
          onConfirm={() => {
            void actions.activate(pending.rule);
          }}
        />
      ) : null}
      {pending?.action === 'pause' ? (
        <PauseDialog
          rule={pending.rule}
          onClose={close}
          onConfirm={(removeEdges) => {
            close();
            void actions.pause(pending.rule, removeEdges);
          }}
        />
      ) : null}
      {pending?.action === 'delete' ? (
        <DeleteDialog
          rule={pending.rule}
          onClose={close}
          onConfirm={(keepEdges) => {
            close();
            void actions.remove(pending.rule, keepEdges);
          }}
        />
      ) : null}
    </div>
  );
}
