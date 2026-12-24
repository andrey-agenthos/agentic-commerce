import { callOperation } from '@commerce/api-client';
import {
  searchPreview,
  type SearchPreviewDraftRule,
  type SearchPreviewOutput,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Info, Pin } from 'lucide-react';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { DateTimeInput, useDebounced } from '../../../shared/inputs';
import { Button, Input, Popover, Select, StatusBadge, Switch } from '../../../shared/ui';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { firstError } from '../lib/errors';
import { searchMessages as m } from '../lib/messages';
import { Labeled } from './inputs';

export type PreviewMode = 'search' | 'category' | 'collection' | 'brand' | 'browse';
type Hit = SearchPreviewOutput['hits'][number];

type PreviewPanelProps = {
  mode: PreviewMode;
  /** The query or the browse context (id or slug) to start from. */
  initialText?: string;
  /** The rule under edit, sent as `draft_rule`. */
  draftRule?: SearchPreviewDraftRule | null;
  /** The saved rule the draft stands for, when it exists. */
  ruleId?: string | null;
  segmentIds?: readonly string[];
  /** Rule tools: "Preview at", "Compare without this rule", "Hidden by this rule". */
  ruleTools?: boolean;
  note?: string;
};

const DEBOUNCE_MS = 400;
const PER_PAGE = 24;

/** The live preview of §12.9 and §12.13: `search.preview` with the explanation of every hit. */
export function PreviewPanel({
  mode,
  initialText = '',
  draftRule = null,
  ruleId = null,
  segmentIds = [],
  ruleTools = false,
  note,
}: PreviewPanelProps) {
  const t = useT();
  const { dashboard } = useSearchContext();
  const ids = useId();
  const [text, setText] = useState(initialText);
  const [channel, setChannel] = useState(dashboard.channels[0]?.id ?? '');
  const [locale, setLocale] = useState('');
  const [at, setAt] = useState('');
  const [compare, setCompare] = useState(false);

  const trimmed = text.trim();
  const base = {
    ...(mode === 'search' && trimmed !== '' ? { q: trimmed } : {}),
    ...(mode !== 'search' && mode !== 'browse' && trimmed !== '' ? { [mode]: trimmed } : {}),
    ...(channel === '' ? {} : { as_channel: channel }),
    ...(locale === '' ? {} : { as_locale: locale }),
    ...(segmentIds.length > 0 ? { as_segment_ids: [...segmentIds] } : {}),
    ...(at === '' ? {} : { at }),
    per_page: PER_PAGE,
    explain: true,
  };
  const request = useDebounced(JSON.stringify({ base, draft: draftRule, ruleId, at }), DEBOUNCE_MS);
  // Ready once the debounced request names what to preview (a browse needs nothing).
  const sent = (JSON.parse(request) as { base: Record<string, unknown> }).base;
  const ready = mode === 'browse' || (mode === 'search' ? 'q' in sent : mode in sent);
  const withRule = usePreview(request, 'with', ready);
  const hasHides = (draftRule?.actions.hides?.length ?? 0) > 0;
  const withoutRule = usePreview(
    request,
    'without',
    ready && draftRule !== null && (compare || hasHides),
  );
  const shownIds = new Set((withRule.data?.hits ?? []).map((hit) => hit.id));
  const hidden = hasHides
    ? (withoutRule.data?.hits ?? []).filter((hit) => !shownIds.has(hit.id))
    : [];

  const textLabel = t(
    mode === 'search'
      ? m.preview.query
      : mode === 'collection'
        ? m.preview.collection
        : mode === 'brand'
          ? m.preview.brand
          : m.preview.category,
  );
  return (
    <section aria-label={t(m.preview.title)} className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold">{t(m.preview.title)}</h2>
      {note ? <p className="text-muted-fg text-xs">{note}</p> : null}
      {mode === 'browse' ? null : (
        <Labeled id={`${ids}-text`} label={textLabel}>
          <Input
            id={`${ids}-text`}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </Labeled>
      )}
      <div className="grid grid-cols-2 gap-2">
        <Select
          aria-label={t(m.preview.channel)}
          value={channel}
          onValueChange={setChannel}
          options={dashboard.channels.map((item) => ({ value: item.id, label: item.name }))}
        />
        <Select
          aria-label={t(m.preview.locale)}
          value={locale}
          onValueChange={setLocale}
          options={[
            { value: '', label: t(m.common.any) },
            ...dashboard.content_locales.map((code) => ({ value: code, label: code })),
          ]}
        />
      </div>
      {ruleTools ? (
        <>
          <DateTimeInput
            mode="datetime"
            label={t(m.preview.at)}
            value={at}
            onChange={setAt}
            timeZone={dashboard.store_settings.timezone}
          />
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={compare} onCheckedChange={setCompare} />
            {t(m.preview.compare)}
          </label>
        </>
      ) : null}
      {!ready ? (
        <p className="text-muted-fg text-sm">{t(m.preview.empty)}</p>
      ) : compare && draftRule !== null ? (
        <div className="grid grid-cols-2 gap-3">
          <Results title={t(m.preview.withRule)} state={withRule} ruleId={ruleId} draft />
          <Results title={t(m.preview.withoutRule)} state={withoutRule} ruleId={ruleId} draft />
        </div>
      ) : (
        <Results state={withRule} ruleId={ruleId} draft={draftRule !== null} />
      )}
      {ruleTools && hidden.length > 0 ? <HiddenHits hits={hidden} /> : null}
    </section>
  );
}

