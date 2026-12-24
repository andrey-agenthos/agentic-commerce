import { callOperation } from '@commerce/api-client';
import {
  MERCH_RULE_STATUS_VALUES,
  MERCH_RULE_TRIGGER_VALUES,
  searchMerchandisingRuleActivate,
  searchMerchandisingRuleArchive,
  searchMerchandisingRuleDelete,
  searchMerchandisingRuleDuplicate,
  searchMerchandisingRuleList,
  searchMerchandisingRulePause,
  searchMerchandisingRuleReorder,
  searchMerchandisingRuleRestore,
  type MerchandisingRule,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDown, ArrowUp, EyeOff, MoreHorizontal, Pin } from 'lucide-react';
import { useId, useState } from 'react';
import { useFormat, useT, type Translate } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Select,
  StatusBadge,
  Switch,
  type StatusTone,
} from '../../../shared/ui';
import { rulesQuery } from '../api/queries';
import { Labeled } from '../components/inputs';
import { useSearchApi, useSearchContext, useStoreParams } from '../hooks/use-search-api';
import { errorText } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import type { ListTabProps } from '../lib/search-schema';

const STATUS_TONE: Record<MerchandisingRule['status'], StatusTone> = {
  draft: 'neutral',
  active: 'ok',
  paused: 'warn',
  archived: 'neutral',
};
const LIVE_TONE: Record<MerchandisingRule['live_state'], StatusTone> = {
  live: 'ok',
  scheduled: 'info',
  expired: 'neutral',
  off: 'neutral',
};

/** "Query: summer dress (+3)", "Category page". */
export function triggerSummary(t: Translate, rule: MerchandisingRule): string {
  if (rule.trigger_type === 'query') {
    return t(m.rules.triggerQuery, {
      count: rule.queries.length,
      first: rule.queries[0] ?? '',
      more: Math.max(rule.queries.length - 1, 0),
    });
  }
  return t(m.triggers[rule.trigger_type]);
}

type StatusVerb = 'activate' | 'pause' | 'archive' | 'restore';
const STATUS_OPS = {
  activate: searchMerchandisingRuleActivate,
  pause: searchMerchandisingRulePause,
  archive: searchMerchandisingRuleArchive,
  restore: searchMerchandisingRuleRestore,
} as const;

/** The status changes a rule allows (§7.2). */
export function statusVerbs(status: MerchandisingRule['status']): StatusVerb[] {
  switch (status) {
    case 'draft':
      return ['activate', 'archive'];
    case 'active':
      return ['pause', 'archive'];
    case 'paused':
      return ['activate', 'archive'];
    case 'archived':
      return ['restore'];
  }
}

/** Runs a status change of a rule. */
export function changeRuleStatus(
  api: Parameters<typeof callOperation>[0],
  verb: StatusVerb,
  id: string,
) {
  return callOperation(api, STATUS_OPS[verb], { id });
}

