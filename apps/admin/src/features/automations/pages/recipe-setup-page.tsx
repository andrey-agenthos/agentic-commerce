import type { AnyRecipeSettings, RecipeState } from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, Navigate, useRouter } from '@tanstack/react-router';
import { ReactFlowProvider } from '@xyflow/react';
import { useState } from 'react';
import { can, dashboardContextQuery } from '../../dashboard';
import { useNamespaces, useT } from '../../../shared/i18n';
import { ErrorPanel, PageHeader, StatusBadge, useCollapsedSidebar } from '../../../shared/ui';
import { recipesQuery } from '../api/queries';
import { SetupPanel } from '../components/setup-panel';
import { Workspace } from '../components/workspace';
import { useCanvasNames } from '../hooks/use-canvas-names';
import { editorMessages as m } from '../lib/editor-messages';
import { startKey } from '../lib/labels';
import { automationsMessages } from '../lib/messages';
import { recipeNames } from '../lib/setup-messages';
import { setupPreview } from '../lib/setup-preview';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/campaigns/automations/setup/$recipe');

/**
 * F19 §12.0.3 *Set up* a ready-made automation: its steps on the canvas and the short form beside
 * it. Nothing is created until *Save* or *Turn on*, so looking around leaves no draft behind.
 */
export function RecipeSetupPage() {
  useNamespaces(['campaigns']);
  useCollapsedSidebar();
  const { recipe } = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = useRouter().options.context;
  const recipes = useQuery(recipesQuery(api, environmentId));
  if (recipes.isError) return <ErrorPanel error={recipes.error} />;
  const state = recipes.data?.items.find((item) => item.key === recipe);
  if (!state) return null;
  return (
    <ReactFlowProvider key={state.key}>
      <Setup state={state} />
    </ReactFlowProvider>
  );
}

function Setup({ state }: { state: RecipeState }) {
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = route.useRouteContext();
  const { api } = router.options.context;
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const granted = (permission: string) => can(dashboard.permissions, permission);
  const [preview, setPreview] = useState<AnyRecipeSettings | null>(null);
  // Set up before this page was opened: its own page is the place for it.
  const [existing] = useState(state.journey?.id);
  const shown = preview ?? state.settings;
  const names = useCanvasNames(api, environmentId, {
    discounts: granted('discounts:read'),
    percent:
      shown && 'discount_percent' in shown && typeof shown.discount_percent === 'number'
        ? shown.discount_percent
        : null,
  });
  // Answers that are not valid yet leave the diagram as it last was.
  const [last, setLast] = useState<AnyRecipeSettings | null>(null);
  if (preview !== null && preview !== last) setLast(preview);
  const drawn = last ? setupPreview(state.key, last, state, null) : null;
  const open = (journeyId: string) => {
    void router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId',
      params: { ...params, journeyId },
      replace: true,
    });
  };

  if (existing !== undefined) {
    return (
      <Navigate
        to="/$orgSlug/$storeSlug/$envSlug/campaigns/automations/$journeyId"
        params={{ ...params, journeyId: existing }}
        replace
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader title={t(recipeNames[state.key])}>
        <Link
          to="/$orgSlug/$storeSlug/$envSlug/campaigns"
          params={params}
          search={{ tab: 'automations' }}
          className="text-muted-fg text-sm underline underline-offset-4"
        >
          {t(m.back)}
        </Link>
        <StatusBadge tone="neutral">{t(automationsMessages.state.not_set_up)}</StatusBadge>
      </PageHeader>
      <Workspace
        graph={drawn?.graph ?? { schema_version: 1, nodes: [], edges: [] }}
        layout={null}
        startsWhen={drawn ? startKey(drawn.trigger_config) : null}
        names={names}
        marks={new Map()}
        readOnly
        movable={false}
        selected={null}
        onSelect={() => undefined}
        onEdit={() => undefined}
        onRemove={() => undefined}
        onUndo={() => undefined}
        onRedo={() => undefined}
        panel={
          <SetupPanel
            client={api}
            environmentId={environmentId}
            recipe={state.key}
            state={state}
            permissions={{
              write: granted('automations:write'),
              publish: granted('automations:publish'),
              templates: granted('templates:write'),
              results: granted('messages:read'),
              discounts: granted('discounts:read'),
              checkoutSettings: granted('checkouts:configure'),
            }}
            onPreview={setPreview}
            onSaved={open}
          />
        }
      />
    </div>
  );
}
