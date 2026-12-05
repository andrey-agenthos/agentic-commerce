import { defineMessage } from '../i18n';

export const channelFilterMessages = {
  label: defineMessage({ key: 'channel_filter.label', source: 'Channel filter' }),
  all: defineMessage({ key: 'channel_filter.all', source: 'All channels' }),
  allMine: defineMessage({ key: 'channel_filter.all_mine', source: 'All my channels' }),
  inactive: defineMessage({ key: 'channel_filter.inactive', source: 'Inactive' }),
  count: defineMessage({
    key: 'channel_filter.count',
    source: '{count, plural, one {# channel} other {# channels}}',
  }),
} as const;