/** Settings › Search › Merchandising rules (§12.13 list). */
export function RulesTab({ search, setSearch }: ListTabProps) {
  const t = useT();
  const format = useFormat();
  const api = useSearchApi();
  const params = useStoreParams();
  const { dashboard, canWrite } = useSearchContext();
  const queryClient = useQueryClient();
  const filter = {
    ...(search.q ? { search: search.q } : {}),
    ...(search.status ? { status: search.status } : {}),
    ...(search.trigger ? { trigger: search.trigger } : {}),
    ...(search.live ? { live: true } : {}),
  };
  const rules = useQuery(rulesQuery(api, filter));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [deleting, setDeleting] = useState<MerchandisingRule | null>(null);
  const [duplicating, setDuplicating] = useState<MerchandisingRule | null>(null);
  const items = rules.data?.items ?? [];
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: [searchMerchandisingRuleList.name] });
  const run = async (action: () => Promise<unknown>, done: string) => {
    setMessage(null);
    try {
      await action();
      await refresh();
      setMessage({ ok: true, text: done });
    } catch (error) {
      setMessage({ ok: false, text: errorText(t, error) });
    }
  };
  /** Swaps the priorities of two neighbours (equal ones are spread first). */
  const swap = (index: number, delta: -1 | 1) => {
    const a = items[index];
    const b = items[index + delta];
    if (!a || !b) return;
    const aPriority = b.priority === a.priority ? a.priority + delta : b.priority;
    void run(
      () =>
        callOperation(api, searchMerchandisingRuleReorder, {
          items: [
            { id: a.id, priority: Math.max(aPriority, 0) },
            { id: b.id, priority: a.priority },
          ],
        }),
      t(m.rules.reordered),
    );
  };
  const channelNames = (ids: readonly string[]) =>
    ids.length === 0
      ? t(m.common.allChannels)
      : ids.map((id) => dashboard.channels.find((item) => item.id === id)?.name ?? id).join(', ');
  const ordered = !search.q && !search.status && !search.trigger && !search.live;

  return (
    <section
      aria-label={t(m.rules.title)}
      className="mx-auto flex w-full max-w-[1120px] flex-col gap-3 p-4 lg:p-6"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-sm font-semibold">{t(m.rules.title)}</h2>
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
          aria-label={t(m.rules.filterStatus)}
          className="w-36"
          value={search.status ?? ''}
          onValueChange={(value) => {
            setSearch({ status: value === '' ? undefined : value });
          }}
          options={[
            { value: '', label: t(m.common.all) },
            ...MERCH_RULE_STATUS_VALUES.map((value) => ({
              value,
              label: t(m.ruleStatus[value]),
            })),
          ]}
        />
        <Select
          aria-label={t(m.rules.filterTrigger)}
          className="w-52"
          value={search.trigger ?? ''}
          onValueChange={(value) => {
            setSearch({ trigger: value === '' ? undefined : value });
          }}
          options={[
            { value: '', label: t(m.common.all) },
            ...MERCH_RULE_TRIGGER_VALUES.map((value) => ({ value, label: t(m.triggers[value]) })),
          ]}
        />
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={search.live === true}
            onCheckedChange={(checked) => {
              setSearch({ live: checked ? true : undefined });
            }}
          />
          {t(m.rules.liveNow)}
        </label>
        {canWrite ? (
          <Button asChild variant="primary">
            <Link to="/$orgSlug/$storeSlug/$envSlug/settings/search/rules/new" params={params}>
              {t(m.rules.create)}
            </Link>
          </Button>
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
      {rules.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.common.loadFailed)}
        </p>
      ) : rules.data && items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.common.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.rules.priority)}</th>
              <th className="py-1 font-normal">{t(m.rules.name)}</th>
              <th className="py-1 font-normal">{t(m.rules.trigger)}</th>
              <th className="py-1 font-normal">{t(m.rules.actions)}</th>
              <th className="py-1 font-normal">{t(m.rules.channels)}</th>
              <th className="py-1 font-normal">{t(m.rules.schedule)}</th>
              <th className="py-1 font-normal">{t(m.rules.status)}</th>
              <th className="py-1 font-normal">{t(m.rules.matches)}</th>
              <th className="py-1 font-normal">
                <span className="sr-only">{t(m.common.actions)}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {items.map((rule, index) => (
              <tr key={rule.id} className="border-border border-t align-top">
                <td className="num py-2 whitespace-nowrap">
                  {rule.priority}
                  {canWrite && ordered ? (
                    <span className="ml-1 inline-flex">
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={index === 0}
                        aria-label={t(m.common.rowAction, {
                          action: t(m.common.moveUp),
                          label: rule.name,
                        })}
                        onClick={() => {
                          swap(index, -1);
                        }}
                      >
                        <ArrowUp aria-hidden="true" className="size-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-6"
                        disabled={index === items.length - 1}
                        aria-label={t(m.common.rowAction, {
                          action: t(m.common.moveDown),
                          label: rule.name,
                        })}
                        onClick={() => {
                          swap(index, 1);
                        }}
                      >
                        <ArrowDown aria-hidden="true" className="size-3" />
                      </Button>
                    </span>
                  ) : null}
                </td>
                <td className="py-2">
                  <Link
                    to="/$orgSlug/$storeSlug/$envSlug/settings/search/rules/$ruleId"
                    params={{ ...params, ruleId: rule.id }}
                    aria-label={t(m.rules.open, { name: rule.name })}
                    className="font-medium hover:underline"
                  >
                    {rule.name}
                  </Link>
                </td>
                <td className="py-2">{triggerSummary(t, rule)}</td>
                <td className="py-2">
                  <ActionIcons rule={rule} />
                </td>
                <td className="py-2">{channelNames(rule.channel_ids)}</td>
                <td className="text-muted-fg py-2">
                  {rule.starts_at === null && rule.ends_at === null
                    ? t(m.redirects.always)
                    : t(m.common.range, {
                        from: rule.starts_at ? format.dateTime(rule.starts_at) : '',
                        to: rule.ends_at ? format.dateTime(rule.ends_at) : '',
                      })}
                </td>
                <td className="py-2">
                  <span className="flex flex-wrap gap-1">
                    <StatusBadge tone={STATUS_TONE[rule.status]}>
                      {t(m.ruleStatus[rule.status])}
                    </StatusBadge>
                    {rule.status === 'active' ? (
                      <StatusBadge tone={LIVE_TONE[rule.live_state]}>
                        {t(m.liveStates[rule.live_state])}
                      </StatusBadge>
                    ) : null}
                  </span>
                </td>
                <td className="num py-2">{format.number(rule.match_count_30d)}</td>
                <td className="py-2 text-right">
                  {canWrite ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t(m.rules.menu, { name: rule.name })}
                        >
                          <MoreHorizontal aria-hidden="true" className="size-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        {statusVerbs(rule.status).map((verb) => (
                          <DropdownMenuItem
                            key={verb}
                            onSelect={() => {
                              void run(() => changeRuleStatus(api, verb, rule.id), t(m.rules.done));
                            }}
                          >
                            {t(m.rules[verb])}
                          </DropdownMenuItem>
                        ))}
                        <DropdownMenuItem
                          onSelect={() => {
                            setDuplicating(rule);
                          }}
                        >
                          {t(m.rules.duplicate)}
                        </DropdownMenuItem>
                        {rule.status === 'draft' || rule.status === 'archived' ? (
                          <DropdownMenuItem
                            onSelect={() => {
                              setDeleting(rule);
                            }}
                          >
                            {t(m.common.delete)}
                          </DropdownMenuItem>
                        ) : null}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {duplicating ? (
        <DuplicateDialog
          rule={duplicating}
          onClose={(name) => {
            const rule = duplicating;
            setDuplicating(null);
            if (name) {
              void run(
                () => callOperation(api, searchMerchandisingRuleDuplicate, { id: rule.id, name }),
                t(m.rules.done),
              );
            }
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.rules.deleteTitle)}
        body={t(m.rules.deleteBody, { name: deleting?.name ?? '' })}
        confirmLabel={t(m.common.delete)}
        destructive
        onConfirm={() => {
          const rule = deleting;
          setDeleting(null);
          if (rule) {
            void run(
              () => callOperation(api, searchMerchandisingRuleDelete, { id: rule.id }),
              t(m.rules.deleted),
            );
          }
        }}
      />
    </section>
  );
}

