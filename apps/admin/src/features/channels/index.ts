// The public surface of the channels feature (FE-02).
export { ChannelsPage } from './pages/channels-page';
export { ChannelPage, type ChannelDetailTab } from './pages/channel-page';
export { ChannelCreatePage } from './pages/channel-create-page';
export { channelQuery } from './api/queries';
export { channelMessages } from './lib/messages';
export { registerChannelTab, type ChannelTab, type ChannelTabProps } from './lib/tab-registry';
