import { useRouter } from '@tanstack/react-router';
import { navTargets, type NavTarget } from '../../features/navigation';
import type { StoreLocation } from '../../features/dashboard';
import type { Navigation } from '@commerce/contracts';
import { useChannelFilter } from '../../shared/channel-filter';
import { useAccess } from '../../shared/access';
import type { PaletteEntry, PaletteVisit } from '../../shared/command';
import { useThemePreference } from '../../shared/hooks/use-theme-preference';
import { useT } from '../../shared/i18n';
import type { RecentItem } from '../../shared/preferences';
import { commandActions } from '../command-actions';
import { commandMessages } from '../command-messages';
import { CommandPalette } from './command-palette';

type StorePaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navigation: Navigation;
  location: StoreLocation;
  recent: readonly RecentItem[];
  onVisit: (visit: RecentItem) => void;
  searchEntities?: ((text: string) => Promise<readonly PaletteEntry[]>) | undefined;
};

/** Pages that can search themselves with `?q=`, offered when a search finds nothing. */
const SEARCHABLE = ['orders', 'products', 'customers'] as const;

/** The ⌘K palette of the store dashboard: pages, actions and recent visits for this user. */
export function StorePalette({
  open,
  onOpenChange,
  navigation,
  location,
  recent,
  onVisit,
  searchEntities,
}: StorePaletteProps) {
  const t = useT();
  const router = useRouter();
  const { can } = useAccess();
  const channelFilter = useChannelFilter();
  const [theme, setTheme] = useThemePreference();
  const go = (href: string) => {
    void router.navigate({ href });
  };

  const targets: NavTarget[] = navTargets(navigation, location, t);
  const pages: PaletteEntry[] = targets.map((target) => ({
    id: `page:${target.id}`,
    kind: 'navigation',
    label: target.label,
    group: target.group,
    href: target.href,
    run: () => {
      go(target.href);
    },
  }));
  const recents: PaletteEntry[] = recent.map((item) => ({
    id: `recent:${item.entity_type}:${item.entity_id}`,
    kind: 'recent',
    label: item.label,
    group: t(commandMessages.recent),
    href: item.route,
    visit: item,
    run: () => {
      go(item.route);
    },
  }));
  const actions = commandActions({
    location,
    can: (permission) => can(permission),
    t,
    navigate: go,
    channelFilter,
    theme: { current: theme, set: setTheme },
  });

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      recents={recents}
      navigation={pages}
      actions={actions}
      searchEntities={searchEntities}
      onVisit={(visit: PaletteVisit) => {
        onVisit({ ...visit, visited_at: new Date().toISOString() });
      }}
      searchIn={(text) =>
        targets
          .filter((target) => (SEARCHABLE as readonly string[]).includes(target.id))
          .map((target) => ({
            id: `search_in:${target.id}`,
            kind: 'navigation',
            label: t(commandMessages.searchIn, { place: target.label }),
            group: target.group,
            href: `${target.href}?q=${encodeURIComponent(text)}`,
            run: () => {
              go(`${target.href}?q=${encodeURIComponent(text)}`);
            },
          }))
      }
    />
  );
}