type PreviewState = ReturnType<typeof usePreview>;

/** One preview request; `without` stands the saved rule down (an ended copy) or drops the draft. */
function usePreview(request: string, variant: 'with' | 'without', enabled: boolean) {
  const api = useSearchApi();
  return useQuery({
    queryKey: ['search.preview', api, variant, request],
    enabled,
    retry: false,
    queryFn: ({ signal }) => {
      const { base, draft, ruleId, at } = JSON.parse(request) as {
        base: Record<string, unknown>;
        draft: SearchPreviewDraftRule | null;
        ruleId: string | null;
        at: string;
      };
      let draftRule: SearchPreviewDraftRule | undefined;
      if (variant === 'with') draftRule = draft ?? undefined;
      else if (draft !== null && ruleId !== null) {
        const moment = at === '' ? Date.now() : Date.parse(at);
        draftRule = {
          ...draft,
          id: ruleId,
          starts_at: null,
          ends_at: new Date(moment - 60_000).toISOString(),
        };
      }
      return callOperation(
        api,
        searchPreview,
        { ...base, ...(draftRule ? { draft_rule: draftRule } : {}) },
        { signal },
      );
    },
  });
}

function Results({
  title,
  state,
  ruleId,
  draft,
}: {
  title?: string;
  state: PreviewState;
  ruleId: string | null;
  draft: boolean;
}) {
  const t = useT();
  if (state.isPending) {
    return <p className="text-muted-fg text-sm">{t(m.preview.loading)}</p>;
  }
  if (state.isError) {
    const first = firstError(state.error);
    return (
      <p role="alert" className="text-bad-fg text-sm">
        {first?.code === 'SEARCH_UNAVAILABLE'
          ? t(m.preview.unavailable)
          : t(m.preview.failed, {
              message: first
                ? `${first.field ? `${first.field}: ` : ''}${first.message}`
                : state.error.message,
            })}
      </p>
    );
  }
  const data = state.data;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {title ? <h3 className="text-xs font-semibold">{title}</h3> : null}
      {data.redirect ? (
        <p className="text-sm">{t(m.preview.redirect, { url: data.redirect.url })}</p>
      ) : null}
      {data.query?.corrected ? (
        <p className="text-sm">{t(m.preview.corrected, { query: data.query.corrected })}</p>
      ) : null}
      <p className="text-muted-fg num text-xs">{t(m.preview.total, { count: data.total })}</p>
      <p className="text-muted-fg text-xs">
        {data.rules.length === 0
          ? t(m.preview.noRules)
          : t(m.preview.rulesApplied, {
              rules: data.rules
                .map((rule) => (rule.draft ? t(m.preview.draftRule) : rule.name))
                .join(', '),
            })}
      </p>
      {data.hits.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.preview.noHits)}</p>
      ) : (
        <ol aria-label={title ?? t(m.preview.title)} className="flex flex-col gap-1">
          {data.hits.map((hit) => (
            <HitRow key={hit.id} hit={hit} ruleId={ruleId} draft={draft} />
          ))}
        </ol>
      )}
    </div>
  );
}

