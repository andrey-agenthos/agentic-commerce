import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyResume,
  type Journey,
  type RecipeKey,
  type RecipeState,
  type ResultCounts,
} from '@commerce/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { AttributionRule, resultsMessages } from '../../results';
import { Button, EmptyPanel, ErrorPanel, StatusBadge } from '../../../shared/ui';
import { automationResultsQuery, automationsQuery, recipesQuery } from '../api/queries';
import { startText, STATE_TONES } from '../lib/labels';
import { automationsMessages as m } from '../lib/messages';
import { recipeDescriptions, recipeNames } from '../lib/setup-messages';
import { NewAutomationDialog } from './new-automation-dialog';

export type AutomationPermissions = {
  write: boolean;
  publish: boolean;
  templates: boolean;
  /** Orders and revenue come from the emails sent. */
  results: boolean;
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  permissions: AutomationPermissions;
  onSetup: (key: RecipeKey) => void;
  onOpen: (id: string) => void;
  onResults: (id: string) => void;
};

/** F19 §12.0.3 *Automations*: the ready-made ones as cards, then every automation. */
export function AutomationsTab(props: Props) {
  const t = useT();
  const { client, environmentId, permissions } = props;
  const queryClient = useQueryClient();
  const recipes = useQuery(recipesQuery(client, environmentId));
  const list = useQuery(automationsQuery(client, environmentId));
  const ids = list.data?.items.map((item) => item.id) ?? [];
  // The list does not wait for the numbers, and stays usable without them.
  const results = useQuery({
    ...automationResultsQuery(client, environmentId, ids),
    enabled: permissions.results && ids.length > 0,
  });
  const [creating, setCreating] = useState(false);
  const resume = useMutation({
    mutationFn: (id: string) => callOperation({ ...client, environmentId }, journeyResume, { id }),
    onSettled: () => queryClient.invalidateQueries(),
  });

  if (recipes.isError) return <ErrorPanel error={recipes.error} />;
  if (list.isError) return <ErrorPanel error={list.error} />;
  if (recipes.data === undefined || list.data === undefined) return null;
  return (
    <div className="flex flex-col gap-6">
      {resume.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.failed)}
        </p>
      ) : null}
      <section className="flex flex-col gap-2">
        <h2 className="text-sm font-semibold">{t(m.ready)}</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {recipes.data.items.map((state) => (
            <RecipeCard
              key={state.key}
              state={state}
              {...props}
              onResume={(id) => {
                resume.mutate(id);
              }}
            />
          ))}
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t(m.yours)}</h2>
          {permissions.write ? (
            <Button
              variant="primary"
              onClick={() => {
                setCreating(true);
              }}
            >
              {t(m.add)}
            </Button>
          ) : null}
        </div>
        {list.data.items.length === 0 ? (
          <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} />
        ) : (
          <AutomationList
            items={list.data.items}
            results={
              permissions.results
                ? new Map(results.data?.items.map((item) => [item.journey_id, item]))
                : null
            }
            onOpen={props.onOpen}
            onResults={props.onResults}
          />
        )}
        {results.data ? <AttributionRule rule={results.data.attribution} /> : null}
        {results.isError ? (
          <p role="alert" className="text-bad-fg text-xs">
            {t(m.resultsFailed)}
          </p>
        ) : null}
      </section>
      {creating ? (
        <NewAutomationDialog
          client={client}
          environmentId={environmentId}
          onClose={() => {
            setCreating(false);
          }}
          onCreated={props.onOpen}
        />
      ) : null}
    </div>
  );
}

