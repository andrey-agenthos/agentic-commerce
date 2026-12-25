import type { Page } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { contentMessages } from '../lib/messages';

/** The channels a page is shown in, as a cell of the pages list. */
export function PageChannels({
  page,
  channels,
}: {
  page: Pick<Page, 'channel_visibility' | 'channel_ids'>;
  channels: readonly { id: string; name: string }[];
}) {
  const t = useT();
  if (page.channel_visibility === 'all') return t(contentMessages.pages.allChannels);
  return page.channel_ids
    .flatMap((id) => channels.find((channel) => channel.id === id)?.name ?? [])
    .join(', ');
}