/** The rules of a hit that this editor is about: the draft, or any rule in the settings preview. */
function ownRules(hit: Hit, ruleId: string | null, draft: boolean) {
  const rules = hit.explain?.applied_rules ?? [];
  return draft ? rules.filter((rule) => rule.draft || rule.rule_id === ruleId) : rules;
}

function HitRow({ hit, ruleId, draft }: { hit: Hit; ruleId: string | null; draft: boolean }) {
  const t = useT();
  const rules = ownRules(hit, ruleId, draft);
  const boosted = rules.some((rule) => rule.action === 'boost');
  const buried = rules.some((rule) => rule.action === 'bury');
  return (
    <li className="border-border flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm">
      <span className="num text-muted-fg w-8 shrink-0 text-xs">
        {t(m.preview.position, { position: hit.position })}
      </span>
      <span className="min-w-0 flex-1 truncate">{hit.name}</span>
      {hit.pinned ? (
        <StatusBadge tone="info">
          <Pin aria-hidden="true" className="size-3" />
          {t(m.preview.pinned, { position: hit.position })}
        </StatusBadge>
      ) : null}
      {boosted ? (
        <StatusBadge tone="ok">
          <ArrowUp aria-hidden="true" className="size-3" />
          {t(m.preview.boosted)}
        </StatusBadge>
      ) : null}
      {buried ? (
        <StatusBadge tone="warn">
          <ArrowDown aria-hidden="true" className="size-3" />
          {t(m.preview.buried)}
        </StatusBadge>
      ) : null}
      {hit.explain ? <Explain hit={hit} explain={hit.explain} /> : null}
    </li>
  );
}

function Explain({ hit, explain }: { hit: Hit; explain: NonNullable<Hit['explain']> }) {
  const t = useT();
  const format = useFormat();
  const score = (value: number) => format.number(value, { maximumFractionDigits: 3 });
  const rows: [string, number][] = [
    [t(m.preview.textScore), explain.text_score],
    [t(m.preview.textNorm), explain.text_norm],
    [t(m.preview.merchMult), explain.merch_mult],
    [t(m.preview.availMult), explain.avail_mult],
    [t(m.preview.popularity), explain.popularity],
    [t(m.preview.personal), explain.personal],
    [t(m.preview.finalScore), explain.final_score],
  ];
  const action = (name: 'pin' | 'boost' | 'bury') =>
    t(
      name === 'pin'
        ? m.preview.actionPin
        : name === 'boost'
          ? m.preview.actionBoost
          : m.preview.actionBury,
    );
  return (
    <Popover
      align="end"
      trigger={
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={t(m.preview.explainFor, { name: hit.name })}
        >
          <Info aria-hidden="true" className="size-3.5" />
        </Button>
      }
    >
      <div
        role="group"
        aria-label={t(m.preview.explainTitle, { name: hit.name })}
        className="flex flex-col gap-2 text-xs"
      >
        <h3 className="font-semibold">{t(m.preview.explainTitle, { name: hit.name })}</h3>
        <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted-fg">{label}</dt>
              <dd className="num text-right">{score(value)}</dd>
            </div>
          ))}
        </dl>
        {explain.matched_fields.length > 0 ? (
          <p>{t(m.preview.matchedFields, { fields: explain.matched_fields.join(', ') })}</p>
        ) : null}
        {explain.applied_rules.length > 0 ? (
          <ul className="flex flex-col gap-0.5">
            {explain.applied_rules.map((rule, index) => {
              const name = rule.draft ? t(m.preview.draftRule) : rule.name;
              return (
                <li key={`${rule.rule_id ?? 'draft'}-${String(index)}`}>
                  {rule.factor === null
                    ? t(m.preview.appliedRule, { name, action: action(rule.action) })
                    : t(m.preview.appliedRuleFactor, {
                        name,
                        action: action(rule.action),
                        factor: rule.factor,
                      })}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </Popover>
  );
}

function HiddenHits({ hits }: { hits: Hit[] }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="ghost"
        size="sm"
        className="self-start"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        {t(m.preview.hiddenByRule, { count: hits.length })}
      </Button>
      {open ? (
        <ul className="flex flex-col gap-1 opacity-50">
          {hits.map((hit) => (
            <li key={hit.id} className="border-border rounded-md border px-2 py-1 text-sm">
              {hit.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
