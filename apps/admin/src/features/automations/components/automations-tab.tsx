import type { ApiClientOptions } from '@commerce/api-client';
import type { RecipeKey } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import {
  ListPage,
  listQuery,
  parseListState,
  type Formatting,
  type ListSearch,
} from '../../../shared/list';
import { Button } from '../../../shared/ui';
import { AttributionRule } from '../../results';
import { automationResultsQuery, recipesQuery } from '../api/queries';
import { automationsList, automationsListWithResults } from '../lib/automations-list';
import { automationsMessages as m } from '../lib/messages';
import { NewAutomationDialog } from './new-automation-dialog';
import { ResultsContext } from './result-cells';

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
  environmentType: string;
  permissions: AutomationPermissions;
  /** The Campaigns header this list sits under. */
  area: { title: string; tabs: ReactNode };
  headerActions: ReactNode;
  search: ListSearch;
  onSearchChange: (patch: Partial<ListSearch>) => void;
  /** `/{org}/{store}/{env}`. */
  base: string;
  formatting: Formatting;
  onNavigate: (href: string) => void;
  onSetup: (key: RecipeKey) => void;
  onOpen: (id: string) => void;
};

/** F19 §12.0.3 *Automations*: the standard list of them, and where a new one starts. */
export function AutomationsTab(props: Props) {
  const t = useT();
  const { client, environmentId, permissions, search } = props;
  const definition = permissions.results ? automationsListWithResults : automationsList;
  // The same query as the list's own, so the numbers are asked for the rows on screen.
  const list = useQuery(
    listQuery(client, environmentId, definition, parseListState(search, definition)),
  );
  const ids = list.data?.items.map((item) => item.id) ?? [];
  const results = useQuery({
    ...automationResultsQuery(client, environmentId, ids),
    enabled: permissions.results && ids.length > 0,
  });
  const canSetUp = permissions.write && permissions.templates;
  const recipes = useQuery({ ...recipesQuery(client, environmentId), enabled: canSetUp });
  const [creating, setCreating] = useState(false);
  const add = permissions.write ? (
    <Button
      variant="primary"
      onClick={() => {
        setCreating(true);
      }}
    >
      {t(m.add)}
    </Button>
  ) : null;

  return (
    <ResultsContext.Provider
      value={new Map(results.data?.items.map((item) => [item.journey_id, item]))}
    >
      <div className="flex h-full min-h-0 flex-col">
        <div className="min-h-0 flex-1">
          <ListPage
            definition={definition}
            area={props.area}
            headerActions={
              <>
                {props.headerActions}
                {add}
              </>
            }
            emptyActions={add}
            search={search}
            onSearchChange={props.onSearchChange}
            environmentId={environmentId}
            environmentType={props.environmentType}
            base={props.base}
            formatting={props.formatting}
            channels={[]}
            onOpen={props.onNavigate}
          />
        </div>
        {results.data ? (
          <div className="border-border shrink-0 border-t px-4 py-2">
            <AttributionRule rule={results.data.attribution} />
          </div>
        ) : null}
        {results.isError ? (
          <p role="alert" className="text-bad-fg px-4 py-2 text-xs">
            {t(m.resultsFailed)}
          </p>
        ) : null}
      </div>
      {creating ? (
        <NewAutomationDialog
          client={client}
          environmentId={environmentId}
          recipes={
            canSetUp
              ? (recipes.data?.items.filter((item) => !item.journey).map((item) => item.key) ?? [])
              : []
          }
          onSetup={props.onSetup}
          onClose={() => {
            setCreating(false);
          }}
          onCreated={props.onOpen}
        />
      ) : null}
    </ResultsContext.Provider>
  );
}
