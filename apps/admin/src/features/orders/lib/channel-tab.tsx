import { registerChannelTab } from '../../channels';
import { ChannelOrdersTab } from '../components/channel-orders-tab';
import { settingsMessages } from './settings-messages';

// F18 §12.9: the channel detail shows an Orders tab to everyone who can read channels.
registerChannelTab({
  key: 'orders',
  label: settingsMessages.tab,
  permission: 'channels:read',
  component: ChannelOrdersTab,
});
