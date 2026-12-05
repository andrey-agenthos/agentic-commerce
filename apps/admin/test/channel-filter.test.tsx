import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  ChannelFilterControl,
  ChannelFilterProvider,
  channelParam,
  resolveChannelFilter,
  toggleChannel,
  type ChannelFilterStorage,
  type FilterChannel,
  type StoredChannelFilter,
} from '../src/shared/channel-filter';
import { mapChannelParam } from '../src/features/dashboard';
import { order, page, renderList } from './list-fixture';

const channel = (slug: string, status: 'active' | 'inactive' = 'active'): FilterChannel => ({
  id: `chn_${slug}`,
  slug,
  code: slug.toUpperCase(),
  name: `Shop ${slug.toUpperCase()}`,
  currency: 'PLN',
  color: '#000',
  status,
});
const CHANNELS = [channel('pl'), channel('eu'), channel('old', 'inactive')];

describe('resolving the filter', () => {
  const open = { restricted: false, channel_ids: [] };
  it('drops deleted channels and falls back to all when nothing is left', () => {
    const resolved = resolveChannelFilter(
      { mode: 'selected', channel_slugs: ['gone'] },
      CHANNELS,
      open,
    );
    expect(resolved.mode).toBe('all');
    expect(channelParam(resolved, false)).toBeUndefined();
  });
  it('keeps a selection and sends it as the default channel', () => {
    const resolved = resolveChannelFilter(
      { mode: 'selected', channel_slugs: ['pl', 'gone', 'eu'] },
      CHANNELS,
      open,
    );
    expect(channelParam(resolved, false)).toBe('pl,eu');
  });
  it('limits a restricted user to their channels and always sends them', () => {
    const scope = { restricted: true, channel_ids: ['chn_pl'] };
    const resolved = resolveChannelFilter(
      { mode: 'selected', channel_slugs: ['eu'] },
      CHANNELS,
      scope,
    );
    expect(resolved.allowed.map((item) => item.slug)).toEqual(['pl']);
    expect(channelParam(resolved, true)).toBe('pl');
    // Unticking the only channel selects none, which is impossible: it stays on all (allowed).
    expect(toggleChannel(resolved, 'pl')).toEqual({ mode: 'all', channel_slugs: [] });
  });
  it('maps channels by slug when switching environment', () => {
    const source = [{ id: 'a', slug: 'pl' }];
    const target = [{ id: 'b', slug: 'pl' }];
    expect(mapChannelParam('a', source, target)).toBe('b');
    expect(mapChannelParam('pl', source, target)).toBe('pl');
    expect(mapChannelParam('xx', source, target)).toBeNull();
  });
});

function memoryStorage(initial: StoredChannelFilter = { mode: 'all', channel_slugs: [] }) {
  const saved: { environmentId: string; value: StoredChannelFilter }[] = [];
  const storage: ChannelFilterStorage = {
    read: () => initial,
    write: (environmentId, value) => saved.push({ environmentId, value }),
  };
  return { storage, saved };
}

describe('the control', () => {
  function renderControl(scope: { restricted: boolean; channel_ids: string[] }) {
    const { storage, saved } = memoryStorage();
    renderList({
      respond: () => ({ status: 200, body: page([order(1)]) }),
      wrap: (children) => (
        <ChannelFilterProvider
          environmentId="env_prod"
          channels={CHANNELS}
          scope={scope}
          storage={storage}
        >
          <ChannelFilterControl />
          {children}
        </ChannelFilterProvider>
      ),
    });
    return { saved };
  }

  it('selects channels, saves them and lists inactive ones apart', async () => {
    const user = userEvent.setup();
    const { saved } = renderControl({ restricted: false, channel_ids: [] });
    await user.click(await screen.findByRole('button', { name: 'Channel filter' }));
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: /Shop PL/ }));
    expect(saved.at(-1)?.value).toEqual({ mode: 'selected', channel_slugs: ['pl'] });
    expect(screen.getByRole('button', { name: 'Channel filter' })).toHaveTextContent('Shop PL');
  });

  it('is limited to PL for a restricted user (AC-F25-04)', async () => {
    const user = userEvent.setup();
    const urls: URL[] = [];
    const { storage } = memoryStorage();
    renderList({
      respond: (url) => {
        urls.push(url);
        return { status: 200, body: page([order(1)]) };
      },
      wrap: (children) => (
        <ChannelFilterProvider
          environmentId="env_prod"
          channels={CHANNELS}
          scope={{ restricted: true, channel_ids: ['chn_pl'] }}
          storage={storage}
        >
          <ChannelFilterControl />
          {children}
        </ChannelFilterProvider>
      ),
    });
    await user.click(await screen.findByRole('button', { name: 'Channel filter' }));
    expect(screen.getByRole('checkbox', { name: /Shop PL/ })).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: /Shop EU/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'All my channels' })).toBeDisabled();
    await screen.findByText('1001');
    await waitFor(() => {
      expect(urls.some((url) => url.searchParams.get('channel') === 'pl')).toBe(true);
    });
    const listRequests = urls.filter((url) => url.pathname.endsWith('/order'));
    expect(listRequests.length).toBeGreaterThan(0);
    expect(listRequests.every((url) => url.searchParams.get('channel') === 'pl')).toBe(true);
    // The chip cannot be removed.
    expect(
      screen.queryByRole('button', { name: /Remove filter: Channel/ }),
    ).not.toBeInTheDocument();
  });

  it('applies the selection to lists and lets one list drop it', async () => {
    const user = userEvent.setup();
    const urls: URL[] = [];
    const { storage } = memoryStorage({ mode: 'selected', channel_slugs: ['pl'] });
    renderList({
      respond: (url) => {
        urls.push(url);
        return { status: 200, body: page([order(1)]) };
      },
      wrap: (children) => (
        <ChannelFilterProvider
          environmentId="env_prod"
          channels={CHANNELS}
          scope={{ restricted: false, channel_ids: [] }}
          storage={storage}
        >
          {children}
        </ChannelFilterProvider>
      ),
    });
    expect(await screen.findByText('Channel: PL')).toBeInTheDocument();
    expect(urls.at(-1)?.searchParams.get('channel')).toBe('pl');
    await user.click(screen.getByRole('button', { name: /Remove filter: Channel/ }));
    await waitFor(() => {
      expect(screen.queryByText('Channel: PL')).not.toBeInTheDocument();
    });
    expect(urls.at(-1)?.searchParams.has('channel')).toBe(false);
  });
});
