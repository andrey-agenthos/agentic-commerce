import { registerChannelTab, type ChannelTabProps } from '../../channels';
import { ChannelInventoryTab } from '../components/channel-inventory-tab';
import { inventoryMessages } from './messages';

function InventoryChannelTab({ channel, canWrite }: ChannelTabProps) {
  return <ChannelInventoryTab channelId={channel.id} canWrite={canWrite} />;
}

// F10 §12.5: the channel detail shows an Inventory tab to everyone who can read warehouses.
registerChannelTab({
  key: 'inventory',
  label: inventoryMessages.channel.tab,
  permission: 'warehouses:read',
  component: InventoryChannelTab,
});