/** 📌 2 ⬆ 1 ⬇ 1 🚫 0, with the counts spelled out for screen readers. */
function ActionIcons({ rule }: { rule: MerchandisingRule }) {
  const t = useT();
  const counts = {
    pins: rule.actions.pins?.length ?? 0,
    boosts: rule.actions.boosts?.length ?? 0,
    buries: rule.actions.buries?.length ?? 0,
    hides: rule.actions.hides?.length ?? 0,
  };
  const icons = [
    ['pins', Pin, counts.pins],
    ['boosts', ArrowUp, counts.boosts],
    ['buries', ArrowDown, counts.buries],
    ['hides', EyeOff, counts.hides],
  ] as const;
  return (
    <span
      className="num inline-flex items-center gap-2"
      aria-label={t(m.rules.actionSummary, counts)}
    >
      {icons.map(([key, Icon, count]) => (
        <span key={key} aria-hidden="true" className="inline-flex items-center gap-0.5">
          <Icon className="size-3.5" />
          {count}
        </span>
      ))}
    </span>
  );
}

function DuplicateDialog({
  rule,
  onClose,
}: {
  rule: MerchandisingRule;
  onClose: (name: string | null) => void;
}) {
  const t = useT();
  const id = useId();
  const [name, setName] = useState(t(m.rules.copyName, { name: rule.name }));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose(null);
      }}
      title={t(m.rules.duplicateTitle)}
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
            disabled={name.trim() === ''}
            onClick={() => {
              onClose(name.trim());
            }}
          >
            {t(m.rules.duplicate)}
          </Button>
        </>
      }
    >
      <Labeled id={id} label={t(m.rules.duplicateName)}>
        <Input
          id={id}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </Labeled>
    </Dialog>
  );
}
