import type { NavItem } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import { normalizeText } from '../../../shared/command';
import { useT } from '../../../shared/i18n';
import { EmptyPanel, Input, PageHeader } from '../../../shared/ui';
import type { StoreLocation } from '../../dashboard';
import { navigationQuery } from '../api/queries';
import { NavAnchor } from '../components/nav-anchor';
import { NavMarker } from '../components/nav-marker';
import { navIcon } from '../lib/nav-icons';
import { navItemLabel } from '../lib/nav-label';
import { navItemHref } from '../lib/nav-links';
import { groupSettings } from '../lib/settings-groups';
import {
  settingsDescriptionMessages,
  settingsGroupMessages,
  settingsHubMessages,
} from '../lib/settings-hub-messages';

const hubRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/');

/** Every settings page this user may open, as cards next to the name of their group (F25 12.2). */
export function SettingsHubPage() {
  const t = useT();
  const location = hubRoute.useParams();
  const { api, environmentId } = hubRoute.useRouteContext();
  const { q = '' } = hubRoute.useSearch();
  const navigate = hubRoute.useNavigate();
  const { data } = useSuspenseQuery(navigationQuery(api, environmentId));

  const query = normalizeText(q);
  const items = data.sections.find((section) => section.key === 'settings')?.items ?? [];
  const groups = groupSettings(items)
    .map((group) => {
      const name = t(settingsGroupMessages[group.key]);
      return {
        key: group.key,
        name,
        items: group.items.filter((item) => {
          const description = settingsDescriptionMessages[item.key];
          const text = [name, navItemLabel(item, t), description ? t(description) : ''].join(' ');
          return normalizeText(text).includes(query);
        }),
      };
    })
    .filter((group) => group.items.length > 0);

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        title={t(settingsHubMessages.title)}
        actions={
          <Input
            type="search"
            className="w-64"
            aria-label={t(settingsHubMessages.search)}
            placeholder={t(settingsHubMessages.search)}
            value={q}
            onChange={(event) => {
              void navigate({ search: { q: event.target.value || undefined }, replace: true });
            }}
          />
        }
      />
      <div className="bg-canvas flex-1">
        {groups.length === 0 ? (
          <EmptyPanel title={t(settingsHubMessages.empty, { query: q.trim() })} />
        ) : (
          <div className="mx-auto flex max-w-[1120px] flex-col gap-8 p-4 lg:gap-10 lg:p-6">
            {groups.map((group) => (
              <section
                key={group.key}
                aria-labelledby={`settings-group-${group.key}`}
                className="grid gap-x-8 gap-y-2 lg:grid-cols-[200px_minmax(0,1fr)]"
              >
                <h2 id={`settings-group-${group.key}`} className="text-sm font-medium lg:pt-4">
                  {group.name}
                </h2>
                <ul className="grid gap-3 sm:grid-cols-2">
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <SettingsCard item={item} location={location} icon={navIcon(item.key)} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

type SettingsCardProps = { item: NavItem; location: StoreLocation; icon: LucideIcon };

function SettingsCard({ item, location, icon: Icon }: SettingsCardProps) {
  const t = useT();
  const description = settingsDescriptionMessages[item.key];
  const id = `settings-card-${item.key}`;
  return (
    <NavAnchor
      href={navItemHref(location, item)}
      aria-labelledby={id}
      aria-describedby={description ? `${id}-description` : undefined}
      className="bg-card border-border hover:border-border-strong shadow-[var(--lift)] focus-visible:border-accent focus-visible:glow-focus flex h-full gap-3 rounded-lg border p-4 outline-none"
    >
      <Icon aria-hidden="true" className="mt-px size-[18px] shrink-0" strokeWidth={1.75} />
      <span className="min-w-0 flex-1">
        <span id={id} className="flex items-center gap-2 text-sm font-medium">
          <span className="truncate">{navItemLabel(item, t)}</span>
          <NavMarker item={item} />
        </span>
        {description ? (
          <span id={`${id}-description`} className="text-muted-fg block text-xs">
            {t(description)}
          </span>
        ) : null}
      </span>
    </NavAnchor>
  );
}