function RecipeCard({
  state,
  permissions,
  onSetup,
  onOpen,
  onResume,
}: Props & { state: RecipeState; onResume: (id: string) => void }) {
  const t = useT();
  const { journey, key } = state;
  const status = journey?.status ?? 'not_set_up';
  const tone = STATE_TONES[status] ?? 'neutral';
  const stateMessage = m.state[status];
  // A setup changed step by step is edited as steps from then on.
  const form = permissions.write && permissions.templates && !journey?.recipe_detached;
  return (
    <li
      aria-label={t(recipeNames[key])}
      className="border-border bg-panel flex flex-col gap-2 rounded-lg border p-3 text-sm"
    >
      <span className="font-medium">{t(recipeNames[key])}</span>
      <StatusBadge tone={tone} className="self-start">
        {t(stateMessage)}
      </StatusBadge>
      <p className="text-muted-fg text-xs">{t(recipeDescriptions[key])}</p>
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {form ? (
          <Button
            variant={journey ? undefined : 'primary'}
            onClick={() => {
              onSetup(key);
            }}
          >
            {t(!journey ? m.setUp : journey.status === 'draft' ? m.finish : m.change)}
          </Button>
        ) : null}
        {journey ? (
          <Button
            onClick={() => {
              onOpen(journey.id);
            }}
          >
            {t(m.steps)}
          </Button>
        ) : null}
        {journey?.status === 'paused' && permissions.publish ? (
          <Button
            onClick={() => {
              onResume(journey.id);
            }}
          >
            {t(m.resume)}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

const COLUMNS = 'xl:grid-cols-[minmax(0,2fr)_8rem_minmax(0,2fr)_9rem]';
const WITH_RESULTS = 'xl:grid-cols-[minmax(0,2fr)_7rem_minmax(0,2fr)_6rem_4rem_7rem_6rem]';

function AutomationList({
  items,
  results,
  onOpen,
  onResults,
}: {
  items: Journey[];
  /** Null without the right to see what the emails brought in. */
  results: ReadonlyMap<string, ResultCounts> | null;
  onOpen: (id: string) => void;
  onResults: (id: string) => void;
}) {
  const t = useT();
  const format = useFormat();
  const columns = results ? WITH_RESULTS : COLUMNS;
  return (
    <div className="border-border bg-panel overflow-hidden rounded-lg border text-sm">
      <div
        aria-hidden="true"
        className={`text-muted-fg border-border hidden gap-3 border-b px-3 py-2 text-xs xl:grid ${columns}`}
      >
        <span>{t(m.columnName)}</span>
        <span>{t(m.columnState)}</span>
        <span>{t(m.columnStart)}</span>
        <span className="text-right">{t(m.columnNow)}</span>
        {results ? (
          <>
            <span className="text-right">{t(resultsMessages.orders)}</span>
            <span className="text-right">{t(resultsMessages.revenue)}</span>
          </>
        ) : null}
      </div>
      <ul>
        {items.map((item) => {
          const start = startText(item.starts_when);
          const counts = results?.get(item.id);
          return (
            <li
              key={item.id}
              aria-label={item.name}
              className={`border-border grid items-center gap-1 border-b px-3 py-2 last:border-b-0 xl:gap-3 ${columns}`}
            >
              <Button
                variant="ghost"
                className="min-w-0 justify-start px-0 font-medium"
                onClick={() => {
                  onOpen(item.id);
                }}
              >
                <span className="truncate">{item.name}</span>
              </Button>
              <StatusBadge
                tone={STATE_TONES[item.status] ?? 'neutral'}
                className="justify-self-start"
              >
                {t(m.state[item.status])}
              </StatusBadge>
              <span className="text-muted-fg">{start ? t(start) : null}</span>
              <span className="num xl:text-right">
                <span className="text-muted-fg xl:hidden">{t(m.columnNow)} </span>
                {format.number(item.in_progress ?? 0)}
              </span>
              {results ? (
                <>
                  <span className="num xl:text-right">
                    <span className="text-muted-fg xl:hidden">{t(resultsMessages.orders)} </span>
                    {counts ? format.number(counts.orders) : null}
                  </span>
                  <span className="num xl:text-right">
                    <span className="text-muted-fg xl:hidden">{t(resultsMessages.revenue)} </span>
                    {!counts
                      ? null
                      : counts.revenue.length === 0
                        ? t(resultsMessages.noRevenue)
                        : format.list(
                            counts.revenue.map((money) => format.money(money.net, money.currency)),
                          )}
                  </span>
                  <Button
                    className="justify-self-start xl:justify-self-end"
                    onClick={() => {
                      onResults(item.id);
                    }}
                  >
                    {t(resultsMessages.title)}
                  </Button>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
