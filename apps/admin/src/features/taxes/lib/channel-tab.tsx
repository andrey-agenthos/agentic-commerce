import { registerChannelTab, type ChannelTabProps } from '../../channels';
import { ChannelTaxesTab } from '../components/channel-taxes-tab';
import { taxMessages } from './messages';

function TaxesChannelTab({ channel, canWrite }: ChannelTabProps) {
  return <ChannelTaxesTab channelId={channel.id} canWrite={canWrite} />;
}

// F12 §12.4: the channel detail shows a Taxes tab to everyone who can read taxes.
registerChannelTab({
  key: 'taxes',
  label: taxMessages.channel.tab,
  permission: 'taxes:read',
  component: TaxesChannelTab,
});
