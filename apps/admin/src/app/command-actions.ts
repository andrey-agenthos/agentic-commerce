import type { PaletteEntry } from '../shared/command';
import type { StoreLocation } from '../features/dashboard';
import type { MessageDescriptor } from '../shared/i18n';
import type { useChannelFilter } from '../shared/channel-filter';
import type { ThemePreference } from '../shared/hooks/use-theme-preference';
import { commandMessages } from './command-messages';

type ActionContext = {
  location: StoreLocation;
  can: (permission: string) => boolean;
  t: (message: MessageDescriptor, values?: Record<string, string | number>) => string;
  navigate: (href: string) => void;
  /** Null outside the channel filter's provider. */
  channelFilter: ReturnType<typeof useChannelFilter>;
  theme: { current: ThemePreference; set: (next: ThemePreference) => void };
};

/**
 * The actions of the palette (F25 §8.4): each has a permission and a condition, and runs here in
 * the dashboard. The server registry `command.actions` and app mounts come with F04.21.
 */
export function commandActions(context: ActionContext): PaletteEntry[] {
  const { location, can, t, navigate } = context;
  const base = `/${location.orgSlug}/${location.storeSlug}/${location.envSlug}`;
  const action = (
    id: string,
    label: MessageDescriptor,
    run: () => void,
    extra: Partial<PaletteEntry> = {},
  ): PaletteEntry => ({
    id: `action:${id}`,
    kind: 'action',
    label: t(label),
    group: t(commandMessages.actions),
    run,
    ...extra,
  });
  const entries: PaletteEntry[] = [];
  if (can('channels:write')) {
    const href = `${base}/settings/channels/new`;
    entries.push(
      action(
        'create_channel',
        commandMessages.actionCreateChannel,
        () => {
          navigate(href);
        },
        { href, suggested: true },
      ),
    );
  }
  const preferences = `${base}/account/notifications`;
  entries.push(
    action(
      'notification_settings',
      commandMessages.actionNotificationSettings,
      () => {
        navigate(preferences);
      },
      { href: preferences },
    ),
  );
  const organization = `/o/${location.orgSlug}`;
  entries.push(
    action(
      'organization',
      commandMessages.actionOrganization,
      () => {
        navigate(organization);
      },
      { href: organization },
    ),
  );
  const dark = context.theme.current === 'dark';
  entries.push(
    action(
      'theme',
      dark ? commandMessages.actionThemeLight : commandMessages.actionThemeDark,
      () => {
        context.theme.set(dark ? 'light' : 'dark');
      },
    ),
  );
  const filter = context.channelFilter;
  if (filter && !filter.restricted && filter.resolved.allowed.length > 1) {
    if (filter.resolved.mode === 'selected') {
      entries.push(action('channels_all', commandMessages.actionAllChannels, filter.clear));
    }
    for (const channel of filter.resolved.allowed) {
      entries.push({
        ...action(`channel:${channel.slug}`, commandMessages.actionFilterChannel, () => {
          filter.only(channel.slug);
        }),
        label: t(commandMessages.actionFilterChannel, { name: channel.name }),
      });
    }
  }
  return entries;
}
