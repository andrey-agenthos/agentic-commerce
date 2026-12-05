import { ChevronsUpDown } from 'lucide-react';
import { useT } from '../i18n';
import { Checkbox } from '../ui/checkbox';
import { cn } from '../ui/cn';
import { Popover } from '../ui/popover';
import { useSidebar } from '../ui/sidebar-state';
import { channelFilterMessages } from './messages';
import { useChannelFilter } from './provider';
import type { FilterChannel } from './logic';

function ChannelRow({ channel }: { channel: FilterChannel }) {
  const filter = useChannelFilter();
  if (!filter) return null;
  const checked =
    filter.resolved.mode === 'selected' && filter.resolved.slugs.includes(channel.slug);
  return (
    <label className="hover:bg-subtle flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm">
      <Checkbox
        checked={checked}
        // A restricted user with a single channel cannot untick it.
        disabled={filter.restricted ? filter.resolved.allowed.length === 1 : false}
        onCheckedChange={() => {
          filter.toggle(channel.slug);
        }}
      />
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: channel.color }}
      />
      <span className="flex-1 truncate">{channel.name}</span>
      <span className="text-muted-fg num text-xs">{channel.currency}</span>
    </label>
  );
}

/** The header channel filter: all channels, or a subset, saved per user and environment (F25 12.3). */
export function ChannelFilterControl() {
  const t = useT();
  const filter = useChannelFilter();
  const { collapsed } = useSidebar();
  if (!filter || filter.resolved.allowed.length === 0) return null;
  const { resolved, restricted } = filter;
  const active = resolved.allowed.filter((channel) => channel.status === 'active');
  const inactive = resolved.allowed.filter((channel) => channel.status === 'inactive');
  const allLabel = t(restricted ? channelFilterMessages.allMine : channelFilterMessages.all);
  const summary =
    resolved.mode === 'all'
      ? allLabel
      : resolved.slugs.length === 1
        ? (resolved.allowed.find((channel) => channel.slug === resolved.slugs[0])?.name ?? allLabel)
        : t(channelFilterMessages.count, { count: resolved.slugs.length });

  return (
    <Popover
      trigger={
        <button
          type="button"
          aria-label={t(channelFilterMessages.label)}
          className={cn(
            'hover:bg-subtle flex h-8 items-center gap-2 rounded-md px-2 text-sm',
            collapsed && 'justify-center px-0',
          )}
        >
          <span className={cn('flex-1 truncate text-left', collapsed && 'sr-only')}>{summary}</span>
          <ChevronsUpDown aria-hidden="true" className="text-muted-fg size-3.5 shrink-0" />
        </button>
      }
    >
      <div role="group" aria-label={t(channelFilterMessages.label)} className="flex flex-col">
        <button
          type="button"
          disabled={restricted}
          aria-pressed={resolved.mode === 'all'}
          className="hover:bg-subtle rounded-md px-2 py-1.5 text-left text-sm disabled:opacity-60"
          onClick={filter.clear}
        >
          {allLabel}
        </button>
        {active.map((channel) => (
          <ChannelRow key={channel.id} channel={channel} />
        ))}
        {inactive.length > 0 ? (
          <>
            <p className="text-muted-fg px-2 pt-2 text-xs">{t(channelFilterMessages.inactive)}</p>
            {inactive.map((channel) => (
              <ChannelRow key={channel.id} channel={channel} />
            ))}
          </>
        ) : null}
      </div>
    </Popover>
  );
}
